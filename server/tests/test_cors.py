import pytest

ALLOWED = [
    "https://haoming-chen2006.github.io",
    "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
    "http://localhost:5173",
]
DENIED = [
    "https://evil.example",
    "https://haoming-chen2006.github.io.evil.example",
    "http://localhost.evil.example",
    "http://localhost:80.evil.example",
    "null",
]


@pytest.mark.parametrize("origin", ALLOWED)
async def test_preflight_allowed(client, origin):
    resp = await client.options(
        "/api/sessions",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )
    assert resp.status == 204
    assert resp.headers["Access-Control-Allow-Origin"] == origin
    assert "Authorization" in resp.headers["Access-Control-Allow-Headers"]


@pytest.mark.parametrize("origin", DENIED)
async def test_preflight_denied(client, origin):
    resp = await client.options(
        "/api/sessions", headers={"Origin": origin, "Access-Control-Request-Method": "GET"}
    )
    assert resp.status == 403
    assert "Access-Control-Allow-Origin" not in resp.headers


async def test_actual_response_carries_cors(client, auth):
    origin = ALLOWED[0]
    resp = await client.get("/api/models", headers={**auth, "Origin": origin})
    assert resp.headers["Access-Control-Allow-Origin"] == origin
    resp = await client.get("/api/models", headers={**auth, "Origin": DENIED[0]})
    assert "Access-Control-Allow-Origin" not in resp.headers
    resp = await client.get("/api/models", headers={"Origin": origin})
    assert resp.status == 401
    assert resp.headers["Access-Control-Allow-Origin"] == origin


async def test_sse_response_carries_cors(client, auth, fake_hermes):
    fake_hermes.stream_events = [("run.completed", {})]
    origin = ALLOWED[1]
    resp = await client.post(
        "/api/sessions/discord_1/chat",
        json={"message": "hi"},
        headers={**auth, "Origin": origin},
    )
    assert resp.headers["Access-Control-Allow-Origin"] == origin
    assert resp.headers["Content-Type"].startswith("text/event-stream")
