"""Thin async client for the local Hermes API server plus Hermes→portal SSE translation."""

import json
from collections.abc import AsyncIterator
from typing import Any

import aiohttp

from .config import ModelSpec


class HermesError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _error_message(status: int, text: str) -> str:
    try:
        body = json.loads(text)
    except ValueError:
        return text[:500] or f"Hermes returned HTTP {status}"
    err = body.get("error") if isinstance(body, dict) else None
    if isinstance(err, dict):
        return str(err.get("message") or err)
    return str(err or body)[:500]


def runtime_fields(spec: ModelSpec) -> dict[str, Any]:
    """Body fields that pin one turn to ``spec``. The Browser model lock makes Hermes fail closed
    instead of silently falling back to the global default model."""
    return {"model": spec.model, "provider": spec.provider, "require_model_lock": True}


class HermesClient:
    def __init__(self, base_url: str, key: str, http: aiohttp.ClientSession):
        self.base_url = base_url.rstrip("/")
        self.http = http
        self.headers = {"Authorization": f"Bearer {key}"}

    async def _json(self, method: str, path: str, **kwargs: Any) -> Any:
        timeout = kwargs.pop("timeout", aiohttp.ClientTimeout(total=30))
        async with self.http.request(
            method, self.base_url + path, headers=self.headers, timeout=timeout, **kwargs
        ) as resp:
            text = await resp.text()
            if resp.status >= 400:
                raise HermesError(resp.status, _error_message(resp.status, text))
            return json.loads(text) if text else {}

    async def health(self) -> bool:
        try:
            async with self.http.get(
                self.base_url + "/health", timeout=aiohttp.ClientTimeout(total=3)
            ) as resp:
                return resp.status == 200
        except aiohttp.ClientError, TimeoutError:
            return False

    async def list_sessions(
        self, *, limit: int = 50, offset: int = 0, include_children: bool = False
    ) -> list[dict[str, Any]]:
        params = {"limit": str(limit), "offset": str(offset)}
        if include_children:
            params["include_children"] = "true"
        data = await self._json("GET", "/api/sessions", params=params)
        return list(data.get("data") or [])

    async def get_session(self, session_id: str) -> dict[str, Any]:
        data = await self._json("GET", f"/api/sessions/{session_id}")
        return data.get("session") or {}

    async def create_session(self, *, title: str | None, spec: ModelSpec | None) -> dict[str, Any]:
        body: dict[str, Any] = {"source": "api_server"}
        if title:
            body["title"] = title
        if spec:
            body.update(runtime_fields(spec))
        data = await self._json("POST", "/api/sessions", json=body)
        return data.get("session") or {}

    async def messages(
        self, session_id: str, *, limit: int = 500, offset: int = 0, order: str = "latest"
    ) -> list[dict[str, Any]]:
        params = {"limit": str(limit), "offset": str(offset), "order": order}
        data = await self._json("GET", f"/api/sessions/{session_id}/messages", params=params)
        return list(data.get("data") or [])

    async def delete_session(self, session_id: str) -> bool:
        data = await self._json("DELETE", f"/api/sessions/{session_id}")
        return bool(data.get("deleted"))

    async def chat(self, session_id: str, message: str, spec: ModelSpec) -> dict[str, Any]:
        """One synchronous agent turn (no streaming); returns Hermes's completion object."""
        return await self._json(
            "POST",
            f"/api/sessions/{session_id}/chat",
            json={"message": message, **runtime_fields(spec)},
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=10),
        )

    async def stream_chat(
        self, session_id: str, message: str, spec: ModelSpec
    ) -> AsyncIterator[tuple[str, dict[str, Any]]]:
        """Yield raw ``(event_name, payload)`` frames from Hermes's session SSE stream."""
        async with self.http.post(
            f"{self.base_url}/api/sessions/{session_id}/chat/stream",
            headers=self.headers,
            json={"message": message, **runtime_fields(spec)},
            timeout=aiohttp.ClientTimeout(total=None, sock_connect=10, sock_read=600),
        ) as resp:
            if resp.status >= 400:
                raise HermesError(resp.status, _error_message(resp.status, await resp.text()))
            async for frame in parse_sse(resp.content.iter_any()):
                yield frame


async def parse_sse(chunks: AsyncIterator[bytes]) -> AsyncIterator[tuple[str, dict[str, Any]]]:
    buffer = b""
    event, data_lines = "", []
    async for chunk in chunks:
        buffer += chunk
        while b"\n" in buffer:
            raw, buffer = buffer.split(b"\n", 1)
            line = raw.decode("utf-8", "replace").rstrip("\r")
            if not line:
                if data_lines:
                    try:
                        payload = json.loads("\n".join(data_lines))
                    except ValueError:
                        payload = {"raw": "\n".join(data_lines)}
                    yield event or "message", payload if isinstance(payload, dict) else {}
                event, data_lines = "", []
            elif line.startswith(":"):
                yield "keepalive", {}
            elif line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].lstrip(" "))


class EventTranslator:
    """Map Hermes session-stream events onto the portal contract events
    (``delta`` / ``tool`` / ``done`` / ``error``). ``finished`` turns true on the terminal event.

    ``custom_provider``: Hermes's confirmed-model-lock check compares the requested provider name
    with the agent's runtime provider, which is the literal ``custom`` for named custom providers
    on the session-authority turn path. It marks a turn that ended normally as failed after the
    reply was already streamed and persisted, so for those models a ``run.failed`` whose exit
    reason is a normal text completion counts as done."""

    def __init__(self, *, custom_provider: bool = False) -> None:
        self.custom_provider = custom_provider
        self.streamed = False
        self.finished = False
        self.message_id: str | None = None
        self.final_text = ""

    def feed(self, name: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
        if self.finished:
            return []
        out: list[dict[str, Any]] = []
        match name:
            case "message.started":
                self.message_id = (payload.get("message") or {}).get("id") or self.message_id
            case "assistant.delta":
                text = payload.get("delta") or ""
                if text:
                    self.streamed = True
                    self.final_text += text
                    out.append({"type": "delta", "text": text})
            case "assistant.commentary":
                text = payload.get("text") or ""
                if text and not payload.get("already_streamed"):
                    self.streamed = True
                    self.final_text += text + "\n\n"
                    out.append({"type": "delta", "text": text + "\n\n"})
            case "tool.started" | "tool.completed" | "tool.failed":
                event: dict[str, Any] = {
                    "type": "tool",
                    "name": payload.get("tool_name") or "tool",
                    "status": "start" if name == "tool.started" else "end",
                }
                summary = payload.get("preview")
                if name == "tool.failed":
                    summary = f"failed: {summary}" if summary else "failed"
                if summary:
                    event["summary"] = str(summary)[:500]
                out.append(event)
            case "approval.request":
                out.append(
                    {
                        "type": "tool",
                        "name": "approval",
                        "status": "start",
                        "summary": str(payload.get("description") or payload.get("command") or "")[
                            :500
                        ],
                    }
                )
            case "assistant.completed":
                self.message_id = payload.get("message_id") or self.message_id
                content = payload.get("content") or ""
                if content and not self.streamed:
                    self.final_text = content
                    out.append({"type": "delta", "text": content})
                elif content:
                    self.final_text = content
            case "run.completed":
                out.append(self._done())
            case "run.failed" if (
                self.custom_provider
                and self.streamed
                and str(payload.get("turn_exit_reason") or "").startswith("text_response(")
            ):
                out.append(self._done())
            case "run.failed" | "run.cancelled" | "error":
                msg = (
                    payload.get("error")
                    or payload.get("message")
                    or payload.get("turn_exit_reason")
                    or (self.final_text if name == "run.failed" else "")
                    or name.replace(".", " ")
                )
                out.append(self._error(str(msg)))
            case "run.queued":
                out.append(self._error("Hermes queued the turn behind a live chat; try again"))
            case "done":
                out.append(self._done())
        return out

    def _done(self) -> dict[str, Any]:
        self.finished = True
        event: dict[str, Any] = {"type": "done"}
        if self.message_id:
            event["message_id"] = self.message_id
        return event

    def _error(self, message: str) -> dict[str, Any]:
        self.finished = True
        return {"type": "error", "message": message}
