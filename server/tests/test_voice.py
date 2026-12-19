import os
import time

import aiohttp

from portal.voice import AudioStore, speakable


def voice_form(**fields: str) -> aiohttp.FormData:
    form = aiohttp.FormData()
    form.add_field("audio", b"RIFFfakewav", filename="clip.wav", content_type="audio/wav")
    for k, v in fields.items():
        form.add_field(k, v)
    return form


async def test_voice_roundtrip_new_session(client, auth, fake_hermes, fake_openai):
    fake_hermes.sync_reply = "It is **noon**. See [docs](https://x)."
    resp = await client.post("/api/voice", data=voice_form(model="openai"), headers=auth)
    assert resp.status == 200, await resp.text()
    body = await resp.json()
    assert body["transcript"] == "what time is it"
    assert body["reply"] == fake_hermes.sync_reply
    assert body["session_id"].startswith("api_")
    assert fake_openai.transcribed == [b"RIFFfakewav"]
    assert fake_openai.spoken[0]["input"] == "It is noon. See docs."
    assert fake_openai.spoken[0]["response_format"] == "mp3"
    assert fake_hermes.chat_requests[-1]["provider"] == "openai-api"

    audio = await client.get(body["audio_url"])
    assert audio.status == 200
    assert audio.headers["Content-Type"] == "audio/mpeg"
    assert await audio.read() == b"ID3fake-mp3"

    audio_path = body["audio_url"].split("?")[0]
    assert (await client.get(audio_path)).status == 401
    assert (await client.get(audio_path, headers=auth)).status == 200
    assert (await client.get(audio_path + "?t=forged.sig")).status == 401


async def test_voice_existing_session_no_tts(client, auth, fake_hermes, fake_openai):
    resp = await client.post(
        "/api/voice", data=voice_form(session_id="discord_1", tts="0"), headers=auth
    )
    body = await resp.json()
    assert body["session_id"] == "discord_1"
    assert "audio_url" not in body
    assert fake_openai.spoken == []


async def test_voice_requires_audio(client, auth):
    form = aiohttp.FormData()
    form.add_field("tts", "1")
    resp = await client.post("/api/voice", data=form, headers=auth)
    assert resp.status == 400


def test_audio_store_expiry(tmp_path):
    store = AudioStore(tmp_path, ttl_seconds=60)
    audio_id = store.save(b"x")
    assert store.path(audio_id)
    assert store.path("../etc/passwd") is None
    old = time.time() - 120
    os.utime(tmp_path / f"{audio_id}.mp3", (old, old))
    assert store.path(audio_id) is None
    assert store.cleanup() == 1


def test_speakable_strips_code():
    assert "code omitted" in speakable("Run:\n```bash\nrm -rf /\n```\nDone")
