"""Running agent turns through Hermes. ``run_turn`` is the entry point other portal modules
(voice, channels/Twilio) use to ask Hermes something and get the final reply text."""

import asyncio
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any

import aiohttp
from aiohttp import web

from .config import ModelSpec, Settings
from .hermes import EventTranslator, HermesError
from .keys import HERMES, HTTP, SETTINGS

PAGE_TEXT_LIMIT = 20_000


class UnknownModel(ValueError):
    pass


@dataclass(frozen=True)
class TurnResult:
    session_id: str
    text: str
    model: str
    status: str


def resolve_model(
    settings: Settings, requested: str | None, session: dict[str, Any] | None = None
) -> ModelSpec:
    """Portal model id → spec: explicit request, else the session's last model, else default."""
    if requested:
        if requested not in settings.models:
            raise UnknownModel(f"unknown model {requested!r}")
        return settings.models[requested]
    stored = (session or {}).get("model")
    for spec in settings.models.values():
        if stored and spec.model == stored:
            return spec
    return settings.models[settings.default_model]


def portal_model_id(settings: Settings, hermes_model: str | None) -> str | None:
    for spec in settings.models.values():
        if hermes_model and spec.model == hermes_model:
            return spec.id
    return hermes_model


def with_page_context(message: str, page_context: dict[str, Any] | None) -> str:
    if not isinstance(page_context, dict) or not page_context:
        return message

    def quote(text: str) -> str:
        return "\n".join("> " + line for line in text.splitlines())

    parts = ["[Page context from the browser overlay]"]
    if page_context.get("title"):
        parts.append(f"Title: {page_context['title']}")
    if page_context.get("url"):
        parts.append(f"URL: {page_context['url']}")
    if page_context.get("selection"):
        parts.append("Selected text:\n" + quote(str(page_context["selection"])))
    if page_context.get("text"):
        text = str(page_context["text"])
        if len(text) > PAGE_TEXT_LIMIT:
            text = text[:PAGE_TEXT_LIMIT] + "\n[…truncated]"
        parts.append("Page text:\n" + quote(text))
    return "\n".join(parts) + "\n\n" + message


async def ensure_session(
    app: web.Application, session_id: str | None, model: str | None, title: str | None = None
) -> tuple[str, ModelSpec]:
    """Return ``(session_id, spec)``, creating a fresh Hermes session when none is given."""
    settings, hermes = app[SETTINGS], app[HERMES]
    if session_id:
        session = await hermes.get_session(session_id)
        return session_id, resolve_model(settings, model, session)
    spec = resolve_model(settings, model)
    session = await hermes.create_session(title=title, spec=spec)
    return session["id"], spec


async def run_turn(
    app: web.Application,
    text: str,
    *,
    session_id: str | None = None,
    model: str | None = None,
    title: str | None = None,
) -> TurnResult:
    """Run one full agent turn and return the final assistant text (non-streaming)."""
    session_id, spec = await ensure_session(app, session_id, model, title)
    hermes = app[HERMES]
    result = await hermes.chat(session_id, text, spec)
    session_id = result.get("session_id") or session_id
    reply = str((result.get("message") or {}).get("content") or "")
    status = str(result.get("status") or "completed")
    if spec.hermes_custom_provider and status != "completed" and not reply:
        recent = await hermes.messages(session_id, limit=5, order="latest")
        if recent and recent[-1].get("role") == "assistant" and recent[-1].get("content"):
            reply, status = str(recent[-1]["content"]), "completed"
    return TurnResult(session_id=session_id, text=reply, model=spec.id, status=status)


async def stream_turn(
    app: web.Application, session_id: str, text: str, spec: ModelSpec
) -> AsyncIterator[dict[str, Any]]:
    """Contract SSE events for one turn, starting with ``session`` and ending in done/error.
    ``{"type": "keepalive"}`` items are transport-only (write them as SSE comments)."""
    yield {"type": "session", "id": session_id}
    translator = EventTranslator(custom_provider=spec.hermes_custom_provider)
    try:
        async for name, payload in app[HERMES].stream_chat(session_id, text, spec):
            if name == "keepalive":
                yield {"type": "keepalive"}
                continue
            for event in translator.feed(name, payload):
                yield event
            if translator.finished:
                return
    except HermesError as exc:
        yield {"type": "error", "message": exc.message}
        return
    except (aiohttp.ClientError, TimeoutError) as exc:
        yield {"type": "error", "message": f"Hermes connection failed: {exc}"}
        return
    if not translator.finished:
        yield {"type": "error", "message": "Hermes stream ended unexpectedly"}


class Availability:
    """Cached reachability of each model's upstream endpoint (any HTTP answer counts)."""

    TTL = 30.0

    def __init__(self) -> None:
        self._cache: dict[str, tuple[float, bool]] = {}

    async def probe(self, http: aiohttp.ClientSession, url: str | None) -> bool:
        if not url:
            return True
        cached = self._cache.get(url)
        if cached and time.monotonic() - cached[0] < self.TTL:
            return cached[1]
        try:
            async with http.get(url, timeout=aiohttp.ClientTimeout(total=4)) as resp:
                ok = resp.status < 500
        except aiohttp.ClientError, TimeoutError:
            ok = False
        self._cache[url] = (time.monotonic(), ok)
        return ok

    async def models(self, app: web.Application) -> list[dict[str, Any]]:
        settings, http = app[SETTINGS], app[HTTP]
        hermes_up = await app[HERMES].health()
        specs = list(settings.models.values())
        reachable = await asyncio.gather(*(self.probe(http, s.probe_url) for s in specs))
        return [
            {
                "id": s.id,
                "label": s.label,
                "provider": s.provider,
                "available": bool(hermes_up and ok),
            }
            for s, ok in zip(specs, reachable, strict=True)
        ]
