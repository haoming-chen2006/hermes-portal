import asyncio
import importlib.util
import ipaddress
import json
import logging
import re
from datetime import UTC, datetime
from typing import Any

import aiohttp
from aiohttp import web

from . import __version__, agent, voice
from .auth import LoginLimiter, TokenSigner, verify_password
from .config import Settings
from .hermes import HermesClient, HermesError
from .keys import HERMES, HTTP, LIMITER, SETTINGS, SIGNER

log = logging.getLogger("portal")

AVAILABILITY = web.AppKey("availability", agent.Availability)
CORS_PATTERNS = web.AppKey("cors_patterns", list)
PUBLIC_PATHS = {"/health", "/auth/login"}


def json_error(message: str, status: int, **headers: str) -> web.Response:
    return web.json_response({"error": message}, status=status, headers=headers or None)


def iso(ts: Any) -> str | None:
    if ts in (None, ""):
        return None
    try:
        return datetime.fromtimestamp(float(ts), UTC).isoformat().replace("+00:00", "Z")
    except TypeError, ValueError:
        return str(ts)


def compile_origin(pattern: str) -> re.Pattern[str]:
    return re.compile("^" + re.escape(pattern).replace(r"\*", "[A-Za-z0-9-]+") + "$")


def origin_allowed(app: web.Application, origin: str | None) -> bool:
    return bool(origin) and any(p.match(origin) for p in app[CORS_PATTERNS])


def client_ip(request: web.Request) -> str:
    peer = request.remote or "unknown"
    header = request.app[SETTINGS].client_ip_header
    try:
        loopback = ipaddress.ip_address(peer).is_loopback
    except ValueError:
        loopback = False
    if header and loopback and (forwarded := request.headers.get(header)):
        return forwarded.split(",")[0].strip()
    return peer


def bearer(request: web.Request) -> str:
    value = request.headers.get("Authorization", "")
    return value[7:].strip() if value[:7].lower() == "bearer " else ""


def authorized(request: web.Request) -> bool:
    signer = request.app[SIGNER]
    if (token := bearer(request)) and signer.verify(token):
        return True
    query_token = request.query.get("t", "")
    if query_token and request.path.startswith("/api/voice/audio/"):
        audio_id = request.match_info.get("audio_id", "")
        return bool(
            signer.verify(query_token) or signer.verify(query_token, scope=f"audio:{audio_id}")
        )
    return False


@web.middleware
async def preflight_middleware(request: web.Request, handler):
    if request.method == "OPTIONS" and "Access-Control-Request-Method" in request.headers:
        if not origin_allowed(request.app, request.headers.get("Origin")):
            return web.Response(status=403)
        return web.Response(
            status=204,
            headers={
                "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
                "Access-Control-Allow-Headers": "Authorization, Content-Type",
                "Access-Control-Max-Age": "600",
            },
        )
    return await handler(request)


@web.middleware
async def auth_middleware(request: web.Request, handler):
    if request.path.startswith("/api/") and not authorized(request):
        return json_error("unauthorized", 401, **{"WWW-Authenticate": "Bearer"})
    return await handler(request)


async def on_prepare(request: web.Request, response: web.StreamResponse) -> None:
    origin = request.headers.get("Origin")
    if origin_allowed(request.app, origin):
        response.headers["Access-Control-Allow-Origin"] = origin or ""
        response.headers["Access-Control-Expose-Headers"] = "Retry-After"
    response.headers.setdefault("Vary", "Origin")
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("Cache-Control", "no-store")


async def health(request: web.Request) -> web.Response:
    hermes_up = await request.app[HERMES].health()
    return web.json_response({"ok": True, "hermes": hermes_up, "version": __version__})


async def login(request: web.Request) -> web.Response:
    settings = request.app[SETTINGS]
    limiter = request.app[LIMITER]
    ip = client_ip(request)
    retry = limiter.check(ip)
    if retry:
        log.warning("login rate-limited ip=%s retry=%.0fs", ip, retry)
        return json_error("too many attempts", 429, **{"Retry-After": str(int(retry) + 1)})
    if not settings.password_hash:
        return json_error("portal password not configured; run `portal set-password`", 503)
    try:
        body = await request.json()
    except ValueError:
        body = None
    password = body.get("password") if isinstance(body, dict) else None
    if not isinstance(password, str) or not password or len(password) > 1024:
        limiter.failure()
        return json_error("invalid password", 401)
    ok = await asyncio.to_thread(verify_password, password, settings.password_hash)
    if not ok:
        limiter.failure()
        log.warning("login failed ip=%s", ip)
        return json_error("invalid password", 401)
    limiter.success(ip)
    token, exp = request.app[SIGNER].issue(settings.token_ttl_days * 86400)
    log.info("login ok ip=%s", ip)
    return web.json_response({"token": token, "expires_at": iso(exp)})


async def models(request: web.Request) -> web.Response:
    settings = request.app[SETTINGS]
    listing = await request.app[AVAILABILITY].models(request.app)
    return web.json_response({"default": settings.default_model, "models": listing})


def session_out(settings: Settings, s: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": s.get("id"),
        "title": s.get("title") or s.get("preview") or None,
        "source": s.get("source"),
        "updated_at": iso(s.get("last_active") or s.get("started_at")),
        "message_count": s.get("message_count") or 0,
        "model": agent.portal_model_id(settings, s.get("model")),
    }


def parse_before(value: str | None) -> float | None:
    if not value:
        return None
    try:
        return float(value)
    except ValueError:
        pass
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise web.HTTPBadRequest(
            text='{"error":"bad before"}', content_type="application/json"
        ) from exc
    return (dt if dt.tzinfo else dt.replace(tzinfo=UTC)).timestamp()


async def list_sessions(request: web.Request) -> web.Response:
    settings, hermes = request.app[SETTINGS], request.app[HERMES]
    try:
        limit = max(1, min(int(request.query.get("limit", "50")), 200))
    except ValueError:
        return json_error("bad limit", 400)
    before = parse_before(request.query.get("before"))
    out: list[dict[str, Any]] = []
    offset, page = 0, 200 if before else limit
    while len(out) < limit and offset < 5000:
        rows = await hermes.list_sessions(limit=page, offset=offset)
        for row in rows:
            ts = row.get("last_active") or row.get("started_at") or 0
            if before is None or float(ts) < before:
                out.append(session_out(settings, row))
        if len(rows) < page or before is None:
            break
        offset += page
    out.sort(key=lambda s: s["updated_at"] or "", reverse=True)
    return web.json_response({"sessions": out[:limit]})


async def read_json(request: web.Request) -> dict[str, Any]:
    if not request.can_read_body:
        return {}
    try:
        body = await request.json()
    except ValueError as exc:
        raise web.HTTPBadRequest(
            text='{"error":"invalid JSON"}', content_type="application/json"
        ) from exc
    if not isinstance(body, dict):
        raise web.HTTPBadRequest(
            text='{"error":"expected object"}', content_type="application/json"
        )
    return body


async def create_session(request: web.Request) -> web.Response:
    settings = request.app[SETTINGS]
    body = await read_json(request)
    title = body.get("title") if isinstance(body.get("title"), str) else None
    try:
        spec = agent.resolve_model(settings, body.get("model"))
    except agent.UnknownModel as exc:
        return json_error(str(exc), 400)
    session = await request.app[HERMES].create_session(title=title, spec=spec)
    out = session_out(settings, session)
    out["model"] = spec.id
    return web.json_response(out, status=201)


def flatten_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            str(p.get("text") or "")
            for p in content
            if isinstance(p, dict) and p.get("type") in (None, "text", "input_text")
        )
    return "" if content is None else str(content)


def message_out(m: dict[str, Any]) -> dict[str, Any] | None:
    role = m.get("role")
    if role not in ("user", "assistant") or m.get("display_kind") == "hidden":
        return None
    content = flatten_content(m.get("content"))
    tool_calls = []
    for call in m.get("tool_calls") or []:
        fn = call.get("function") if isinstance(call, dict) else None
        if isinstance(fn, dict):
            tool_calls.append({"name": fn.get("name"), "arguments": fn.get("arguments")})
    if not content and not tool_calls:
        return None
    out: dict[str, Any] = {"role": role, "content": content, "created_at": iso(m.get("timestamp"))}
    if tool_calls:
        out["tool_calls"] = tool_calls
    return out


async def session_messages(request: web.Request) -> web.Response:
    rows = await request.app[HERMES].messages(request.match_info["session_id"])
    messages = [m for m in (message_out(r) for r in rows) if m]
    return web.json_response({"messages": messages})


async def delete_session(request: web.Request) -> web.Response:
    await request.app[HERMES].delete_session(request.match_info["session_id"])
    return web.json_response({"ok": True})


async def chat(request: web.Request) -> web.StreamResponse:
    body = await read_json(request)
    message = body.get("message")
    if not isinstance(message, str) or not message.strip():
        return json_error("missing 'message'", 400)
    try:
        session_id, spec = await agent.ensure_session(
            request.app, request.match_info["session_id"], body.get("model")
        )
    except agent.UnknownModel as exc:
        return json_error(str(exc), 400)
    text = agent.with_page_context(message, body.get("page_context"))
    response = web.StreamResponse(
        headers={
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )
    await response.prepare(request)
    try:
        async for event in agent.stream_turn(request.app, session_id, text, spec):
            if event["type"] == "keepalive":
                await response.write(b": keepalive\n\n")
            else:
                await response.write(f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode())
    except ConnectionResetError, ConnectionError:
        log.info("chat client disconnected session=%s", session_id)
    return response


@web.middleware
async def hermes_error_middleware(request: web.Request, handler):
    try:
        return await handler(request)
    except HermesError as exc:
        status = exc.status if 400 <= exc.status < 600 else 502
        return json_error(exc.message, status)
    except (aiohttp.ClientError, TimeoutError) as exc:
        return json_error(f"Hermes unreachable: {exc}", 502)


def _install_channels(app: web.Application) -> None:
    if importlib.util.find_spec("portal.channels") is not None:
        from . import channels

        channels.setup(app)
        return

    async def not_implemented(_request: web.Request) -> web.Response:
        return json_error("channels not installed", 501)

    app.router.add_post("/api/notify/email", not_implemented)
    app.router.add_post("/api/notify/call", not_implemented)
    app.router.add_route("*", "/twilio/{tail:.*}", not_implemented)


async def _http_ctx(app: web.Application):
    settings = app[SETTINGS]
    http = aiohttp.ClientSession()
    app[HTTP] = http
    app[HERMES] = HermesClient(settings.hermes_url, settings.hermes_key, http)
    yield
    await http.close()


def create_app(settings: Settings) -> web.Application:
    if settings.default_model not in settings.models:
        raise ValueError(f"default_model {settings.default_model!r} is not in [models]")
    app = web.Application(
        client_max_size=voice.MAX_AUDIO_BYTES + 1024 * 1024,
        middlewares=[preflight_middleware, auth_middleware, hermes_error_middleware],
    )
    app[SETTINGS] = settings
    app[SIGNER] = TokenSigner(settings.token_secret)
    app[LIMITER] = LoginLimiter(
        per_minute=settings.login_per_minute,
        lockout_seconds=settings.lockout_seconds,
        global_failures_per_10min=settings.global_failures_per_10min,
    )
    app[AVAILABILITY] = agent.Availability()
    app[CORS_PATTERNS] = [compile_origin(o) for o in settings.cors_origins]
    app.cleanup_ctx.append(_http_ctx)
    app.on_response_prepare.append(on_prepare)
    app.router.add_get("/health", health)
    app.router.add_post("/auth/login", login)
    app.router.add_get("/api/models", models)
    app.router.add_get("/api/sessions", list_sessions)
    app.router.add_post("/api/sessions", create_session)
    app.router.add_get("/api/sessions/{session_id}/messages", session_messages)
    app.router.add_delete("/api/sessions/{session_id}", delete_session)
    app.router.add_post("/api/sessions/{session_id}/chat", chat)
    voice.setup(app)
    _install_channels(app)
    return app
