"""/api/voice: speech → Whisper transcript → agent turn → OpenAI TTS mp3 (cached with expiry)."""

import asyncio
import re
import secrets
import time
from pathlib import Path

import aiohttp
from aiohttp import web

from . import agent
from .config import Settings
from .hermes import HermesError
from .keys import HTTP, SETTINGS, SIGNER

MAX_AUDIO_BYTES = 25 * 1024 * 1024
TTS_CHAR_LIMIT = 4000
AUDIO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{16,64}$")
EXTENSIONS = {
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/m4a": "m4a",
    "audio/webm": "webm",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/wave": "wav",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
}


class OpenAIError(Exception):
    pass


def _audio_filename(filename: str | None, content_type: str | None) -> str:
    suffix = Path(filename or "").suffix.lower().lstrip(".")
    if suffix in {"m4a", "mp4", "webm", "wav", "mp3", "mpga", "mpeg", "ogg", "oga", "flac"}:
        return f"audio.{suffix}"
    base = (content_type or "").split(";")[0].strip().lower()
    return f"audio.{EXTENSIONS.get(base, 'webm')}"


async def transcribe(
    http: aiohttp.ClientSession, settings: Settings, audio: bytes, filename: str
) -> str:
    form = aiohttp.FormData()
    form.add_field("model", settings.stt_model)
    form.add_field("file", audio, filename=filename, content_type="application/octet-stream")
    async with http.post(
        f"{settings.openai_base_url}/audio/transcriptions",
        headers={"Authorization": f"Bearer {settings.openai_api_key}"},
        data=form,
        timeout=aiohttp.ClientTimeout(total=120),
    ) as resp:
        body = await resp.json(content_type=None)
        if resp.status >= 400:
            raise OpenAIError(f"transcription failed ({resp.status}): {body}")
        return str(body.get("text") or "").strip()


def speakable(text: str) -> str:
    text = re.sub(r"```.*?```", " (code omitted) ", text, flags=re.S)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s*", "", text, flags=re.M)
    text = re.sub(r"[*_~]{1,3}", "", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text[:TTS_CHAR_LIMIT]


async def synthesize(http: aiohttp.ClientSession, settings: Settings, text: str) -> bytes:
    async with http.post(
        f"{settings.openai_base_url}/audio/speech",
        headers={"Authorization": f"Bearer {settings.openai_api_key}"},
        json={
            "model": settings.tts_model,
            "voice": settings.tts_voice,
            "input": text,
            "response_format": "mp3",
        },
        timeout=aiohttp.ClientTimeout(total=120),
    ) as resp:
        data = await resp.read()
        if resp.status >= 400:
            raise OpenAIError(f"speech synthesis failed ({resp.status}): {data[:300]!r}")
        return data


class AudioStore:
    def __init__(self, directory: Path, ttl_seconds: int):
        self.directory = directory
        self.ttl = ttl_seconds

    def save(self, data: bytes) -> str:
        self.directory.mkdir(parents=True, exist_ok=True)
        audio_id = secrets.token_urlsafe(18)
        (self.directory / f"{audio_id}.mp3").write_bytes(data)
        return audio_id

    def path(self, audio_id: str) -> Path | None:
        if not AUDIO_ID_RE.match(audio_id):
            return None
        path = self.directory / f"{audio_id}.mp3"
        if not path.exists() or time.time() - path.stat().st_mtime > self.ttl:
            return None
        return path

    def cleanup(self) -> int:
        removed = 0
        if not self.directory.exists():
            return 0
        cutoff = time.time() - self.ttl
        for path in self.directory.glob("*.mp3"):
            if path.stat().st_mtime < cutoff:
                path.unlink(missing_ok=True)
                removed += 1
        return removed


AUDIO = web.AppKey("audio_store", AudioStore)


async def handle_voice(request: web.Request) -> web.Response:
    app = request.app
    settings = app[SETTINGS]
    if not settings.openai_api_key:
        return web.json_response({"error": "OPENAI_API_KEY is not configured"}, status=503)
    if not request.content_type.startswith("multipart/"):
        return web.json_response({"error": "expected multipart/form-data"}, status=400)
    fields: dict[str, str] = {}
    audio: bytes | None = None
    filename = "audio.webm"
    reader = await request.multipart()
    while (part := await reader.next()) is not None:
        if not isinstance(part, aiohttp.BodyPartReader):
            continue
        if part.name == "audio":
            audio = bytes(await part.read())
            filename = _audio_filename(part.filename, part.headers.get("Content-Type"))
        elif part.name:
            fields[part.name] = (await part.text())[:200]
    if not audio:
        return web.json_response({"error": "missing 'audio' file"}, status=400)
    if len(audio) > MAX_AUDIO_BYTES:
        return web.json_response({"error": "audio exceeds 25 MB"}, status=413)

    http = app[HTTP]
    try:
        transcript = await transcribe(http, settings, audio, filename)
    except (OpenAIError, aiohttp.ClientError, TimeoutError) as exc:
        return web.json_response({"error": str(exc)}, status=502)
    if not transcript:
        return web.json_response({"error": "no speech recognised"}, status=422)

    try:
        turn = await agent.run_turn(
            app,
            transcript,
            session_id=fields.get("session_id") or None,
            model=fields.get("model") or None,
            title=f"Voice {time.strftime('%Y-%m-%d %H:%M')}",
        )
    except agent.UnknownModel as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except HermesError as exc:
        return web.json_response({"error": exc.message}, status=exc.status)

    response: dict[str, str] = {
        "session_id": turn.session_id,
        "transcript": transcript,
        "reply": turn.text,
    }
    if fields.get("tts", "1") != "0" and turn.text.strip():
        try:
            mp3 = await synthesize(http, settings, speakable(turn.text))
        except (OpenAIError, aiohttp.ClientError, TimeoutError) as exc:
            response["tts_error"] = str(exc)
        else:
            audio_id = app[AUDIO].save(mp3)
            token, _ = app[SIGNER].issue(settings.audio_ttl_seconds, scope=f"audio:{audio_id}")
            response["audio_url"] = f"/api/voice/audio/{audio_id}?t={token}"
    return web.json_response(response)


async def handle_audio(request: web.Request) -> web.StreamResponse:
    path = request.app[AUDIO].path(request.match_info["audio_id"])
    if path is None:
        return web.json_response({"error": "audio not found or expired"}, status=404)
    return web.FileResponse(
        path, headers={"Content-Type": "audio/mpeg", "Cache-Control": "private"}
    )


async def _cleanup_loop(app: web.Application) -> None:
    while True:
        await asyncio.to_thread(app[AUDIO].cleanup)
        await asyncio.sleep(3600)


async def _cleanup_ctx(app: web.Application):
    task = asyncio.create_task(_cleanup_loop(app))
    yield
    task.cancel()


def setup(app: web.Application) -> None:
    settings = app[SETTINGS]
    app[AUDIO] = AudioStore(settings.audio_dir, settings.audio_ttl_seconds)
    app.router.add_post("/api/voice", handle_voice)
    app.router.add_get("/api/voice/audio/{audio_id}", handle_audio)
    app.cleanup_ctx.append(_cleanup_ctx)
