import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path


def portal_home() -> Path:
    return Path(os.environ.get("PORTAL_HOME", Path.home() / "hermes-portal")).expanduser()


def hermes_home() -> Path:
    return Path(os.environ.get("HERMES_HOME", Path.home() / ".hermes")).expanduser()


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip().removeprefix("export ").strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        values[key] = value
    return values


def update_env_file(path: Path, updates: dict[str, str]) -> None:
    """Set keys in a dotenv file in place, keeping other lines; the file stays mode 600."""
    lines = path.read_text().splitlines() if path.exists() else []
    pending = dict(updates)
    out: list[str] = []
    for line in lines:
        key = line.partition("=")[0].strip()
        if "=" in line and not line.lstrip().startswith("#") and key in pending:
            out.append(f"{key}={pending.pop(key)}")
        else:
            out.append(line)
    out.extend(f"{k}={v}" for k, v in pending.items())
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write("\n".join(out) + "\n")
    os.replace(tmp, path)
    path.chmod(0o600)


@dataclass(frozen=True)
class ModelSpec:
    id: str
    label: str
    provider: str
    model: str
    probe_url: str | None = None
    hermes_custom_provider: bool = False


@dataclass(frozen=True)
class Settings:
    home: Path
    host: str = "127.0.0.1"
    port: int = 4810
    hermes_url: str = "http://127.0.0.1:8642"
    hermes_key: str = ""
    default_model: str = "claude"
    models: dict[str, ModelSpec] = field(default_factory=dict)
    cors_origins: tuple[str, ...] = (
        "https://haoming-chen2006.github.io",
        "chrome-extension://*",
        "http://localhost:*",
    )
    client_ip_header: str = "CF-Connecting-IP"
    token_ttl_days: int = 30
    password_hash: str = ""
    token_secret: str = ""
    login_per_minute: int = 5
    lockout_seconds: int = 900
    global_failures_per_10min: int = 30
    openai_api_key: str = ""
    openai_base_url: str = "https://api.openai.com/v1"
    stt_model: str = "whisper-1"
    tts_model: str = "gpt-4o-mini-tts"
    tts_voice: str = "alloy"
    audio_ttl_seconds: int = 86400
    google_token_path: Path = field(default_factory=lambda: hermes_home() / "google_token.json")
    google_client_secret_path: Path = field(
        default_factory=lambda: hermes_home() / "google_client_secret.json"
    )
    archive_folder: str = "Hermes Archive"

    @property
    def env_path(self) -> Path:
        return self.home / ".env"

    @property
    def audio_dir(self) -> Path:
        return self.home / "var" / "audio"

    @property
    def archive_dir(self) -> Path:
        return self.home / "var" / "archive"


def load_settings(home: Path | None = None) -> Settings:
    home = home or portal_home()
    cfg_path = home / "config.toml"
    cfg = tomllib.loads(cfg_path.read_text()) if cfg_path.exists() else {}
    server = cfg.get("server", {})
    voice = cfg.get("voice", {})
    archive = cfg.get("archive", {})
    auth = cfg.get("auth", {})
    portal_env = read_env_file(home / ".env")
    hermes_env = read_env_file(hermes_home() / ".env")

    def secret(name: str) -> str:
        return os.environ.get(name) or portal_env.get(name) or hermes_env.get(name) or ""

    models = {
        mid: ModelSpec(
            id=mid,
            label=m.get("label", mid),
            provider=m["provider"],
            model=m["model"],
            probe_url=m.get("probe_url"),
            hermes_custom_provider=bool(m.get("hermes_custom_provider", False)),
        )
        for mid, m in cfg.get("models", {}).items()
    }
    kwargs: dict = {
        "home": home,
        "models": models,
        "hermes_key": secret("API_SERVER_KEY"),
        "password_hash": secret("PORTAL_PASSWORD_HASH"),
        "token_secret": secret("PORTAL_TOKEN_SECRET"),
        "openai_api_key": secret("OPENAI_API_KEY"),
    }
    for key in ("host", "port", "hermes_url", "default_model", "client_ip_header"):
        if key in server:
            kwargs[key] = server[key]
    if "cors_origins" in server:
        kwargs["cors_origins"] = tuple(server["cors_origins"])
    for key in (
        "token_ttl_days",
        "login_per_minute",
        "lockout_seconds",
        "global_failures_per_10min",
    ):
        if key in auth:
            kwargs[key] = auth[key]
    for key in ("openai_base_url", "stt_model", "tts_model", "tts_voice", "audio_ttl_seconds"):
        if key in voice:
            kwargs[key] = voice[key]
    if "folder" in archive:
        kwargs["archive_folder"] = archive["folder"]
    return Settings(**kwargs)
