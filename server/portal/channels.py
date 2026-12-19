"""Outbound channels: email-me, call-me (Twilio Programmable Voice), Twilio voice webhooks.

Routes registered by ``setup(app)``:

  POST /api/notify/email   {subject, body, html?}       -> {ok, message_id}
  POST /api/notify/call    {message, interactive?}      -> {ok, call_sid[, dry_run, request]}
  POST /twilio/voice       call answered (outbound) or inbound call to the Twilio number
  POST /twilio/gather      <Gather input="speech"> result -> agent turn
  POST /twilio/wait        long-poll redirect while an agent turn is still running
  POST /twilio/status      call status callback (cleans up per-call state)
  GET  /twilio/audio/{id}  OpenAI-TTS mp3 for <Play> (unguessable id, short TTL)

Bearer auth for ``/api/*`` is the portal's job (lane 1 middleware); that middleware must let
``/twilio/*`` through, because those requests are authenticated here by X-Twilio-Signature.

Call placement is stateless: the opening message and mode travel in the webhook URL, which
Twilio signs, so a call placed by the CLI (``python -m portal.channels call ...``) is handled by
the running portal exactly like one placed through ``/api/notify/call``. Per-call conversation
state (Hermes session id, pending agent turn) is keyed by Twilio's CallSid.

Agent turns go through ``portal.agent.run_turn`` (default model routing), unless
``app[AGENT_KEY]`` overrides it with an async ``(text, session_id | None) -> (reply, session_id)``.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import contextlib
import dataclasses
import hashlib
import hmac
import importlib.util
import json
import logging
import os
import re
import secrets
import sys
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from types import ModuleType
from typing import Any
from urllib.parse import urlencode, urlsplit, urlunsplit
from xml.sax.saxutils import escape, quoteattr

import aiohttp
from aiohttp import web

from .config import hermes_home, portal_home, read_env_file

log = logging.getLogger("portal.channels")

AgentFn = Callable[[str, str | None], Awaitable[tuple[str, str]]]
AGENT_KEY: web.AppKey[AgentFn] = web.AppKey("channels_agent", AgentFn)  # type: ignore[arg-type]

DEFAULT_EMAIL_SCRIPT = hermes_home() / "skills" / "email" / "email-me" / "scripts" / "email_me.py"
TWILIO_API = "https://api.twilio.com"
URL_MESSAGE_MAX = 1000
SAY_MAX = 1200
VOICE_PREFIX = (
    "[Phone call: Haoming is talking to you by voice. Answer in short, plain spoken "
    "sentences with no markdown, lists, or code.]\n\n"
)
GOODBYE = re.compile(
    r"^\s*(ok(ay)?[, ]+)?(bye|good ?bye|bye[- ]bye|hang up|end (the )?call|that'?s all|"
    r"that is all|i'?m done|nothing else)( for now)?[.!]*\s*$",
    re.IGNORECASE,
)


# ---------------------------------------------------------------- config


def load_env() -> dict[str, str]:
    """Same precedence as the portal's secrets: os.environ, ~/hermes-portal/.env, ~/.hermes/.env."""
    merged = read_env_file(hermes_home() / ".env")
    merged.update(read_env_file(portal_home() / ".env"))
    merged.update(os.environ)
    return merged


def _truthy(val: str | None) -> bool:
    return (val or "").strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class ChannelsConfig:
    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_from: str = ""
    call_to: str = ""
    public_url: str = ""
    force_dry_run: bool = False
    voice: str = "Polly.Joanna-Neural"
    language: str = "en-US"
    tts: str = "say"
    openai_api_key: str = ""
    openai_tts_model: str = "gpt-4o-mini-tts"
    openai_tts_voice: str = "alloy"
    email_script: Path = DEFAULT_EMAIL_SCRIPT
    twilio_api: str = TWILIO_API
    wait_seconds: float = 10.0
    max_turn_seconds: float = 300.0

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> ChannelsConfig:
        e = load_env() if env is None else env
        d = cls()
        return cls(
            twilio_account_sid=e.get("TWILIO_ACCOUNT_SID", ""),
            twilio_auth_token=e.get("TWILIO_AUTH_TOKEN", ""),
            twilio_from=e.get("TWILIO_FROM_NUMBER", ""),
            call_to=e.get("CALL_ME_TO_NUMBER", ""),
            public_url=e.get("PORTAL_PUBLIC_URL", "").rstrip("/"),
            force_dry_run=_truthy(e.get("CALL_ME_DRY_RUN")),
            voice=e.get("CALL_ME_VOICE", d.voice),
            language=e.get("CALL_ME_LANGUAGE", d.language),
            tts=e.get("CALL_ME_TTS", d.tts).lower(),
            openai_api_key=e.get("OPENAI_API_KEY", ""),
            openai_tts_model=e.get("CALL_ME_OPENAI_TTS_MODEL", d.openai_tts_model),
            openai_tts_voice=e.get("CALL_ME_OPENAI_TTS_VOICE", d.openai_tts_voice),
            email_script=Path(e.get("EMAIL_ME_SCRIPT", str(d.email_script))),
            twilio_api=e.get("TWILIO_API_BASE", d.twilio_api).rstrip("/"),
        )

    @property
    def twilio_ready(self) -> bool:
        return all(
            (self.twilio_account_sid, self.twilio_auth_token, self.twilio_from, self.call_to)
        )

    @property
    def dry_run(self) -> bool:
        return self.force_dry_run or not self.twilio_ready

    def missing(self) -> list[str]:
        pairs = {
            "TWILIO_ACCOUNT_SID": self.twilio_account_sid,
            "TWILIO_AUTH_TOKEN": self.twilio_auth_token,
            "TWILIO_FROM_NUMBER": self.twilio_from,
            "CALL_ME_TO_NUMBER": self.call_to,
            "PORTAL_PUBLIC_URL": self.public_url,
        }
        return [k for k, v in pairs.items() if not v]


# ---------------------------------------------------------------- Twilio signature


def twilio_signature(auth_token: str, url: str, params: Mapping[str, list[str]]) -> str:
    """X-Twilio-Signature: base64(HMAC-SHA1(token, url + sorted key/value concatenation))."""
    payload = url
    for key in sorted(params):
        for value in sorted(set(params[key])):
            payload += key + value
    digest = hmac.new(auth_token.encode(), payload.encode(), hashlib.sha1).digest()
    return base64.b64encode(digest).decode()


def _port_variants(url: str) -> list[str]:
    parts = urlsplit(url)
    default = {"https": 443, "http": 80}.get(parts.scheme)
    if parts.port is not None:
        if parts.port != default:
            return [url]
        return [url, urlunsplit(parts._replace(netloc=parts.hostname or ""))]
    return [url, urlunsplit(parts._replace(netloc=f"{parts.hostname}:{default}"))]


def validate_twilio_signature(
    auth_token: str, url: str, params: Mapping[str, list[str]], signature: str
) -> bool:
    if not auth_token or not signature:
        return False
    return any(
        hmac.compare_digest(twilio_signature(auth_token, u, params), signature)
        for u in _port_variants(url)
    )


# ---------------------------------------------------------------- TwiML


def _say(text: str, cfg: ChannelsConfig) -> str:
    return (
        f"<Say voice={quoteattr(cfg.voice)} language={quoteattr(cfg.language)}>{escape(text)}</Say>"
    )


def twiml(*verbs: str) -> str:
    return '<?xml version="1.0" encoding="UTF-8"?><Response>' + "".join(verbs) + "</Response>"


def gather(action: str, inner: str, cfg: ChannelsConfig) -> str:
    return (
        f'<Gather input="speech" action={quoteattr(action)} method="POST" speechTimeout="auto" '
        f'language={quoteattr(cfg.language)} actionOnEmptyResult="true">{inner}</Gather>'
    )


def one_way_twiml(message: str, cfg: ChannelsConfig) -> str:
    return twiml('<Pause length="1"/>', _say(message, cfg), "<Hangup/>")


def speakable(text: str, limit: int = SAY_MAX) -> str:
    """Turn an agent reply (often markdown) into something reasonable to read aloud."""
    text = re.sub(r"```.*?(```|$)", " (code omitted) ", text, flags=re.DOTALL)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"https?://\S+", "a link", text)
    text = re.sub(r"[`*_#>|~]+", "", text)
    text = re.sub(r"^\s*[-+]\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        cut = text[:limit].rsplit(". ", 1)[0].rstrip(".")
        text = cut + ". That's the short version; the full answer is in your Hermes session."
    return text or "Done."


# ---------------------------------------------------------------- state


@dataclass
class CallState:
    call_sid: str
    mode: str
    message: str
    session_id: str | None = None
    turn: int = 0
    pending: asyncio.Task[tuple[str, str]] | None = None
    turn_started: float = 0.0
    polls: int = 0
    empty_reprompts: int = 0
    created: float = field(default_factory=time.monotonic)


class Channels:
    def __init__(self, cfg: ChannelsConfig) -> None:
        self.cfg = cfg
        self.calls: dict[str, CallState] = {}
        self.audio: dict[str, tuple[bytes, float]] = {}
        self._http: aiohttp.ClientSession | None = None
        self._email_mod: ModuleType | None = None

    @property
    def http(self) -> aiohttp.ClientSession:
        if self._http is None or self._http.closed:
            self._http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60))
        return self._http

    async def close(self) -> None:
        for st in self.calls.values():
            if st.pending and not st.pending.done():
                st.pending.cancel()
        if self._http is not None:
            await self._http.close()

    def purge(self, max_age: float = 3 * 3600) -> None:
        now = time.monotonic()
        for sid in [s for s, st in self.calls.items() if now - st.created > max_age]:
            del self.calls[sid]
        for aid in [a for a, (_, ts) in self.audio.items() if now - ts > 900]:
            del self.audio[aid]

    # ---- email

    def _email(self) -> ModuleType:
        if self._email_mod is None:
            spec = importlib.util.spec_from_file_location("email_me", self.cfg.email_script)
            if spec is None or spec.loader is None:
                raise RuntimeError(f"email-me script not found at {self.cfg.email_script}")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            self._email_mod = mod
        return self._email_mod

    async def send_email(self, subject: str, body: str, html: bool | str | None) -> dict[str, Any]:
        mod = self._email()
        kwargs: dict[str, Any] = {}
        if isinstance(html, str) and html:
            kwargs["html_body"] = html
        elif html is True:
            kwargs["markdown"] = True
        return await asyncio.to_thread(mod.send, subject, body, **kwargs)

    # ---- placing calls

    def call_request(self, message: str, interactive: bool) -> dict[str, Any]:
        """The Twilio REST request that places the call (shown verbatim in dry-run)."""
        cfg = self.cfg
        form: dict[str, str] = {
            "To": cfg.call_to or "<CALL_ME_TO_NUMBER>",
            "From": cfg.twilio_from or "<TWILIO_FROM_NUMBER>",
        }
        base = cfg.public_url or "https://<PORTAL_PUBLIC_URL>"
        if interactive or cfg.tts == "openai":
            mode = "interactive" if interactive else "say"
            query = urlencode({"mode": mode, "msg": message[:URL_MESSAGE_MAX]})
            form["Url"] = f"{base}/twilio/voice?{query}"
            form["Method"] = "POST"
        else:
            form["Twiml"] = one_way_twiml(message, cfg)
        if cfg.public_url:
            form["StatusCallback"] = f"{base}/twilio/status"
            form["StatusCallbackMethod"] = "POST"
        sid = cfg.twilio_account_sid or "<TWILIO_ACCOUNT_SID>"
        return {
            "method": "POST",
            "url": f"{cfg.twilio_api}/2010-04-01/Accounts/{sid}/Calls.json",
            "form": form,
        }

    async def place_call(self, message: str, interactive: bool = False) -> dict[str, Any]:
        message = message.strip()
        if not message:
            raise ValueError("message is required")
        cfg = self.cfg
        if (interactive or cfg.tts == "openai") and not cfg.public_url and not cfg.dry_run:
            raise ValueError("PORTAL_PUBLIC_URL must be set for interactive or OpenAI-TTS calls")
        req = self.call_request(message, interactive)
        if cfg.dry_run:
            result: dict[str, Any] = {
                "ok": True,
                "dry_run": True,
                "call_sid": "DRYRUN" + secrets.token_hex(16),
                "missing": cfg.missing(),
                "request": req,
            }
            if "Url" not in req["form"]:
                result["twiml"] = req["form"]["Twiml"]
            log.info("call-me dry run: %s", json.dumps(req))
            return result
        auth = aiohttp.BasicAuth(cfg.twilio_account_sid, cfg.twilio_auth_token)
        async with self.http.post(req["url"], data=req["form"], auth=auth) as resp:
            data = await resp.json(content_type=None)
            if resp.status >= 300:
                raise RuntimeError(f"Twilio {resp.status}: {data.get('message', data)}")
        return {"ok": True, "call_sid": data["sid"], "status": data.get("status")}

    # ---- speech

    async def speak(self, text: str) -> str:
        cfg = self.cfg
        if cfg.tts == "openai" and cfg.openai_api_key and cfg.public_url:
            try:
                async with self.http.post(
                    "https://api.openai.com/v1/audio/speech",
                    headers={"Authorization": f"Bearer {cfg.openai_api_key}"},
                    json={
                        "model": cfg.openai_tts_model,
                        "voice": cfg.openai_tts_voice,
                        "input": text,
                        "response_format": "mp3",
                    },
                ) as resp:
                    resp.raise_for_status()
                    audio = await resp.read()
                aid = secrets.token_urlsafe(24)
                self.audio[aid] = (audio, time.monotonic())
                return f"<Play>{escape(cfg.public_url)}/twilio/audio/{aid}.mp3</Play>"
            except (aiohttp.ClientError, TimeoutError) as e:
                log.warning("OpenAI TTS failed, falling back to <Say>: %s", e)
        return _say(text, cfg)


CHANNELS_KEY: web.AppKey[Channels] = web.AppKey("channels", Channels)


# ---------------------------------------------------------------- HTTP handlers


def _ch(request: web.Request) -> Channels:
    return request.app[CHANNELS_KEY]


def _xml(body: str) -> web.Response:
    return web.Response(text=body, content_type="text/xml")


async def _verified_form(request: web.Request) -> dict[str, list[str]]:
    """Return the POST params if X-Twilio-Signature checks out, else raise 403."""
    ch = _ch(request)
    if not ch.cfg.twilio_auth_token or not ch.cfg.public_url:
        raise web.HTTPServiceUnavailable(text="Twilio webhooks not configured")
    post = await request.post()
    params: dict[str, list[str]] = {}
    for key, val in post.items():
        params.setdefault(key, []).append(str(val))
    url = ch.cfg.public_url + request.raw_path
    if not validate_twilio_signature(
        ch.cfg.twilio_auth_token, url, params, request.headers.get("X-Twilio-Signature", "")
    ):
        log.warning("rejected Twilio webhook with bad signature: %s", request.path_qs)
        raise web.HTTPForbidden(text="bad signature")
    return params


def _first(params: Mapping[str, list[str]], key: str) -> str:
    vals = params.get(key) or [""]
    return vals[0]


def _url(ch: Channels, path: str, **query: str | int) -> str:
    return f"{ch.cfg.public_url}{path}" + (f"?{urlencode(query)}" if query else "")


async def handle_notify_email(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except json.JSONDecodeError:
        return web.json_response({"ok": False, "error": "invalid JSON"}, status=400)
    subject, text = body.get("subject"), body.get("body")
    if not isinstance(subject, str) or not subject.strip() or not isinstance(text, str):
        return web.json_response(
            {"ok": False, "error": "subject and body are required"}, status=400
        )
    html = body.get("html")
    if html is not None and not isinstance(html, (bool, str)):
        return web.json_response(
            {"ok": False, "error": "html must be a bool or string"}, status=400
        )
    try:
        result = await _ch(request).send_email(subject, text, html)
    except Exception as e:  # noqa: BLE001 - surface any send failure to the caller
        log.exception("notify/email failed")
        return web.json_response({"ok": False, "error": str(e)}, status=502)
    return web.json_response({"ok": True, "message_id": result["id"]})


async def handle_notify_call(request: web.Request) -> web.Response:
    try:
        body = await request.json()
    except json.JSONDecodeError:
        return web.json_response({"ok": False, "error": "invalid JSON"}, status=400)
    message = body.get("message")
    if not isinstance(message, str) or not message.strip():
        return web.json_response({"ok": False, "error": "message is required"}, status=400)
    try:
        result = await _ch(request).place_call(message, bool(body.get("interactive")))
    except ValueError as e:
        return web.json_response({"ok": False, "error": str(e)}, status=400)
    except (RuntimeError, aiohttp.ClientError) as e:
        log.exception("notify/call failed")
        return web.json_response({"ok": False, "error": str(e)}, status=502)
    return web.json_response(result)


async def handle_voice(request: web.Request) -> web.Response:
    params = await _verified_form(request)
    ch = _ch(request)
    ch.purge()
    call_sid = _first(params, "CallSid")
    if _first(params, "Direction") == "inbound":
        if _first(params, "From") != ch.cfg.call_to:
            return _xml(
                twiml(_say("Sorry, this number is not accepting calls.", ch.cfg), "<Hangup/>")
            )
        mode, message = "interactive", "Hermes here. What do you need?"
    else:
        mode = request.query.get("mode", "say")
        message = request.query.get("msg", "") or "Hi Haoming, it's Hermes."
    if mode != "interactive":
        return _xml(twiml('<Pause length="1"/>', await ch.speak(message), "<Hangup/>"))
    ch.calls[call_sid] = CallState(call_sid=call_sid, mode=mode, message=message)
    return _xml(twiml(gather(_url(ch, "/twilio/gather"), await ch.speak(message), ch.cfg)))


async def _respond_to_turn(ch: Channels, st: CallState) -> web.Response:
    task = st.pending
    if task is None:
        return _xml(twiml(gather(_url(ch, "/twilio/gather"), "", ch.cfg)))
    try:
        reply, session_id = await asyncio.wait_for(
            asyncio.shield(task), timeout=ch.cfg.wait_seconds
        )
    except TimeoutError:
        st.polls += 1
        if time.monotonic() - st.turn_started > ch.cfg.max_turn_seconds:
            st.pending = None
            note = (
                "This is taking a while. I'll keep working on it; "
                "the answer will land in your Hermes session."
            )
            return _xml(twiml(gather(_url(ch, "/twilio/gather"), await ch.speak(note), ch.cfg)))
        filler = _say("Still working on it.", ch.cfg) if st.polls % 3 == 0 else ""
        redirect = (
            f'<Redirect method="POST">{escape(_url(ch, "/twilio/wait", turn=st.turn))}</Redirect>'
        )
        return _xml(twiml(filler, redirect))
    except Exception as e:  # noqa: BLE001 - any agent failure is spoken, call continues
        log.exception("agent turn failed on call %s", st.call_sid)
        st.pending = None
        msg = f"Sorry, that failed: {str(e)[:200] or type(e).__name__}. You can try again."
        return _xml(twiml(gather(_url(ch, "/twilio/gather"), _say(msg, ch.cfg), ch.cfg)))
    st.pending = None
    st.session_id = session_id or st.session_id
    return _xml(twiml(gather(_url(ch, "/twilio/gather"), await ch.speak(speakable(reply)), ch.cfg)))


def _portal_agent(app: web.Application) -> AgentFn:
    async def run(text: str, session_id: str | None) -> tuple[str, str]:
        from .agent import run_turn

        title = None if session_id else "Phone call " + time.strftime("%Y-%m-%d %H:%M")
        result = await run_turn(app, text, session_id=session_id, title=title)
        return result.text, result.session_id

    return run


def _record_session(st: CallState, task: asyncio.Task[tuple[str, str]]) -> None:
    if not task.cancelled() and task.exception() is None:
        st.session_id = task.result()[1]


async def handle_gather(request: web.Request) -> web.Response:
    params = await _verified_form(request)
    ch = _ch(request)
    call_sid = _first(params, "CallSid")
    st = ch.calls.get(call_sid)
    if st is None:
        st = ch.calls[call_sid] = CallState(call_sid=call_sid, mode="interactive", message="")
    speech = _first(params, "SpeechResult").strip()
    if not speech:
        st.empty_reprompts += 1
        if st.empty_reprompts >= 3:
            ch.calls.pop(call_sid, None)
            return _xml(
                twiml(_say("I didn't hear anything, so I'll hang up. Bye.", ch.cfg), "<Hangup/>")
            )
        return _xml(
            twiml(gather(_url(ch, "/twilio/gather"), _say("I'm listening.", ch.cfg), ch.cfg))
        )
    st.empty_reprompts = 0
    if GOODBYE.match(speech):
        ch.calls.pop(call_sid, None)
        return _xml(twiml(_say("Talk soon. Bye.", ch.cfg), "<Hangup/>"))
    if st.pending and not st.pending.done():
        st.pending.cancel()
    agent = request.app.get(AGENT_KEY) or _portal_agent(request.app)
    st.turn += 1
    st.polls = 0
    st.turn_started = time.monotonic()
    st.pending = asyncio.create_task(agent(VOICE_PREFIX + speech, st.session_id))
    st.pending.add_done_callback(lambda t: _record_session(st, t))
    return await _respond_to_turn(ch, st)


async def handle_wait(request: web.Request) -> web.Response:
    params = await _verified_form(request)
    ch = _ch(request)
    st = ch.calls.get(_first(params, "CallSid"))
    if st is None or str(st.turn) != request.query.get("turn"):
        return _xml(twiml(gather(_url(ch, "/twilio/gather"), "", ch.cfg)))
    return await _respond_to_turn(ch, st)


async def handle_status(request: web.Request) -> web.Response:
    params = await _verified_form(request)
    ch = _ch(request)
    status = _first(params, "CallStatus")
    log.info("call %s status %s", _first(params, "CallSid"), status)
    if status in {"completed", "busy", "failed", "no-answer", "canceled"}:
        ch.calls.pop(_first(params, "CallSid"), None)
    return web.Response(status=204)


async def handle_audio(request: web.Request) -> web.Response:
    entry = _ch(request).audio.get(request.match_info["aid"])
    if entry is None:
        raise web.HTTPNotFound()
    return web.Response(body=entry[0], content_type="audio/mpeg")


def setup(app: web.Application, cfg: ChannelsConfig | None = None) -> None:
    ch = Channels(cfg or ChannelsConfig.from_env())
    app[CHANNELS_KEY] = ch

    async def _close(_: web.Application) -> None:
        await ch.close()

    app.on_cleanup.append(_close)
    app.router.add_post("/api/notify/email", handle_notify_email)
    app.router.add_post("/api/notify/call", handle_notify_call)
    app.router.add_post("/twilio/voice", handle_voice)
    app.router.add_post("/twilio/gather", handle_gather)
    app.router.add_post("/twilio/wait", handle_wait)
    app.router.add_post("/twilio/status", handle_status)
    app.router.add_get("/twilio/audio/{aid}.mp3", handle_audio)


# ---------------------------------------------------------------- CLI (used by the call-me skill)


async def _cli_call(message: str, interactive: bool, dry_run: bool) -> dict[str, Any]:
    cfg = ChannelsConfig.from_env()
    if dry_run:
        cfg = dataclasses.replace(cfg, force_dry_run=True)
    ch = Channels(cfg)
    try:
        return await ch.place_call(message, interactive)
    finally:
        await ch.close()


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m portal.channels")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("call", help="Phone Haoming via Twilio")
    c.add_argument("message")
    c.add_argument(
        "--interactive", "-i", action="store_true", help="Converse with Hermes until hang-up"
    )
    c.add_argument(
        "--dry-run", action="store_true", help="Print the Twilio request instead of calling"
    )
    sub.add_parser("status", help="Show which call-me settings are configured")
    args = p.parse_args(argv)
    if args.cmd == "status":
        cfg = ChannelsConfig.from_env()
        print(
            json.dumps({"dry_run": cfg.dry_run, "missing": cfg.missing(), "tts": cfg.tts}, indent=2)
        )
        return 0
    with contextlib.suppress(KeyboardInterrupt):
        try:
            result = asyncio.run(_cli_call(args.message, args.interactive, args.dry_run))
        except (ValueError, RuntimeError, aiohttp.ClientError) as e:
            print(json.dumps({"ok": False, "error": str(e)}))
            return 1
        print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
