import json
from pathlib import Path
from typing import Any

import pytest
from aiohttp import web

from portal.app import create_app
from portal.auth import hash_password
from portal.config import ModelSpec, Settings

PASSWORD = "correct horse battery staple"
HERMES_KEY = "test-hermes-key-0123456789"


class FakeHermes:
    """Minimal stand-in for the Hermes API server's session routes."""

    def __init__(self) -> None:
        self.sessions: dict[str, dict[str, Any]] = {
            "discord_1": {
                "id": "discord_1",
                "title": "From Discord",
                "source": "discord",
                "last_active": 1_700_000_000.0,
                "started_at": 1_699_999_000.0,
                "message_count": 2,
                "model": "gpt-5.5",
            }
        }
        self.messages: dict[str, list[dict[str, Any]]] = {
            "discord_1": [
                {"role": "user", "content": "hi", "timestamp": 1_699_999_100.0},
                {
                    "role": "assistant",
                    "content": "",
                    "timestamp": 1_699_999_101.0,
                    "tool_calls": [{"function": {"name": "terminal", "arguments": "{}"}}],
                },
                {"role": "tool", "content": "ok", "timestamp": 1_699_999_102.0},
                {"role": "assistant", "content": "hello!", "timestamp": 1_699_999_103.0},
            ]
        }
        self.stream_events: list[tuple[str, dict[str, Any]]] = []
        self.chat_requests: list[dict[str, Any]] = []
        self.sync_reply = "sync reply"
        self.counter = 0

    def authed(self, request: web.Request) -> None:
        if request.headers.get("Authorization") != f"Bearer {HERMES_KEY}":
            raise web.HTTPUnauthorized()

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/health", self.health)
        app.router.add_get("/api/sessions", self.list_sessions)
        app.router.add_post("/api/sessions", self.create_session)
        app.router.add_get("/api/sessions/{sid}", self.get_session)
        app.router.add_delete("/api/sessions/{sid}", self.delete_session)
        app.router.add_get("/api/sessions/{sid}/messages", self.get_messages)
        app.router.add_post("/api/sessions/{sid}/chat", self.chat)
        app.router.add_post("/api/sessions/{sid}/chat/stream", self.chat_stream)
        return app

    async def health(self, request: web.Request) -> web.Response:
        return web.json_response({"status": "ok"})

    def _session(self, request: web.Request) -> dict[str, Any]:
        self.authed(request)
        sid = request.match_info["sid"]
        if sid not in self.sessions:
            raise web.HTTPNotFound(
                text=json.dumps({"error": {"message": f"Session not found: {sid}"}}),
                content_type="application/json",
            )
        return self.sessions[sid]

    async def list_sessions(self, request: web.Request) -> web.Response:
        self.authed(request)
        limit = int(request.query.get("limit", 50))
        offset = int(request.query.get("offset", 0))
        rows = sorted(self.sessions.values(), key=lambda s: -s["last_active"])
        return web.json_response({"data": rows[offset : offset + limit]})

    async def create_session(self, request: web.Request) -> web.Response:
        self.authed(request)
        body = await request.json()
        self.counter += 1
        sid = f"api_{self.counter}"
        self.sessions[sid] = {
            "id": sid,
            "title": body.get("title"),
            "source": body.get("source", "api_server"),
            "last_active": 1_800_000_000.0 + self.counter,
            "started_at": 1_800_000_000.0,
            "message_count": 0,
            "model": body.get("model"),
            "_create_body": body,
        }
        self.messages[sid] = []
        return web.json_response({"session": self.sessions[sid]}, status=201)

    async def get_session(self, request: web.Request) -> web.Response:
        return web.json_response({"session": self._session(request)})

    async def delete_session(self, request: web.Request) -> web.Response:
        session = self._session(request)
        del self.sessions[session["id"]]
        return web.json_response({"deleted": True, "id": session["id"]})

    async def get_messages(self, request: web.Request) -> web.Response:
        session = self._session(request)
        return web.json_response({"data": self.messages.get(session["id"], [])})

    async def chat(self, request: web.Request) -> web.Response:
        session = self._session(request)
        body = await request.json()
        self.chat_requests.append(body)
        return web.json_response(
            {
                "session_id": session["id"],
                "status": "completed" if self.sync_reply else "failed",
                "message": {"role": "assistant", "content": self.sync_reply},
            }
        )

    async def chat_stream(self, request: web.Request) -> web.StreamResponse:
        self._session(request)
        self.chat_requests.append(await request.json())
        resp = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await resp.prepare(request)
        await resp.write(b": keepalive\n\n")
        for name, payload in self.stream_events:
            await resp.write(f"event: {name}\ndata: {json.dumps(payload)}\n\n".encode())
        return resp


class FakeOpenAI:
    def __init__(self) -> None:
        self.transcribed: list[bytes] = []
        self.spoken: list[dict[str, Any]] = []
        self.transcript = "what time is it"

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_post("/audio/transcriptions", self.transcriptions)
        app.router.add_post("/audio/speech", self.speech)
        return app

    async def transcriptions(self, request: web.Request) -> web.Response:
        assert request.headers["Authorization"] == "Bearer sk-test"
        form = await request.post()
        assert form["model"] == "whisper-1"
        self.transcribed.append(form["file"].file.read())
        return web.json_response({"text": self.transcript})

    async def speech(self, request: web.Request) -> web.Response:
        self.spoken.append(await request.json())
        return web.Response(body=b"ID3fake-mp3", content_type="audio/mpeg")


@pytest.fixture
def fake_hermes() -> FakeHermes:
    return FakeHermes()


@pytest.fixture
def fake_openai() -> FakeOpenAI:
    return FakeOpenAI()


@pytest.fixture
async def settings(aiohttp_server, fake_hermes, fake_openai, tmp_path: Path) -> Settings:
    hermes_server = await aiohttp_server(fake_hermes.app())
    openai_server = await aiohttp_server(fake_openai.app())
    hermes_url = str(hermes_server.make_url("")).rstrip("/")
    return Settings(
        home=tmp_path,
        hermes_url=hermes_url,
        hermes_key=HERMES_KEY,
        models={
            "claude": ModelSpec("claude", "Claude", "anthropic", "claude-opus-5-5", None),
            "openai": ModelSpec("openai", "GPT", "openai-api", "gpt-5.5", hermes_url + "/health"),
            "spark-deepseek": ModelSpec(
                "spark-deepseek", "DeepSeek", "spark", "deepseek", "http://127.0.0.1:9/"
            ),
        },
        password_hash=hash_password(PASSWORD, n=2**10),
        token_secret="t" * 48,
        openai_api_key="sk-test",
        openai_base_url=str(openai_server.make_url("")).rstrip("/"),
        client_ip_header="X-Test-IP",
    )


@pytest.fixture
async def client(aiohttp_client, settings):
    return await aiohttp_client(create_app(settings))


@pytest.fixture
async def token(client) -> str:
    resp = await client.post("/auth/login", json={"password": PASSWORD})
    assert resp.status == 200
    return (await resp.json())["token"]


@pytest.fixture
def auth(token) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def sse_events(raw: str) -> list[dict[str, Any]]:
    return [json.loads(line[6:]) for line in raw.splitlines() if line.startswith("data: ")]
