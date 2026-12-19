import asyncio
import base64
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
from aiohttp import web
from yarl import URL

from portal import channels
from portal.channels import (
    AGENT_KEY,
    CHANNELS_KEY,
    ChannelsConfig,
    speakable,
    twilio_signature,
    validate_twilio_signature,
)

PUBLIC = "https://portal.example.com"
TOKEN = "test-auth-token"
HAOMING = "+15105550100"


def make_cfg(**overrides) -> ChannelsConfig:
    base = {
        "twilio_account_sid": "ACtest",
        "twilio_auth_token": TOKEN,
        "twilio_from": "+15105550199",
        "call_to": HAOMING,
        "public_url": PUBLIC,
        "wait_seconds": 1.0,
    }
    base.update(overrides)
    return ChannelsConfig(**base)


class FakeAgent:
    def __init__(self, reply="Sure.", delay=0.0, fail=False):
        self.reply, self.delay, self.fail = reply, delay, fail
        self.calls: list[tuple[str, str | None]] = []

    async def __call__(self, text, session_id):
        self.calls.append((text, session_id))
        await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("model exploded")
        return f"{self.reply} (turn {len(self.calls)})", session_id or "sess_1"


async def make_client(aiohttp_client, cfg=None, agent=None):
    app = web.Application()
    channels.setup(app, cfg or make_cfg())
    if agent is not None:
        app[AGENT_KEY] = agent
    return await aiohttp_client(app)


async def twilio_post(client, path_qs, params, token=TOKEN, signature=None):
    sig = signature or twilio_signature(
        token, PUBLIC + path_qs, {k: [v] for k, v in params.items()}
    )
    # encoded=True: send the exact bytes that were signed, as Twilio does.
    url = URL(path_qs, encoded=True)
    return await client.post(url, data=params, headers={"X-Twilio-Signature": sig})


def path_of(url: str) -> str:
    parts = urlsplit(url)
    return parts.path + (f"?{parts.query}" if parts.query else "")


def gather_action(xml: str) -> str:
    start = xml.index('action="') + len('action="')
    return path_of(xml[start : xml.index('"', start)].replace("&amp;", "&"))


# ---------------------------------------------------------------- signature


def test_signature_matches_twilio_reference_vector():
    # Value computed with twilio-python's RequestValidator for Twilio's documented example.
    params = {
        "CallSid": ["CA1234567890ABCDE"],
        "Caller": ["+12349013030"],
        "Digits": ["1234"],
        "From": ["+12349013030"],
        "To": ["+18005551212"],
    }
    url = "https://mycompany.com/myapp.php?foo=1&bar=2"
    assert twilio_signature("12345", url, params) == "0/KCTR6DLpKmkAf8muzZqo1nDgQ="
    assert validate_twilio_signature("12345", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")
    port_url = "https://mycompany.com:443/myapp.php?foo=1&bar=2"
    assert validate_twilio_signature("12345", port_url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")
    assert not validate_twilio_signature("12345", url, params, "wrong")
    assert not validate_twilio_signature("", url, params, "0/KCTR6DLpKmkAf8muzZqo1nDgQ=")


async def test_webhook_rejects_bad_or_missing_signature(aiohttp_client):
    client = await make_client(aiohttp_client)
    params = {"CallSid": "CA1", "Direction": "outbound-api"}
    resp = await client.post("/twilio/voice?mode=say&msg=hi", data=params)
    assert resp.status == 403
    resp = await twilio_post(client, "/twilio/voice?mode=say&msg=hi", params, token="other-token")
    assert resp.status == 403
    # Signature over a different message must not validate (query is covered by the signature).
    forged = twilio_signature(TOKEN, PUBLIC + "/twilio/voice?mode=say&msg=hi", {})
    resp = await twilio_post(client, "/twilio/voice?mode=say&msg=evil", params, signature=forged)
    assert resp.status == 403


async def test_webhooks_unavailable_without_twilio_config(aiohttp_client):
    client = await make_client(aiohttp_client, make_cfg(twilio_auth_token=""))
    resp = await client.post("/twilio/voice", data={"CallSid": "CA1"})
    assert resp.status == 503


# ---------------------------------------------------------------- voice flows


async def test_one_way_voice_webhook_says_message_and_hangs_up(aiohttp_client):
    client = await make_client(aiohttp_client)
    q = "/twilio/voice?" + urlencode({"mode": "say", "msg": "Build <done> & green"})
    resp = await twilio_post(client, q, {"CallSid": "CA1", "Direction": "outbound-api"})
    assert resp.status == 200
    assert resp.content_type == "text/xml"
    xml = await resp.text()
    assert "<Say" in xml and "Build &lt;done&gt; &amp; green" in xml
    assert xml.endswith("<Hangup/></Response>")
    assert "<Gather" not in xml


async def test_interactive_gather_loop_keeps_session_until_goodbye(aiohttp_client):
    agent = FakeAgent(reply="**Four**, see [docs](https://x.y)")
    client = await make_client(aiohttp_client, agent=agent)
    ch = client.app[CHANNELS_KEY]
    base = {"CallSid": "CA42", "Direction": "outbound-api"}

    q = "/twilio/voice?" + urlencode({"mode": "interactive", "msg": "Hi, it's Hermes."})
    xml = await (await twilio_post(client, q, base)).text()
    assert '<Gather input="speech"' in xml and "Hi, it&#x27;s Hermes." not in xml
    assert "Hi, it's Hermes." in xml
    action = gather_action(xml)
    assert action == "/twilio/gather"
    assert "CA42" in ch.calls

    xml = await (await twilio_post(client, action, {**base, "SpeechResult": "what's 2+2"})).text()
    assert "Four, see docs (turn 1)" in xml
    assert "**" not in xml and "x.y" not in xml
    assert "<Gather" in xml
    assert agent.calls[0][0].endswith("what's 2+2")
    assert agent.calls[0][0].startswith("[Phone call:")
    assert agent.calls[0][1] is None

    xml = await (await twilio_post(client, action, {**base, "SpeechResult": "and 3+3?"})).text()
    assert "(turn 2)" in xml
    assert agent.calls[1][1] == "sess_1"

    xml = await (await twilio_post(client, action, {**base, "SpeechResult": "Okay, bye."})).text()
    assert "<Hangup/>" in xml
    assert len(agent.calls) == 2
    assert "CA42" not in ch.calls


async def test_slow_agent_redirects_to_wait_then_speaks_reply(aiohttp_client):
    agent = FakeAgent(reply="Deployed", delay=0.3)
    client = await make_client(aiohttp_client, make_cfg(wait_seconds=0.05), agent=agent)
    base = {"CallSid": "CA7", "Direction": "outbound-api"}
    await twilio_post(client, "/twilio/voice?mode=interactive&msg=hi", base)

    xml = await (
        await twilio_post(client, "/twilio/gather", {**base, "SpeechResult": "ship"})
    ).text()
    assert "<Redirect" in xml
    wait = path_of(xml.split(">")[-3].split("<")[0].replace("&amp;", "&"))
    assert wait == "/twilio/wait?turn=1"

    for _ in range(40):
        xml = await (await twilio_post(client, wait, base)).text()
        if "<Redirect" not in xml:
            break
    assert "Deployed (turn 1)" in xml
    assert "<Gather" in xml
    assert len(agent.calls) == 1

    # A stale redirect for an old turn just listens again instead of re-speaking.
    xml = await (await twilio_post(client, "/twilio/wait?turn=0", base)).text()
    assert "<Gather" in xml and "Deployed" not in xml


async def test_agent_failure_is_spoken_and_call_continues(aiohttp_client):
    client = await make_client(aiohttp_client, agent=FakeAgent(fail=True))
    base = {"CallSid": "CA9", "Direction": "outbound-api"}
    await twilio_post(client, "/twilio/voice?mode=interactive&msg=hi", base)
    xml = await (await twilio_post(client, "/twilio/gather", {**base, "SpeechResult": "go"})).text()
    assert "model exploded" in xml and "<Gather" in xml


async def test_silence_reprompts_then_hangs_up(aiohttp_client):
    client = await make_client(aiohttp_client, agent=FakeAgent())
    base = {"CallSid": "CA3", "Direction": "outbound-api"}
    await twilio_post(client, "/twilio/voice?mode=interactive&msg=hi", base)
    for _ in range(2):
        xml = await (await twilio_post(client, "/twilio/gather", base)).text()
        assert "listening" in xml and "<Gather" in xml
    xml = await (await twilio_post(client, "/twilio/gather", base)).text()
    assert "<Hangup/>" in xml


async def test_inbound_call_only_accepted_from_haoming(aiohttp_client):
    client = await make_client(aiohttp_client, agent=FakeAgent())
    stranger = {"CallSid": "CA5", "Direction": "inbound", "From": "+15550001111"}
    xml = await (await twilio_post(client, "/twilio/voice", stranger)).text()
    assert "<Hangup/>" in xml and "<Gather" not in xml
    me = {"CallSid": "CA6", "Direction": "inbound", "From": HAOMING}
    xml = await (await twilio_post(client, "/twilio/voice", me)).text()
    assert "Hermes here" in xml and "<Gather" in xml


async def test_status_callback_clears_call_state(aiohttp_client):
    client = await make_client(aiohttp_client, agent=FakeAgent())
    base = {"CallSid": "CA8", "Direction": "outbound-api"}
    await twilio_post(client, "/twilio/voice?mode=interactive&msg=hi", base)
    assert "CA8" in client.app[CHANNELS_KEY].calls
    resp = await twilio_post(client, "/twilio/status", {**base, "CallStatus": "completed"})
    assert resp.status == 204
    assert "CA8" not in client.app[CHANNELS_KEY].calls


# ---------------------------------------------------------------- placing calls


async def test_notify_call_dry_run_renders_request(aiohttp_client):
    client = await make_client(aiohttp_client, make_cfg(force_dry_run=True))
    resp = await client.post("/api/notify/call", json={"message": "Tests are green"})
    data = await resp.json()
    assert resp.status == 200 and data["ok"] and data["dry_run"]
    assert data["call_sid"].startswith("DRYRUN")
    form = data["request"]["form"]
    assert form["To"] == HAOMING and "Tests are green" in form["Twiml"]
    assert form["StatusCallback"] == PUBLIC + "/twilio/status"

    resp = await client.post(
        "/api/notify/call", json={"message": "Let's talk", "interactive": True}
    )
    form = (await resp.json())["request"]["form"]
    url = urlsplit(form["Url"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == PUBLIC + "/twilio/voice"
    assert parse_qs(url.query) == {"mode": ["interactive"], "msg": ["Let's talk"]}

    resp = await client.post("/api/notify/call", json={"message": "  "})
    assert resp.status == 400


async def test_notify_call_without_creds_is_dry_run(aiohttp_client):
    client = await make_client(aiohttp_client, ChannelsConfig())
    data = await (await client.post("/api/notify/call", json={"message": "hi"})).json()
    assert data["dry_run"] and "TWILIO_ACCOUNT_SID" in data["missing"]


async def test_notify_call_hits_twilio_rest_api(aiohttp_client, aiohttp_server):
    seen = {}

    async def calls(request):
        seen["path"] = request.path
        seen["auth"] = request.headers["Authorization"]
        seen["form"] = dict(await request.post())
        return web.json_response({"sid": "CAreal123", "status": "queued"}, status=201)

    fake = web.Application()
    fake.router.add_post("/2010-04-01/Accounts/{sid}/Calls.json", calls)
    server = await aiohttp_server(fake)
    cfg = make_cfg(twilio_api=str(server.make_url("")).rstrip("/"))
    client = await make_client(aiohttp_client, cfg)
    data = await (
        await client.post("/api/notify/call", json={"message": "hey", "interactive": True})
    ).json()
    assert data == {"ok": True, "call_sid": "CAreal123", "status": "queued"}
    assert seen["path"] == "/2010-04-01/Accounts/ACtest/Calls.json"
    assert seen["auth"] == "Basic " + base64.b64encode(f"ACtest:{TOKEN}".encode()).decode()
    assert seen["form"]["To"] == HAOMING and seen["form"]["From"] == "+15105550199"
    assert seen["form"]["Url"].startswith(PUBLIC + "/twilio/voice?mode=interactive")


async def test_interactive_call_requires_public_url_when_live(aiohttp_client):
    client = await make_client(aiohttp_client, make_cfg(public_url=""))
    resp = await client.post("/api/notify/call", json={"message": "x", "interactive": True})
    assert resp.status == 400


# ---------------------------------------------------------------- email


async def test_notify_email_validates_and_sends(aiohttp_client):
    client = await make_client(aiohttp_client)
    sent = []

    async def fake_send(subject, body, html):
        sent.append((subject, body, html))
        return {"status": "sent", "id": "msg123"}

    client.app[CHANNELS_KEY].send_email = fake_send
    resp = await client.post(
        "/api/notify/email", json={"subject": "Hi", "body": "# Yo", "html": True}
    )
    assert await resp.json() == {"ok": True, "message_id": "msg123"}
    assert sent == [("Hi", "# Yo", True)]
    assert (await client.post("/api/notify/email", json={"body": "x"})).status == 400
    bad = await client.post("/api/notify/email", json={"subject": "s", "body": "b", "html": 3})
    assert bad.status == 400


def test_email_script_builds_markdown_mime_without_sending():
    ch = channels.Channels(ChannelsConfig())
    mod = ch._email()
    html = mod.markdown_to_html("# Title\n\n- **a**\n- `b`\n\n```\nx < y\n```")
    assert "<h1>Title</h1>" in html and "<strong>a</strong>" in html
    assert "<code>b</code>" in html and "x &lt; y" in html
    msg = mod.build_message("me@example.com", "[Hermes] t", "body", html)
    assert msg["To"] == msg["From"] == "me@example.com"
    assert msg.get_body(("html",)) is not None


# ---------------------------------------------------------------- speech text


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("**Bold** and `code`", "Bold and code"),
        ("Run:\n```bash\nrm -rf /\n```\nthen done", "Run: (code omitted) then done"),
        ("- one\n- two", "one two"),
        ("", "Done."),
    ],
)
def test_speakable(raw, expected):
    assert speakable(raw) == expected


def test_speakable_truncates_long_replies():
    out = speakable("This is a sentence. " * 200, limit=100)
    assert len(out) < 200 and out.endswith("Hermes session.")
