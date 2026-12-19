#!/usr/bin/env python3
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Manage the Hermes LiteLLM router: provider keys, region mode, generated config.

    uv run channels.py list
    uv run channels.py add deepseek          # hidden prompt, or: ... add deepseek < keyfile
    uv run channels.py test [provider|name]
    uv run channels.py mode home|china|relay
    uv run channels.py primary <provider>

Providers and model ids live in catalog.toml; LiteLLM does all routing. This file only
turns the catalog, the variable names set in .env and var/state.json into var/config.yaml.
"""

from __future__ import annotations

import argparse
import getpass
import json
import os
import platform
import plistlib
import re
import shlex
import signal
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import wave
from io import BytesIO
from pathlib import Path
from typing import Any

import tomllib

HERE = Path(__file__).resolve().parent
CATALOG = HERE / "catalog.toml"
ENV_FILE = HERE / ".env"
ENV_EXAMPLE = HERE / ".env.example"
REFERENCE_CONFIG = HERE / "config.yaml"
VAR = HERE / "var"
ACTIVE_CONFIG = VAR / "config.yaml"
STATE_FILE = VAR / "state.json"
RUN_SH = HERE / "run.sh"

PORT = 4820
SPARE_PORT = 4821
MODES = ("home", "china", "relay")
TIERS = ("SIMPLE", "MEDIUM", "COMPLEX", "REASONING")
CHAT_CLASSES = ("fast", "mid", "strong")
ROLES = ("fast", "vision", "stt", "tts")
ROLE_MODE = {"stt": "audio_transcription", "tts": "audio_speech"}
SYSTEMD_UNIT = "hermes-litellm"
LAUNCH_AGENTS = Path.home() / "Library" / "LaunchAgents"

Config = dict[str, Any]
Provider = dict[str, Any]


class Problem(Exception):
    """A user-facing error: printed without a traceback."""


# ---------------------------------------------------------------- inputs


def load_catalog() -> Config:
    with CATALOG.open("rb") as fh:
        return tomllib.load(fh)


def read_env(path: Path = ENV_FILE) -> dict[str, str]:
    """Parse the NAME=value lines of .env (the file is sourced by run.sh, so values may be quoted)."""
    env: dict[str, str] = {}
    if not path.exists():
        return env
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, _, raw = line.removeprefix("export ").partition("=")
        try:
            parts = shlex.split(raw)
        except ValueError:
            parts = [raw]
        env[name.strip()] = parts[0] if parts else ""
    return env


def write_env(updates: dict[str, str]) -> None:
    """Set variables in .env, keeping every other line, and leave the file 0600."""
    lines = ENV_FILE.read_text().splitlines() if ENV_FILE.exists() else []
    pending = dict(updates)
    out: list[str] = []
    for line in lines:
        name = line.strip().removeprefix("export ").partition("=")[0].strip()
        if name in pending and not line.lstrip().startswith("#"):
            out.append(f"{name}={shlex.quote(pending.pop(name))}")
        else:
            out.append(line)
    out.extend(f"{name}={shlex.quote(value)}" for name, value in pending.items())
    tmp = ENV_FILE.with_name(".env.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write("\n".join(out) + "\n")
    os.chmod(tmp, 0o600)
    os.replace(tmp, ENV_FILE)


def read_state() -> dict[str, Any]:
    state: dict[str, Any] = {"mode": "home", "primary": None}
    if STATE_FILE.exists():
        state.update(json.loads(STATE_FILE.read_text()))
    return state


def write_state(state: dict[str, Any]) -> None:
    VAR.mkdir(exist_ok=True)
    STATE_FILE.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n")


# ---------------------------------------------------------------- catalog helpers


def fields(provider: Provider) -> dict[str, dict[str, Any]]:
    """Every .env variable a provider uses, in the order `add` asks for them."""
    out: dict[str, dict[str, Any]] = {}
    if key := provider.get("key_env"):
        out[key] = {
            "prompt": f"{provider['label']} API key",
            "secret": True,
            "optional": provider.get("key_optional", False),
        }
    if base := provider.get("base_env"):
        out[base] = {
            "prompt": f"{provider['label']} base URL",
            "default": provider.get("api_base", ""),
            "optional": bool(key) and not provider.get("ask_base", False),
            "ask": provider.get("ask_base", False),
        }
    for name, spec in provider.get("vars", {}).items():
        out[name] = {"ask": True, **spec}
    return out


def is_configured(provider: Provider, env: dict[str, str]) -> bool:
    if provider["region"] == "global":
        return True
    return all(
        env.get(name)
        for name, spec in fields(provider).items()
        if not spec.get("optional")
    )


def model_id(provider: Provider, cls: str, env: dict[str, str]) -> str | None:
    """A provider's model id for a class; `${VAR}` is filled from .env or the var's default."""
    raw = provider.get("models", {}).get(cls)
    if raw is None:
        return None

    def fill(match: re.Match[str]) -> str:
        name = match.group(1)
        return env.get(name) or str(
            provider.get("vars", {}).get(name, {}).get("default", "")
        )

    return re.sub(r"\$\{(\w+)\}", fill, raw) or None


def leaf_name(
    key: str, provider: Provider, cls: str, env: dict[str, str]
) -> str | None:
    """Public model name of a provider's model: bare for OpenAI/Anthropic, `provider/id` otherwise."""
    mid = model_id(provider, cls, env)
    if mid is None:
        return None
    return mid if provider["region"] == "global" else f"{key}/{mid}"


def routable(catalog: Config, env: dict[str, str], *, china_only: bool) -> list[str]:
    """Configured providers that can back auto-cn, in catalog order."""
    return [
        key
        for key, p in catalog["providers"].items()
        if p["region"] != "global"
        and is_configured(p, env)
        and all(model_id(p, c, env) for c in CHAT_CLASSES)
        and (p["region"] != "intl" or not china_only)
    ]


def pick_primary(
    catalog: Config, env: dict[str, str], state: dict[str, Any], *, china_only: bool
) -> str | None:
    candidates = routable(catalog, env, china_only=china_only)
    if state.get("primary") in candidates:
        return state["primary"]
    return candidates[0] if candidates else None


# ---------------------------------------------------------------- config generation


def _vision(provider: Provider, mid: str, env: dict[str, str]) -> bool | None:
    """Declared image support of a model id: False for text-only, True for the vision pick, else unknown."""
    if mid in provider.get("text_only", ()):
        return False
    return (
        True
        if provider["region"] != "global" and mid == model_id(provider, "vision", env)
        else None
    )


def relay_base(relay: Config, env: dict[str, str]) -> str:
    """Where relay mode forwards to: RELAY_API_BASE in .env, else ``relay_api_base`` in the owner's
    settings file (<Hermes root>/portal.yaml, read as one plain line). There is no built-in
    address: the router's master key goes to whatever answers there."""
    base = env.get(relay["base_env"], "")
    if not base:
        home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
        if home.parent.name == "profiles":
            home = home.parent.parent
        try:
            text = (home / "portal.yaml").read_text(encoding="utf-8-sig")
        except OSError:
            text = ""
        m = re.search(r"(?m)^relay_api_base:[ \t]*['\"]?([^'\"\s#]+)", text)
        base = m.group(1) if m else ""
    if not base:
        raise Problem(
            f"relay mode needs {relay['base_env']} in .env (or relay_api_base in ~/.hermes/portal.yaml): "
            "the address of the router that holds the OpenAI / Anthropic keys, e.g. http://100.x.y.z:4820"
        )
    return base.rstrip("/")


def _leaf(
    name: str,
    provider: Provider,
    mid: str,
    env: dict[str, str],
    mode: str | None,
    relay: Config | None,
) -> Config:
    if relay is not None:
        params: Config = {
            # The far router speaks the OpenAI API for every name, Claude included.
            "model": f"openai/{name}",
            "api_base": relay_base(relay, env) + "/v1",
            "api_key": f"os.environ/{relay['key_env']}",
        }
    else:
        prefix = (
            provider.get("audio_litellm", provider["litellm"])
            if mode
            else provider["litellm"]
        )
        params = {"model": f"{prefix}/{mid}"}
        if key := provider.get("key_env"):
            # A keyless local server still gets an explicit dummy, so LiteLLM never falls back to OPENAI_API_KEY.
            params["api_key"] = (
                f"os.environ/{key}"
                if env.get(key) or not provider.get("key_optional")
                else "none"
            )
        base = env.get(provider.get("base_env", "")) or provider.get("api_base")
        if base and provider["region"] != "global":
            # LiteLLM's native speech routes add their own path, so they take the base without it.
            params["api_base"] = (
                base.removesuffix(provider.get("audio_strip", "")) if mode else base
            )
    entry: Config = {"model_name": name, "litellm_params": params}
    info: Config = {}
    if mode:
        info["mode"] = mode
    if (vision := _vision(provider, mid, env)) is not None:
        info["supports_vision"] = vision
    if info:
        entry["model_info"] = info
    return entry


def _router(
    name: str,
    tiers: dict[str, Config],
    default: str,
    catalog: Config,
    *,
    modality: bool,
) -> Config:
    shared = catalog["router"]
    cfg: Config = {
        "tiers": tiers,
        "keyword_tier_rules": [
            {"keywords": list(r["keywords"]), "tier": r["tier"]}
            for r in shared["keyword_tier_rules"]
        ],
        "conversation_header": shared["conversation_header"],
        "return_raw_model_name": shared["return_raw_model_name"],
    }
    if modality:
        cfg["modality_routing"] = True
    return {
        "model_name": name,
        "litellm_params": {
            "model": "auto_router/complexity_router",
            "complexity_router_default_model": default,
            "complexity_router_config": cfg,
        },
    }


def _tiers(
    key: str, provider: Provider, env: dict[str, str], *, strongest: bool = False
) -> dict[str, Config]:
    out: dict[str, Config] = {}
    for tier in TIERS:
        source = tier if not strongest or tier == "REASONING" else "COMPLEX"
        spec = dict(provider["tiers"][source])
        entry: Config = {"model_name": leaf_name(key, provider, spec.pop("model"), env)}
        if spec:
            entry["litellm_params"] = spec
        out[tier] = entry
    return out


def build(
    catalog: Config, env: dict[str, str], state: dict[str, Any]
) -> tuple[Config, Config]:
    """Return (LiteLLM config, summary). Pure: same catalog, .env names and state give the same output."""
    mode = state.get("mode", "home")
    providers: dict[str, Provider] = catalog["providers"]
    china = mode == "china"
    relay = catalog["relay"] if mode == "relay" else None
    global_keys = [k for k, p in providers.items() if p["region"] == "global"]
    cn_keys = routable(catalog, env, china_only=china)
    primary = pick_primary(catalog, env, state, china_only=china)
    if china and primary is None:
        raise Problem(
            "china mode needs at least one Chinese or local provider: run `channels.py add <provider>` first"
        )

    included = ([] if china else global_keys) + [
        k
        for k, p in providers.items()
        if p["region"] != "global"
        and is_configured(p, env)
        and (k in cn_keys or not china or p["region"] != "intl")
    ]

    def name(key: str, cls: str) -> str | None:
        return leaf_name(key, providers[key], cls, env) if key in included else None

    models: list[Config] = []
    fallbacks: dict[str, list[str]] = {}
    summary: Config = {
        "mode": mode,
        "primary": primary,
        "routers": {},
        "roles": {},
        "leaves": {},
        "aliases": {},
    }

    def add_fallbacks(key: str, others: list[str]) -> None:
        for cls in providers[key].get("models", {}):
            if cls in ROLE_MODE:
                continue
            src = name(key, cls)
            chain = [
                n
                for o in others
                if (
                    n := name(o, cls)
                    or (name(o, "strong") if cls not in ROLES else None)
                )
                and n != src
            ]
            chain = list(dict.fromkeys(chain))
            if src and chain and src not in fallbacks:
                fallbacks[src] = chain

    def add_router(
        router: str, key: str, others: list[str], *, strongest: bool = False
    ) -> None:
        p = providers[key]
        tiers = _tiers(key, p, env, strongest=strongest)
        default = name(key, "strong" if strongest else p["default"])
        # Image turns skip tiers whose model is declared text-only (LiteLLM's own modality routing).
        text_only = any(
            model_id(p, spec["model"], env) in p.get("text_only", ())
            for spec in p["tiers"].values()
        )
        models.append(_router(router, tiers, str(default), catalog, modality=text_only))
        add_fallbacks(key, others)
        summary["routers"][router] = {t: v["model_name"] for t, v in tiers.items()}

    # Routers first, then leaf deployments, in catalog order.
    if china:
        assert primary is not None
        others = [k for k in cn_keys if k != primary]
        add_router("auto", primary, others)
        add_router("auto-claude", primary, others, strongest=True)
        add_router("auto-cn", primary, others)
    else:
        for spec in catalog["home_routers"]:
            add_router(spec["name"], spec["provider"], spec["fallbacks"])
        if primary is not None:
            add_router("auto-cn", primary, [k for k in cn_keys if k != primary])

    for key in included:
        p = providers[key]
        seen: set[str] = set()
        leaf_relay = relay if p["region"] == "global" else None
        for cls in p.get("models", {}):
            n, mid = name(key, cls), model_id(p, cls, env)
            if n and mid and n not in seen:
                seen.add(n)
                models.append(_leaf(n, p, mid, env, ROLE_MODE.get(cls), leaf_relay))
        for extra in p.get("extra", []):
            n = extra["id"] if p["region"] == "global" else f"{key}/{extra['id']}"
            if n not in seen:
                seen.add(n)
                models.append(
                    _leaf(n, p, extra["id"], env, extra.get("mode"), leaf_relay)
                )
        summary["leaves"][key] = sorted(seen)

    # Roles: the primary (or OpenAI at home) backs each role, else the first provider that can.
    order = ([primary] if china and primary else []) + [
        k for k in included if k != primary or not china
    ]
    if not china:
        order = global_keys[::-1] + [k for k in order if k not in global_keys]
    aliases: dict[str, str] = {}
    for role in ROLES:
        backers = [n for k in order if (n := name(k, role))]
        backers = list(dict.fromkeys(backers))
        if not backers:
            continue
        aliases[role] = backers[0]
        summary["roles"][role] = backers[0]
        if len(backers) > 1 and backers[0] not in fallbacks:
            fallbacks[backers[0]] = backers[1:]

    # China mode: OpenAI/Anthropic model names that callers still hardcode answer from the primary.
    if china and primary:
        for key in global_keys:
            for cls in CHAT_CLASSES:
                legacy, target = model_id(providers[key], cls, env), name(primary, cls)
                if legacy and target and legacy not in aliases:
                    aliases[legacy] = target
                    summary["aliases"][legacy] = target

    router_settings: Config = dict(catalog["router_settings"])
    router_settings["fallbacks"] = [{k: v} for k, v in fallbacks.items()]
    if aliases:
        router_settings["model_group_alias"] = aliases
    config: Config = {
        "model_list": models,
        "router_settings": router_settings,
        "litellm_settings": dict(catalog["litellm_settings"]),
        "general_settings": dict(catalog["general_settings"]),
    }
    return config, summary


_PLAIN = re.compile(r"^[A-Za-z_][A-Za-z0-9_./:@+-]*$")
_RESERVED = {"true", "false", "null", "yes", "no", "on", "off", "y", "n"}


def _scalar(value: Any) -> str:
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return "null"
    if isinstance(value, (int, float)):
        return repr(value)
    text = str(value)
    if _PLAIN.match(text) and text.lower() not in _RESERVED and not text.endswith(":"):
        return text
    return json.dumps(text, ensure_ascii=False)


def to_yaml(value: Any, indent: int = 0) -> str:
    """Emit the YAML subset the config needs: block mappings and sequences of scalars."""
    pad = "  " * indent
    if isinstance(value, dict):
        if not value:
            return f"{pad}{{}}\n"
        out = ""
        for k, v in value.items():
            if isinstance(v, (dict, list)) and v:
                out += f"{pad}{_scalar(k)}:\n{to_yaml(v, indent + 1)}"
            else:
                out += f"{pad}{_scalar(k)}: {to_yaml(v, 0).strip()}\n"
        return out
    if isinstance(value, list):
        if not value:
            return f"{pad}[]\n"
        out = ""
        for item in value:
            if isinstance(item, (dict, list)) and item:
                body = to_yaml(item, indent + 1)
                out += f"{pad}- {body[len(pad) + 2 :]}"
            else:
                out += f"{pad}- {to_yaml(item, 0).strip()}\n"
        return out
    return f"{pad}{_scalar(value)}\n"


def render(
    catalog: Config, env: dict[str, str], state: dict[str, Any]
) -> tuple[str, Config]:
    config, summary = build(catalog, env, state)
    header = (
        "# GENERATED by channels.py from catalog.toml. Do not edit: change the catalog and re-run.\n"
        f"# mode: {summary['mode']}    auto-cn primary: {summary['primary'] or 'none'}\n"
    )
    return header + to_yaml(config), summary


def render_env_example(catalog: Config) -> str:
    lines = [
        "# Copy to .env (chmod 600) or let `uv run channels.py add <provider>` fill it in.",
        "# GENERATED by `channels.py sync` from catalog.toml.",
        "",
        "# Key that clients (Hermes profiles, plugins) present to this router. Any long random string.",
        "LITELLM_MASTER_KEY=",
        "XAI_API_KEY=",
    ]
    for key, p in catalog["providers"].items():
        lines += ["", f"# {p['label']} ({key}): {p.get('key_page', p.get('docs', ''))}"]
        for name, spec in fields(p).items():
            if spec.get("default"):
                lines.append(f"# default: {spec['default']}")
            lines.append(f"{name}=")
    relay = catalog["relay"]
    lines += [
        "",
        "# relay mode: your own router on a machine that can reach OpenAI / Anthropic, over Tailscale.",
        f"# {relay['base_env']}: its address, e.g. http://100.x.y.z:4820 (required for relay mode).",
        f"{relay['base_env']}=",
        f"# {relay['key_env']}: the LITELLM_MASTER_KEY of the server. Leave empty when it equals this",
        "# machine's LITELLM_MASTER_KEY (run.sh then reuses that).",
        f"{relay['key_env']}=",
    ]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- proxy control


def master_key(env: dict[str, str]) -> str:
    key = env.get("LITELLM_MASTER_KEY") or os.environ.get("LITELLM_MASTER_KEY", "")
    if not key:
        raise Problem("LITELLM_MASTER_KEY is not set in .env")
    return key


def http(
    method: str,
    port: int,
    path: str,
    key: str,
    *,
    body: bytes | None = None,
    ctype: str = "application/json",
    timeout: float = 120,
) -> tuple[int, bytes]:
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}", data=body, method=method
    )
    req.add_header("Authorization", f"Bearer {key}")
    if body is not None:
        req.add_header("Content-Type", ctype)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()
    except (urllib.error.URLError, OSError) as err:
        return 0, str(err).encode()


def wait_ready(port: int, seconds: float = 120) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if http("GET", port, "/health/liveliness", "", timeout=3)[0] == 200:
            return True
        time.sleep(1)
    return False


def served_names(port: int, key: str) -> set[str]:
    status, body = http("GET", port, "/v1/models", key, timeout=30)
    if status != 200:
        raise Problem(
            f"/v1/models on port {port} returned {status}: {body[:200].decode(errors='replace')}"
        )
    return {m["id"] for m in json.loads(body)["data"]}


def expected_names(config: Config) -> set[str]:
    names = {m["model_name"] for m in config["model_list"]}
    return names | set(config["router_settings"].get("model_group_alias", {}))


def preflight(text: str, config: Config, env: dict[str, str]) -> None:
    """Load a candidate config on the spare port with the real launcher before it goes live."""
    VAR.mkdir(exist_ok=True)
    candidate = VAR / "config.next.yaml"
    candidate.write_text(text)
    log = (VAR / "preflight.log").open("w")
    child_env = {
        **os.environ,
        "HERMES_LITELLM_CONFIG": str(candidate),
        "HERMES_LITELLM_PORT": str(SPARE_PORT),
    }
    proc = subprocess.Popen(
        [str(RUN_SH)],
        env=child_env,
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    try:
        if not wait_ready(SPARE_PORT):
            raise Problem(
                f"candidate config did not start on port {SPARE_PORT}; see {VAR / 'preflight.log'}"
            )
        missing = expected_names(config) - served_names(SPARE_PORT, master_key(env))
        if missing:
            raise Problem(
                f"candidate config loaded but does not serve: {', '.join(sorted(missing))}"
            )
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(timeout=20)
        except (ProcessLookupError, subprocess.TimeoutExpired):
            pass
        log.close()


def launchd_label() -> str:
    """The launchd job that runs this router. HERMES_LITELLM_LABEL (environment or .env) names it
    outright; otherwise it is the LaunchAgent whose program is this folder's run.sh, whatever it
    is called; with no such file, the name install/install.sh gives it for this user."""
    named = os.environ.get("HERMES_LITELLM_LABEL") or read_env().get(
        "HERMES_LITELLM_LABEL"
    )
    if named:
        return named
    for plist in sorted(LAUNCH_AGENTS.glob("*.plist")):
        try:
            with plist.open("rb") as fh:
                job = plistlib.load(fh)
            program = Path((job.get("ProgramArguments") or [""])[0])
            if job.get("Label") and program.resolve() == RUN_SH:
                return str(job["Label"])
        except (OSError, ValueError, TypeError, plistlib.InvalidFileException):
            continue
    return f"io.github.{getpass.getuser()}.hermes-litellm"


def restart() -> None:
    if platform.system() == "Darwin":
        cmd = ["launchctl", "kickstart", "-k", f"gui/{os.getuid()}/{launchd_label()}"]
    else:
        cmd = ["systemctl", "--user", "restart", SYSTEMD_UNIT]
    done = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if done.returncode != 0:
        raise Problem(
            f"restart failed ({' '.join(cmd)}): {done.stderr.strip() or done.stdout.strip()}"
        )
    time.sleep(2)
    if not wait_ready(PORT):
        raise Problem(
            f"proxy did not come back on port {PORT}; see {VAR / 'litellm.log'}"
        )


def apply(
    state: dict[str, Any], *, check: bool = True, do_restart: bool = True
) -> Config:
    """Render the config for a state, prove it loads, then make it live. Nothing changes on failure."""
    catalog, env = load_catalog(), read_env()
    text, summary = render(catalog, env, state)
    config, _ = build(catalog, env, state)
    if check:
        print(f"checking the new config on port {SPARE_PORT} ...", flush=True)
        preflight(text, config, env)
    VAR.mkdir(exist_ok=True)
    if ACTIVE_CONFIG.exists():
        os.replace(ACTIVE_CONFIG, VAR / "config.prev.yaml")
    ACTIVE_CONFIG.write_text(text)
    write_state(state)
    if do_restart:
        print("restarting the proxy ...", flush=True)
        restart()
        missing = expected_names(config) - served_names(PORT, master_key(env))
        if missing:
            raise Problem(
                f"proxy restarted but does not serve: {', '.join(sorted(missing))}"
            )
    return summary


# ---------------------------------------------------------------- commands


def cmd_list(_: argparse.Namespace) -> None:
    catalog, env, state = load_catalog(), read_env(), read_state()
    _, summary = build(catalog, env, state)
    print(
        f"mode: {summary['mode']}    primary (auto-cn): {summary['primary'] or 'none'}"
    )
    for router, tiers in summary["routers"].items():
        print(
            f"  {router:<12}" + "  ".join(f"{t.lower()}={m}" for t, m in tiers.items())
        )
    for role in ROLES:
        print(f"  {role:<12}{summary['roles'].get(role, '(no backing in this mode)')}")
    for legacy, target in summary["aliases"].items():
        print(f"  {legacy:<20} -> {target}")
    print()
    print(f"{'provider':<16}{'key':<8}{'region':<8}label")
    for key, p in catalog["providers"].items():
        mark = "set" if is_configured(p, env) else "-"
        note = "" if p["region"] != "intl" else "  (not reachable from mainland China)"
        print(f"{key:<16}{mark:<8}{p['region']:<8}{p['label']}{note}")


def _ask(name: str, spec: dict[str, Any], interactive: bool) -> str:
    default = str(spec.get("default", ""))
    prompt = spec["prompt"] + (f" [{default}]" if default else "") + ": "
    if interactive:
        value = getpass.getpass(prompt) if spec.get("secret") else input(prompt)
    else:
        value = sys.stdin.readline()
    return value.strip() or default


def cmd_add(args: argparse.Namespace) -> None:
    catalog = load_catalog()
    provider = catalog["providers"].get(args.provider)
    if provider is None:
        raise Problem(f"unknown provider {args.provider!r}; see `channels.py list`")
    interactive = sys.stdin.isatty()
    updates: dict[str, str] = {}
    for name, spec in fields(provider).items():
        if not (spec.get("secret") or spec.get("ask")):
            continue
        value = _ask(name, spec, interactive)
        if value:
            updates[name] = value
        elif not spec.get("optional"):
            raise Problem(f"{name} is required")
    write_env(updates)
    print(f"saved {', '.join(updates)} to {ENV_FILE} (mode 600)")
    if terms := provider.get("terms"):
        print(f"note: {terms}")
    state = read_state()
    if not args.no_restart:
        apply(state)
        print(f"done. Try: uv run channels.py test {args.provider}")


def _tone_wav() -> bytes:
    buf = BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(
            b"".join(
                struct.pack("<h", 8000 if (i // 40) % 2 else -8000)
                for i in range(16000)
            )
        )
    return buf.getvalue()


def _probe_once(port: int, key: str, name: str, mode: str | None) -> tuple[bool, str]:
    if mode == "audio_speech":
        body = json.dumps(
            {"model": name, "input": "你好，测试。", "voice": "alloy"}
        ).encode()
        status, data = http("POST", port, "/v1/audio/speech", key, body=body)
        return (
            status == 200,
            f"{len(data)} bytes of audio" if status == 200 else _error(data),
        )
    if mode == "audio_transcription":
        boundary = uuid.uuid4().hex
        parts = (
            (
                f'--{boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n{name}\r\n'
                f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="tone.wav"\r\n'
                "Content-Type: audio/wav\r\n\r\n"
            ).encode()
            + _tone_wav()
            + f"\r\n--{boundary}--\r\n".encode()
        )
        status, data = http(
            "POST",
            port,
            "/v1/audio/transcriptions",
            key,
            body=parts,
            ctype=f"multipart/form-data; boundary={boundary}",
        )
        return status == 200, "transcribed" if status == 200 else _error(data)
    body = json.dumps(
        {
            "model": name,
            "messages": [{"role": "user", "content": "Reply with the single word: ok"}],
            "max_tokens": 64,
        }
    ).encode()
    status, data = http("POST", port, "/v1/chat/completions", key, body=body)
    if status != 200:
        return False, _error(data)
    reply = json.loads(data)
    text = (
        (reply["choices"][0]["message"].get("content") or "").strip().replace("\n", " ")
    )
    return True, f"{reply.get('model', '?')}: {text[:40]!r}"


def _probe(port: int, key: str, name: str, mode: str | None) -> tuple[bool, str]:
    """One request; a failed key briefly cools the deployment down, so wait that out once."""
    ok, detail = _probe_once(port, key, name, mode)
    if not ok and "cooldown" in detail:
        time.sleep(6)
        ok, detail = _probe_once(port, key, name, mode)
    return ok, detail


def _error(data: bytes) -> str:
    try:
        message = json.loads(data)["error"]["message"]
    except (ValueError, KeyError, TypeError):
        message = data.decode(errors="replace")
    return " ".join(str(message).split())[:220]


def cmd_test(args: argparse.Namespace) -> None:
    catalog, env, state = load_catalog(), read_env(), read_state()
    config, summary = build(catalog, env, state)
    modes = {
        m["model_name"]: m.get("model_info", {}).get("mode")
        for m in config["model_list"]
    }
    aliases = config["router_settings"].get("model_group_alias", {})
    modes.update({alias: modes.get(target) for alias, target in aliases.items()})
    if args.target is None:
        names = list(modes)
    elif args.target in summary["leaves"]:
        names = summary["leaves"][args.target]
    elif args.target in modes:
        names = [args.target]
    else:
        raise Problem(
            f"{args.target!r} is neither a configured provider nor a served model name"
        )
    key = master_key(env)
    failed = 0
    for name in names:
        start = time.monotonic()
        ok, detail = _probe(args.port, key, name, modes[name])
        failed += not ok
        print(
            f"{'ok   ' if ok else 'ERROR'} {name:<44} {time.monotonic() - start:5.1f}s  {detail}",
            flush=True,
        )
    if failed:
        sys.exit(1)


def cmd_mode(args: argparse.Namespace) -> None:
    state = read_state()
    state["mode"] = args.mode
    env = read_env()
    relay = load_catalog()["relay"]
    if args.mode == "relay" and not (
        env.get(relay["key_env"]) or env.get("LITELLM_MASTER_KEY")
    ):
        raise Problem(
            f"relay mode needs {relay['key_env']} in .env (the server's LITELLM_MASTER_KEY)"
        )
    summary = apply(state, check=not args.no_check)
    print(
        f"mode is now {args.mode}; auto -> "
        + ", ".join(dict.fromkeys(summary["routers"]["auto"].values()))
    )


def cmd_primary(args: argparse.Namespace) -> None:
    catalog, env, state = load_catalog(), read_env(), read_state()
    china = state.get("mode") == "china"
    allowed = routable(catalog, env, china_only=china)
    if args.provider not in allowed:
        raise Problem(
            f"{args.provider!r} cannot be primary here; configured choices: {', '.join(allowed) or 'none'}"
        )
    state["primary"] = args.provider
    apply(state, check=not args.no_check)
    print(f"primary is now {args.provider}")


def cmd_restart(_: argparse.Namespace) -> None:
    restart()
    print(f"proxy is up on port {PORT}")


def cmd_render(args: argparse.Namespace) -> None:
    state = read_state()
    if args.mode:
        state["mode"] = args.mode
    env = read_env()
    if args.reference:
        env, state = {}, {"mode": "home", "primary": None}
    sys.stdout.write(render(load_catalog(), env, state)[0])


def cmd_sync(args: argparse.Namespace) -> None:
    """Regenerate (or with --check, verify) the tracked files derived from the catalog."""
    catalog = load_catalog()
    wanted = {
        REFERENCE_CONFIG: render(catalog, {}, {"mode": "home", "primary": None})[0],
        ENV_EXAMPLE: render_env_example(catalog),
    }
    stale = [
        path
        for path, text in wanted.items()
        if not path.exists() or path.read_text() != text
    ]
    if args.check:
        if stale:
            raise Problem(
                "out of date: "
                + ", ".join(p.name for p in stale)
                + " (run `channels.py sync`)"
            )
        print("config.yaml and .env.example match catalog.toml")
        return
    for path in stale:
        path.write_text(wanted[path])
        print(f"wrote {path.name}")


def main() -> None:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser(
        "list", help="providers, which have a key, current mode, what auto maps to"
    ).set_defaults(func=cmd_list)

    add = sub.add_parser(
        "add", help="store a provider key in .env (hidden prompt, or piped on stdin)"
    )
    add.add_argument("provider")
    add.add_argument("--no-restart", action="store_true", help="only write .env")
    add.set_defaults(func=cmd_add)

    test = sub.add_parser("test", help="one tiny request per served route")
    test.add_argument(
        "target", nargs="?", help="provider key or model name; default: everything"
    )
    test.add_argument("--port", type=int, default=PORT)
    test.set_defaults(func=cmd_test)

    mode = sub.add_parser("mode", help="switch region mode")
    mode.add_argument("mode", choices=MODES)
    mode.add_argument(
        "--no-check", action="store_true", help="skip the spare-port load check"
    )
    mode.set_defaults(func=cmd_mode)

    primary = sub.add_parser(
        "primary", help="which provider backs auto-cn (and auto in china mode)"
    )
    primary.add_argument("provider")
    primary.add_argument(
        "--no-check", action="store_true", help="skip the spare-port load check"
    )
    primary.set_defaults(func=cmd_primary)

    sub.add_parser(
        "restart", help="restart the proxy (launchd on macOS, systemd on Linux)"
    ).set_defaults(func=cmd_restart)

    rend = sub.add_parser(
        "render",
        help="print the config for the current (or a given) mode without applying it",
    )
    rend.add_argument("--mode", choices=MODES)
    rend.add_argument(
        "--reference",
        action="store_true",
        help="the tracked config.yaml: home mode, no optional providers",
    )
    rend.set_defaults(func=cmd_render)

    sync = sub.add_parser(
        "sync", help="regenerate config.yaml and .env.example from the catalog"
    )
    sync.add_argument("--check", action="store_true")
    sync.set_defaults(func=cmd_sync)

    args = parser.parse_args()
    try:
        args.func(args)
    except Problem as problem:
        sys.exit(f"error: {problem}")


if __name__ == "__main__":
    main()
