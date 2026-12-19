import time

from portal.auth import LoginLimiter, TokenSigner, hash_password, verify_password

from .conftest import PASSWORD


def test_password_hash_roundtrip():
    stored = hash_password("s3cret-password", n=2**10)
    assert stored.startswith("scrypt$1024$8$1$")
    assert verify_password("s3cret-password", stored)
    assert not verify_password("s3cret-passwore", stored)
    assert not verify_password("x", "garbage")


def test_token_sign_verify_expiry_and_tamper():
    signer = TokenSigner("k" * 40)
    token, exp = signer.issue(60)
    assert signer.verify(token)["exp"] == exp
    assert signer.verify(token, now=time.time() + 61) is None
    body, sig = token.split(".")
    assert signer.verify(body + "." + sig[:-2] + "AA") is None
    assert TokenSigner("j" * 40).verify(token) is None
    scoped, _ = signer.issue(60, scope="audio:abc")
    assert signer.verify(scoped) is None
    assert signer.verify(scoped, scope="audio:abc")


def test_limiter_locks_out_after_burst():
    limiter = LoginLimiter(per_minute=5, lockout_seconds=900)
    assert all(limiter.check("1.2.3.4", now=100 + i) == 0 for i in range(5))
    assert limiter.check("1.2.3.4", now=106) == 900
    assert limiter.check("1.2.3.4", now=500) > 0
    assert limiter.check("5.6.7.8", now=500) == 0
    assert limiter.check("1.2.3.4", now=1007) == 0


def test_limiter_global_failure_budget():
    limiter = LoginLimiter(per_minute=100, global_failures_per_10min=3)
    for i in range(3):
        limiter.failure(now=10 + i)
    assert limiter.check("9.9.9.9", now=20) > 0
    assert limiter.check("9.9.9.9", now=700) == 0


async def test_login_ok_and_token_works(client):
    resp = await client.post("/auth/login", json={"password": PASSWORD})
    assert resp.status == 200
    body = await resp.json()
    assert body["expires_at"].endswith("Z")
    resp = await client.get("/api/models", headers={"Authorization": f"Bearer {body['token']}"})
    assert resp.status == 200


async def test_login_bad_password(client):
    resp = await client.post("/auth/login", json={"password": "nope"})
    assert resp.status == 401


async def test_api_requires_token(client):
    for path in ("/api/models", "/api/sessions", "/api/voice/audio/abcdefghijklmnopqrstuv"):
        resp = await client.get(path)
        assert resp.status == 401, path
    resp = await client.get("/api/sessions", headers={"Authorization": "Bearer junk.junk"})
    assert resp.status == 401


async def test_health_is_public(client):
    resp = await client.get("/health")
    assert resp.status == 200
    assert await resp.json() == {"ok": True, "hermes": True, "version": "0.1.0"}


async def test_login_rate_limit_per_ip(client):
    headers = {"X-Test-IP": "203.0.113.7"}
    statuses = [
        (await client.post("/auth/login", json={"password": "bad"}, headers=headers)).status
        for _ in range(6)
    ]
    assert statuses == [401] * 5 + [429]
    resp = await client.post("/auth/login", json={"password": PASSWORD}, headers=headers)
    assert resp.status == 429
    assert int(resp.headers["Retry-After"]) > 800
    other = await client.post(
        "/auth/login", json={"password": PASSWORD}, headers={"X-Test-IP": "198.51.100.1"}
    )
    assert other.status == 200
