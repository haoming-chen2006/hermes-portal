from portal.hermes import EventTranslator

from .conftest import sse_events


def test_translator_streamed_turn():
    t = EventTranslator()
    frames = [
        ("run.started", {}),
        ("message.started", {"message": {"id": "msg_1"}}),
        ("tool.progress", {"tool_name": "_thinking", "delta": "hmm"}),
        ("tool.started", {"tool_name": "terminal", "preview": "ls -la"}),
        ("tool.completed", {"tool_name": "terminal", "preview": "ls -la"}),
        ("assistant.delta", {"delta": "Hel"}),
        ("assistant.delta", {"delta": "lo"}),
        ("assistant.completed", {"message_id": "msg_1", "content": "Hello"}),
        ("run.completed", {}),
        ("done", {}),
    ]
    out = [e for name, payload in frames for e in t.feed(name, payload)]
    assert out == [
        {"type": "tool", "name": "terminal", "status": "start", "summary": "ls -la"},
        {"type": "tool", "name": "terminal", "status": "end", "summary": "ls -la"},
        {"type": "delta", "text": "Hel"},
        {"type": "delta", "text": "lo"},
        {"type": "done", "message_id": "msg_1"},
    ]
    assert t.final_text == "Hello"


def test_translator_unstreamed_completion_and_failure():
    t = EventTranslator()
    out = t.feed("assistant.completed", {"content": "whole answer"})
    assert out == [{"type": "delta", "text": "whole answer"}]
    t2 = EventTranslator()
    t2.feed("tool.failed", {"tool_name": "web"})
    out = t2.feed("run.failed", {"turn_exit_reason": "max_iterations"})
    assert out == [{"type": "error", "message": "max_iterations"}]
    assert t2.feed("done", {}) == []


async def test_models_availability(client, auth):
    body = await (await client.get("/api/models", headers=auth)).json()
    assert body["default"] == "claude"
    by_id = {m["id"]: m for m in body["models"]}
    assert set(by_id) == {"claude", "openai", "spark-deepseek"}
    assert by_id["claude"]["available"] is True
    assert by_id["openai"]["available"] is True
    assert by_id["spark-deepseek"]["available"] is False
    assert by_id["openai"]["provider"] == "openai-api"


async def test_session_crud(client, auth, fake_hermes):
    resp = await client.post("/api/sessions", json={"title": "T", "model": "openai"}, headers=auth)
    assert resp.status == 201
    created = await resp.json()
    assert created["title"] == "T" and created["model"] == "openai"
    sent = fake_hermes.sessions[created["id"]]["_create_body"]
    assert sent["provider"] == "openai-api" and sent["model"] == "gpt-5.5"
    assert sent["require_model_lock"] is True

    listing = await (await client.get("/api/sessions", headers=auth)).json()
    ids = [s["id"] for s in listing["sessions"]]
    assert ids == [created["id"], "discord_1"]
    discord = listing["sessions"][1]
    assert discord == {
        "id": "discord_1",
        "title": "From Discord",
        "source": "discord",
        "updated_at": "2023-11-14T22:13:20Z",
        "message_count": 2,
        "model": "openai",
    }
    before = await (
        await client.get("/api/sessions?before=2024-01-01T00:00:00Z", headers=auth)
    ).json()
    assert [s["id"] for s in before["sessions"]] == ["discord_1"]

    resp = await client.delete(f"/api/sessions/{created['id']}", headers=auth)
    assert await resp.json() == {"ok": True}
    resp = await client.delete(f"/api/sessions/{created['id']}", headers=auth)
    assert resp.status == 404


async def test_bad_model_rejected(client, auth):
    resp = await client.post("/api/sessions", json={"model": "gpt-2"}, headers=auth)
    assert resp.status == 400


async def test_messages_projection(client, auth):
    body = await (await client.get("/api/sessions/discord_1/messages", headers=auth)).json()
    assert body["messages"] == [
        {"role": "user", "content": "hi", "created_at": "2023-11-14T21:58:20Z"},
        {
            "role": "assistant",
            "content": "",
            "created_at": "2023-11-14T21:58:21Z",
            "tool_calls": [{"name": "terminal", "arguments": "{}"}],
        },
        {"role": "assistant", "content": "hello!", "created_at": "2023-11-14T21:58:23Z"},
    ]


async def test_chat_stream_translation(client, auth, fake_hermes):
    fake_hermes.stream_events = [
        ("run.started", {}),
        ("message.started", {"message": {"id": "msg_9"}}),
        ("tool.started", {"tool_name": "web_search", "preview": "weather"}),
        ("tool.completed", {"tool_name": "web_search"}),
        ("assistant.delta", {"delta": "Sunny"}),
        ("assistant.completed", {"message_id": "msg_9", "content": "Sunny"}),
        ("run.completed", {}),
        ("done", {}),
    ]
    resp = await client.post(
        "/api/sessions/discord_1/chat",
        json={
            "message": "weather?",
            "model": "claude",
            "page_context": {"url": "https://x.test", "title": "X", "selection": "line1\nline2"},
        },
        headers=auth,
    )
    assert resp.status == 200
    raw = await resp.text()
    assert ": keepalive" in raw
    assert sse_events(raw) == [
        {"type": "session", "id": "discord_1"},
        {"type": "tool", "name": "web_search", "status": "start", "summary": "weather"},
        {"type": "tool", "name": "web_search", "status": "end"},
        {"type": "delta", "text": "Sunny"},
        {"type": "done", "message_id": "msg_9"},
    ]
    sent = fake_hermes.chat_requests[-1]
    assert sent["provider"] == "anthropic" and sent["model"] == "claude-opus-5-5"
    assert sent["message"].startswith("[Page context from the browser overlay]\nTitle: X\n")
    assert "> line1\n> line2" in sent["message"]
    assert sent["message"].endswith("\n\nweather?")


async def test_chat_uses_session_model_when_unspecified(client, auth, fake_hermes):
    fake_hermes.stream_events = [("run.completed", {})]
    resp = await client.post("/api/sessions/discord_1/chat", json={"message": "x"}, headers=auth)
    await resp.text()
    assert fake_hermes.chat_requests[-1]["provider"] == "openai-api"


async def test_chat_unknown_session_and_truncated_stream(client, auth, fake_hermes):
    resp = await client.post("/api/sessions/nope/chat", json={"message": "x"}, headers=auth)
    assert resp.status == 404
    fake_hermes.stream_events = [("assistant.delta", {"delta": "par"})]
    resp = await client.post("/api/sessions/discord_1/chat", json={"message": "x"}, headers=auth)
    events = sse_events(await resp.text())
    assert events[-1] == {"type": "error", "message": "Hermes stream ended unexpectedly"}


async def test_channels_stub_or_installed(client, auth):
    resp = await client.post("/api/notify/email", json={"subject": "s", "body": "b"}, headers=auth)
    assert resp.status in (501, 200, 400, 502, 503)


def test_translator_custom_provider_lock_false_positive():
    frames = [
        ("assistant.delta", {"delta": "hi"}),
        ("assistant.completed", {"content": ""}),
        ("run.failed", {"turn_exit_reason": "text_response(finish_reason=stop)"}),
    ]
    strict, lenient = EventTranslator(), EventTranslator(custom_provider=True)
    assert [e for f in frames for e in strict.feed(*f)][-1]["type"] == "error"
    assert [e for f in frames for e in lenient.feed(*f)][-1] == {"type": "done"}
    unstreamed = EventTranslator(custom_provider=True)
    out = unstreamed.feed("run.failed", {"turn_exit_reason": "text_response(finish_reason=stop)"})
    assert out[0]["type"] == "error"


async def test_run_turn_recovers_custom_provider_reply(client, fake_hermes):
    from dataclasses import replace

    from portal import agent
    from portal.keys import SETTINGS

    app = client.server.app
    spec = replace(app[SETTINGS].models["spark-deepseek"], hermes_custom_provider=True)
    models = {**app[SETTINGS].models, "spark-deepseek": spec}
    object.__setattr__(app[SETTINGS], "models", models)
    fake_hermes.sync_reply = ""
    fake_hermes.messages["discord_1"].append({"role": "assistant", "content": "persisted reply"})
    turn = await agent.run_turn(app, "x", session_id="discord_1", model="spark-deepseek")
    assert turn.text == "persisted reply"
    assert turn.status == "completed"
