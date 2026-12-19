import base64
import hashlib
import hmac
import json
import secrets
import time
from collections import deque
from dataclasses import dataclass, field

SCRYPT_N = 2**15
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_MAXMEM = 64 * 1024 * 1024


def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _b64d(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def hash_password(password: str, *, n: int = SCRYPT_N, r: int = SCRYPT_R, p: int = SCRYPT_P) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=n, r=r, p=p, maxmem=SCRYPT_MAXMEM)
    return f"scrypt${n}${r}${p}${_b64e(salt)}${_b64e(digest)}"


def verify_password(password: str, stored: str) -> bool:
    try:
        scheme, n, r, p, salt, digest = stored.split("$")
        if scheme != "scrypt":
            return False
        expected = _b64d(digest)
        actual = hashlib.scrypt(
            password.encode(),
            salt=_b64d(salt),
            n=int(n),
            r=int(r),
            p=int(p),
            maxmem=SCRYPT_MAXMEM,
            dklen=len(expected),
        )
    except ValueError:
        return False
    return hmac.compare_digest(actual, expected)


def generate_password() -> str:
    return secrets.token_urlsafe(24)


def generate_token_secret() -> str:
    return secrets.token_urlsafe(48)


class TokenSigner:
    """``<b64 json claims>.<b64 hmac-sha256>`` tokens. ``scope`` narrows a token to one resource."""

    def __init__(self, secret: str):
        if len(secret) < 32:
            raise ValueError("token secret too short")
        self._key = secret.encode()

    def _sig(self, body: str) -> str:
        return _b64e(hmac.new(self._key, body.encode(), hashlib.sha256).digest())

    def issue(
        self, ttl_seconds: int, *, scope: str = "api", now: float | None = None
    ) -> tuple[str, int]:
        now = time.time() if now is None else now
        exp = int(now + ttl_seconds)
        claims = {"v": 1, "iat": int(now), "exp": exp, "scope": scope, "jti": secrets.token_hex(8)}
        body = _b64e(json.dumps(claims, separators=(",", ":")).encode())
        return f"{body}.{self._sig(body)}", exp

    def verify(self, token: str, *, scope: str = "api", now: float | None = None) -> dict | None:
        body, sep, sig = token.partition(".")
        if not sep or not hmac.compare_digest(self._sig(body), sig):
            return None
        try:
            claims = json.loads(_b64d(body))
        except ValueError:
            return None
        now = time.time() if now is None else now
        if not isinstance(claims, dict) or claims.get("exp", 0) <= now:
            return None
        if claims.get("scope") != scope:
            return None
        return claims


@dataclass
class LoginLimiter:
    """Per-IP sliding window over login attempts; exceeding it locks the IP out. A global
    failure budget caps distributed guessing from many IPs."""

    per_minute: int = 5
    lockout_seconds: int = 900
    global_failures_per_10min: int = 30
    _attempts: dict[str, deque[float]] = field(default_factory=dict)
    _locked_until: dict[str, float] = field(default_factory=dict)
    _global_failures: deque[float] = field(default_factory=deque)

    def check(self, ip: str, now: float | None = None) -> float:
        """Record an attempt; return 0 if allowed, else seconds until retry."""
        now = time.monotonic() if now is None else now
        until = self._locked_until.get(ip, 0)
        if until > now:
            return until - now
        while self._global_failures and self._global_failures[0] <= now - 600:
            self._global_failures.popleft()
        if len(self._global_failures) >= self.global_failures_per_10min:
            return self._global_failures[0] + 600 - now
        window = self._attempts.setdefault(ip, deque())
        while window and window[0] <= now - 60:
            window.popleft()
        if len(window) >= self.per_minute:
            self._locked_until[ip] = now + self.lockout_seconds
            window.clear()
            return float(self.lockout_seconds)
        window.append(now)
        return 0.0

    def failure(self, now: float | None = None) -> None:
        self._global_failures.append(time.monotonic() if now is None else now)

    def success(self, ip: str) -> None:
        self._attempts.pop(ip, None)
        self._locked_until.pop(ip, None)
