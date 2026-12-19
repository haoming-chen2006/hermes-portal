"""Workshop core: agent-built Webapp features, kept apart from the core plugins.

Layout (``~/.hermes/workshop``, a private local git repo, never pushed):

    features/<slug>/            the editable source an agent writes (git-tracked)
        feature.json            title, where the button is, author, request, network hosts
        plugin.js               a Hermes disk plugin, id ``ws-<slug>``
        backend.py              optional: ACTIONS = {"name": fn(args) -> JSON}
    live/<slug>/                the validated snapshot the Webapp actually loads (gitignored)
    .validation/<slug>/         last check report + smoke screenshot (gitignored)

Enabling a feature copies the checked source to ``live/<slug>`` and links
``~/.hermes/desktop-plugins/ws-<slug> -> live/<slug>``; the Webapp's disk-plugin loader polls
that folder and mounts the feature within ~5 s. Disabling removes the link. Every publish is a
git commit, so any version can be restored. Backend actions run out of process through
``runner.py`` with a timeout and a scrubbed environment, never inside the gateway.
"""

from __future__ import annotations

import contextlib
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

PLUGIN_DIR = Path(__file__).resolve().parent
HERMES_ROOT = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
if HERMES_ROOT.parent.name == "profiles":
    HERMES_ROOT = HERMES_ROOT.parent.parent
ROOT = Path(os.environ.get("WORKSHOP_HOME") or HERMES_ROOT / "workshop")
FEATURES = ROOT / "features"
LIVE = ROOT / "live"
VALIDATION = ROOT / ".validation"
DESKTOP_PLUGINS = Path(
    os.environ.get("WORKSHOP_DESKTOP_PLUGINS") or HERMES_ROOT / "desktop-plugins"
)
TEMPLATE = PLUGIN_DIR / "template"


def portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    try:
        try:
            import hermes_yaml as yaml
        except ImportError:
            import yaml
        data = yaml.safe_load(
            (HERMES_ROOT / "portal.yaml").read_text(encoding="utf-8-sig")
        )
    except Exception:  # noqa: BLE001 - a missing or broken settings file means "no settings"
        return {}
    return data if isinstance(data, dict) else {}


def owner_name() -> str:
    """The name agents use for the person they work for; '' when ``owner_name`` is unset."""
    return str(portal_settings().get("owner_name") or "").strip()


def owner_their() -> str:
    """The possessive pronoun from ``owner_pronouns`` ("he/him/his"); "their" by default."""
    parts = str(portal_settings().get("owner_pronouns") or "").split("/")
    return parts[2].strip().lower() if len(parts) == 3 and parts[2].strip() else "their"


OWNER = owner_name() or "the user"
VALIDATOR = PLUGIN_DIR / "validator"
RUNNER = PLUGIN_DIR / "runner.py"

LINK_PREFIX = "ws-"
SLUG_RE = re.compile(r"^[a-z][a-z0-9-]{1,38}[a-z0-9]$")
ACTION_RE = re.compile(r"^[a-z_][a-z0-9_]{0,48}$")
ACTION_TIMEOUT = 30
SMOKE_TIMEOUT = 90
MAX_SOURCE_BYTES = 512 * 1024
GIT_ENV = {
    "GIT_AUTHOR_NAME": "Hermes Workshop",
    "GIT_AUTHOR_EMAIL": "workshop@localhost",
    "GIT_COMMITTER_NAME": "Hermes Workshop",
    "GIT_COMMITTER_EMAIL": "workshop@localhost",
}


class WorkshopError(Exception):
    """A refusal with a message meant for the agent or for the owner."""


# ---------------------------------------------------------------- repo + lock


def ensure_repo() -> None:
    FEATURES.mkdir(parents=True, exist_ok=True)
    LIVE.mkdir(parents=True, exist_ok=True)
    VALIDATION.mkdir(parents=True, exist_ok=True)
    gi = ROOT / ".gitignore"
    if not gi.exists():
        gi.write_text(
            "live/\n.validation/\n.lock\n__pycache__/\n*.pyc\n", encoding="utf-8"
        )
    readme = ROOT / "README.md"
    if not readme.exists():
        readme.write_text(
            "# Hermes Workshop\n\nAgent-built Webapp features. Source in `features/<slug>/`, the "
            "validated copy the Webapp loads in `live/<slug>/` (linked from "
            "`~/.hermes/desktop-plugins/ws-<slug>`). Managed with the `workshop` CLI and the "
            "Workshop page. Local repo only: never push.\n",
            encoding="utf-8",
        )
    if not (ROOT / ".git").exists():
        _git("init", "-q", "-b", "main")
        _git("add", "-A")
        _git("commit", "-q", "-m", "workshop: init")


def _git(*args: str, check: bool = True) -> str:
    proc = subprocess.run(
        check=False,
        args=["git", "-C", str(ROOT), *args],
        capture_output=True,
        text=True,
        env={**os.environ, **GIT_ENV},
        timeout=30,
    )
    if check and proc.returncode:
        raise WorkshopError(
            f"git {' '.join(args[:2])} failed: {proc.stderr.strip()[-300:]}"
        )
    return proc.stdout


@contextlib.contextmanager
def locked() -> Iterator[None]:
    ROOT.mkdir(parents=True, exist_ok=True)
    with open(ROOT / ".lock", "w") as fh:
        fcntl.flock(fh, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


# ---------------------------------------------------------------- features


def check_slug(slug: str) -> str:
    slug = (slug or "").strip().lower()
    if not SLUG_RE.match(slug):
        raise WorkshopError(
            "Feature name must be 3-40 chars of lowercase letters, digits and '-', "
            "starting with a letter (e.g. next-jobs)."
        )
    return slug


def feature_dir(slug: str) -> Path:
    return FEATURES / check_slug(slug)


def _meta_path(slug: str) -> Path:
    return feature_dir(slug) / "feature.json"


def read_meta(slug: str) -> dict[str, Any]:
    path = _meta_path(slug)
    if not path.is_file():
        raise WorkshopError(f"No feature named {slug!r}. Run `workshop list`.")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise WorkshopError(f"{slug}/feature.json is not valid JSON: {exc}") from None
    return data if isinstance(data, dict) else {}


def write_meta(slug: str, meta: dict[str, Any]) -> None:
    _meta_path(slug).write_text(
        json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def link_path(slug: str) -> Path:
    return DESKTOP_PLUGINS / f"{LINK_PREFIX}{slug}"


def is_enabled(slug: str) -> bool:
    link = link_path(slug)
    return (
        link.is_symlink()
        and link.resolve() == (LIVE / slug).resolve()
        and (LIVE / slug / "plugin.js").is_file()
    )


def current_author() -> str:
    """The profile running this command: HERMES_HOME=~/.hermes/profiles/<name> -> <name>."""
    home = os.environ.get("HERMES_HOME", "")
    if "/profiles/" in home:
        return Path(home).name
    return os.environ.get("WORKSHOP_AUTHOR") or "default"


def scaffold(
    slug: str,
    title: str,
    where: str,
    description: str = "",
    request: str = "",
    backend: bool = False,
    author: str | None = None,
    job: str | None = None,
) -> dict[str, Any]:
    ensure_repo()
    slug = check_slug(slug)
    target = FEATURES / slug
    if target.exists():
        raise WorkshopError(f"Feature {slug!r} already exists; edit {target} instead.")
    if not title.strip() or not where.strip():
        raise WorkshopError(
            f"Give --title (button/page label) and --where (where {OWNER} finds it)."
        )
    target.mkdir(parents=True)
    src = (TEMPLATE / ("plugin.backend.js" if backend else "plugin.js")).read_text(
        encoding="utf-8"
    )
    src = src.replace("__SLUG__", slug).replace(
        "__TITLE__", title.strip().replace("'", "\\'")
    )
    src = src.replace("__OWNER__", owner_name().replace("'", "\\'"))
    (target / "plugin.js").write_text(src, encoding="utf-8")
    if backend:
        py = (TEMPLATE / "backend.py").read_text(encoding="utf-8")
        (target / "backend.py").write_text(
            py.replace("__OWNER__", OWNER), encoding="utf-8"
        )
    now = int(time.time())
    write_meta(
        slug,
        {
            "slug": slug,
            "title": title.strip(),
            "where": where.strip(),
            "description": description.strip(),
            "request": request.strip(),
            "author": author or current_author(),
            "job": job or os.environ.get("WORKSHOP_JOB") or None,
            "network": [],
            "created_at": now,
            "updated_at": now,
        },
    )
    return {
        "slug": slug,
        "dir": str(target),
        "files": sorted(p.name for p in target.iterdir()),
    }


def versions(slug: str) -> list[dict[str, Any]]:
    out = _git("log", "--format=%H\x1f%ct\x1f%s", "--", f"features/{slug}", check=False)
    rows = []
    for line in out.splitlines():
        sha, ts, subject = (line.split("\x1f") + ["", "", ""])[:3]
        if sha:
            rows.append(
                {"sha": sha, "short": sha[:7], "at": int(ts or 0), "subject": subject}
            )
    return rows


def _dirty(slug: str) -> bool:
    return bool(
        _git("status", "--porcelain", "--", f"features/{slug}", check=False).strip()
    )


def live_rev(slug: str) -> str | None:
    marker = LIVE / slug / ".rev"
    return marker.read_text(encoding="utf-8").strip() if marker.is_file() else None


def last_report(slug: str) -> dict[str, Any] | None:
    path = VALIDATION / slug / "report.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def summary(slug: str) -> dict[str, Any]:
    meta = read_meta(slug)
    vers = versions(slug)
    report = last_report(slug)
    contribs = ((report or {}).get("smoke") or {}).get("contributions") or []
    routes = [
        c["data"]["path"]
        for c in contribs
        if c.get("area") == "routes" and (c.get("data") or {}).get("path")
    ]
    return {
        "slug": slug,
        "plugin_id": f"{LINK_PREFIX}{slug}",
        "routes": routes,
        "placements": sorted({c.get("area") for c in contribs if c.get("area")}),
        "title": meta.get("title") or slug,
        "where": meta.get("where") or "",
        "description": meta.get("description") or "",
        "request": meta.get("request") or "",
        "author": meta.get("author") or "unknown",
        "updated_by": meta.get("updated_by") or meta.get("author") or "unknown",
        "job": meta.get("job"),
        "network": meta.get("network") or [],
        "created_at": meta.get("created_at"),
        "updated_at": meta.get("updated_at"),
        "enabled": is_enabled(slug),
        "has_backend": (feature_dir(slug) / "backend.py").is_file(),
        "live_rev": live_rev(slug),
        "versions": vers[:20],
        "version_count": len(vers),
        "dirty": _dirty(slug),
        "check": {
            "ok": report.get("ok"),
            "at": report.get("at"),
            "errors": report.get("errors", [])[:5],
        }
        if report
        else None,
    }


def list_features() -> list[dict[str, Any]]:
    ensure_repo()
    rows = []
    for d in sorted(FEATURES.iterdir()):
        if d.is_dir() and (d / "feature.json").is_file() and SLUG_RE.match(d.name):
            try:
                rows.append(summary(d.name))
            except WorkshopError as exc:
                rows.append(
                    {
                        "slug": d.name,
                        "title": d.name,
                        "error": str(exc),
                        "enabled": is_enabled(d.name),
                    }
                )
    rows.sort(key=lambda r: -(r.get("updated_at") or 0))
    return rows


# ---------------------------------------------------------------- static checks

_JS_IMPORT_RE = re.compile(r"(?:from\s*|import\s*\(\s*|import\s+)(['\"])([^'\"]+)\1")
_ALLOWED_IMPORTS = {"@hermes/plugin-sdk", "react", "react/jsx-runtime"}
_SECRET_RES = [
    re.compile(r"sk-[A-Za-z0-9_-]{20,}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"gh[pousr]_[A-Za-z0-9]{30,}"),
    re.compile(r"xox[abpr]-[A-Za-z0-9-]{10,}"),
    re.compile(r"AIza[0-9A-Za-z_-]{30,}"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
]
_JS_FORBIDDEN = [
    (
        re.compile(r"window\s*\.\s*hermesDesktop"),
        "uses the raw native bridge (window.hermesDesktop)",
    ),
    (re.compile(r"\beval\s*\("), "uses eval()"),
    (re.compile(r"new\s+Function\s*\("), "uses new Function()"),
    (
        re.compile(r"\bfetch\s*\("),
        "calls fetch() directly; use the feature's backend via call()",
    ),
    (
        re.compile(r"XMLHttpRequest|new\s+WebSocket\s*\(|sendBeacon"),
        "opens a network connection from the UI",
    ),
    (re.compile(r"document\s*\.\s*cookie"), "touches document.cookie"),
]
_PY_FORBIDDEN = [
    (
        re.compile(
            r"^\s*(?:import|from)\s+(smtplib|imaplib|poplib|ftplib|telnetlib)\b",
            re.MULTILINE,
        ),
        "imports a mail/FTP client",
    ),
    (
        re.compile(
            r"shutil\s*\.\s*rmtree|os\s*\.\s*(?:remove|unlink|rmdir|removedirs)\s*\(|\.unlink\s*\(|\.rmdir\s*\("
        ),
        "deletes files",
    ),
    (re.compile(r"""['"]\s*rm\s+-|\brm\s+-rf\b"""), "shells out to rm"),
    (re.compile(r"cron\W+(?:remove|delete|pause|resume|edit)\b"), "changes cron jobs"),
    (
        re.compile(
            r"\.env\b|auth\.json|\.secrets|google_token|credentials\.json|webapp-password",
            re.IGNORECASE,
        ),
        "reads a secrets file",
    ),
    (
        re.compile(r"\b(?:send_message|send_email|gmail\.send|messages\(\)\.send)\b"),
        "sends messages or email",
    ),
    (
        re.compile(r"\bos\s*\.\s*environ\b"),
        "reads environment variables (secrets live there)",
    ),
]
_PY_NET_RE = re.compile(
    r"^\s*(?:import|from)\s+(requests|httpx|urllib|aiohttp|socket|http\.client)\b",
    re.MULTILINE,
)
_URL_RE = re.compile(r"https?://([A-Za-z0-9.-]+)")
_LOOPBACK = {"localhost", "127.0.0.1", "0.0.0.0"}
_HEX_COLOR_RE = re.compile(r"""['"`]#[0-9a-fA-F]{3,8}['"`]|\brgb\(""")


def _strip_js_comments(src: str) -> str:
    src = re.sub(r"/\*[\s\S]*?\*/", "", src)
    return re.sub(r"(^|[^:\\])//[^\n]*", r"\1", src)


def static_check(slug: str, *, root: Path | None = None) -> tuple[list[str], list[str]]:
    d = root or feature_dir(slug)
    errors: list[str] = []
    warnings: list[str] = []
    plugin = d / "plugin.js"
    if not plugin.is_file():
        return [f"{d}/plugin.js is missing"], warnings
    for f in d.rglob("*"):
        if f.is_symlink():
            errors.append(f"{f.name}: symlinks are not allowed inside a feature")
        elif f.is_file() and f.stat().st_size > MAX_SOURCE_BYTES:
            errors.append(f"{f.name}: larger than 512 KB")
    extra = sorted(
        p.name
        for p in d.iterdir()
        if p.name
        not in {"plugin.js", "backend.py", "feature.json", "README.md", "__pycache__"}
    )
    if extra:
        warnings.append(f"unexpected files (not loaded): {', '.join(extra)}")

    js = plugin.read_text(encoding="utf-8", errors="replace")
    code = _strip_js_comments(js)
    for m in _JS_IMPORT_RE.finditer(code):
        if m.group(2) not in _ALLOWED_IMPORTS:
            errors.append(
                f"plugin.js imports {m.group(2)!r}; only @hermes/plugin-sdk, react, react/jsx-runtime load"
            )
    if not re.search(rf"""id\s*:\s*['"]{LINK_PREFIX}{re.escape(slug)}['"]""", js):
        errors.append(
            f"plugin.js must export default {{ id: '{LINK_PREFIX}{slug}', ... }}"
        )
    for rx, why in _JS_FORBIDDEN:
        if rx.search(code):
            errors.append(f"plugin.js {why}")
    if re.search(r"\blocalStorage\b", code):
        warnings.append("plugin.js uses localStorage; prefer ctx.storage")
    if _HEX_COLOR_RE.search(code):
        warnings.append("plugin.js hardcodes a color; use var(--ui-*) theme variables")
    node = find_node()
    if node:
        with tempfile.TemporaryDirectory() as tmp:
            probe = Path(tmp) / "plugin.mjs"
            probe.write_text(js, encoding="utf-8")
            proc = subprocess.run(
                check=False,
                args=[node, "--check", str(probe)],
                capture_output=True,
                text=True,
                timeout=30,
            )
            if proc.returncode:
                msg = (
                    proc.stderr.strip()
                    .replace(str(probe.resolve()), "plugin.js")
                    .replace(str(probe), "plugin.js")
                )
                errors.append(
                    "plugin.js does not parse (JSX is not allowed; use h()/jsx()):\n"
                    + msg[-800:]
                )
    else:
        warnings.append("node not found: JS syntax check skipped")

    try:
        meta = json.loads((d / "feature.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        errors.append(f"feature.json unreadable: {exc}")
        meta = {}
    allowed_hosts = {str(h).lower() for h in (meta.get("network") or [])}
    for key in ("title", "where"):
        if not str(meta.get(key) or "").strip():
            errors.append(f"feature.json needs a non-empty {key!r}")

    texts = {"plugin.js": js}
    backend = d / "backend.py"
    if backend.is_file():
        py = backend.read_text(encoding="utf-8", errors="replace")
        texts["backend.py"] = py
        proc = subprocess.run(
            check=False,
            args=[
                sys.executable,
                "-I",
                "-c",
                "import ast,sys; ast.parse(open(sys.argv[1]).read(), 'backend.py')",
                str(backend),
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode:
            errors.append("backend.py does not parse:\n" + proc.stderr.strip()[-800:])
        if not re.search(r"^ACTIONS\s*[:=]", py, re.MULTILINE):
            errors.append("backend.py must define ACTIONS = {'action_name': function}")
        for rx, why in _PY_FORBIDDEN:
            if rx.search(py):
                errors.append(f"backend.py {why}")
        if _PY_NET_RE.search(py):
            hosts = {h.lower() for h in _URL_RE.findall(py)} - _LOOPBACK
            if not allowed_hosts:
                errors.append(
                    "backend.py imports a network library but feature.json lists no 'network' hosts. "
                    f"Outside calls need {OWNER}'s OK: ask first, then list the exact hosts."
                )
            unknown = sorted(hosts - allowed_hosts)
            if unknown:
                errors.append(
                    f"backend.py calls hosts not listed in feature.json network: {', '.join(unknown)}"
                )
    for name, text in texts.items():
        for rx in _SECRET_RES:
            if rx.search(text):
                errors.append(
                    f"{name} contains what looks like a secret/API key; never embed secrets"
                )
    return errors, warnings


# ---------------------------------------------------------------- tools


def find_node() -> str | None:
    found = shutil.which("node")
    if found:
        return found
    for pattern in ("tools/node-*/bin/node",):
        hits = sorted(HERMES_ROOT.glob(pattern))
        if hits:
            return str(hits[-1])
    for cand in sorted(Path.home().glob(".nvm/versions/node/*/bin/node")):
        return str(cand)
    return None


def find_chromium() -> str | None:
    env = os.environ.get("WORKSHOP_CHROMIUM")
    if env and Path(env).exists():
        return env
    home = Path.home()
    candidates = sorted(
        home.glob(
            "Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-mac-arm64/chrome-headless-shell"
        )
    )
    candidates += sorted(
        home.glob(
            "Library/Caches/ms-playwright/chromium-*/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
        )
    )
    candidates += sorted(HERMES_ROOT.glob("tools/chromium-*/chrome-linux64/chrome"))
    candidates += sorted(
        home.glob(".cache/ms-playwright/chromium-*/chrome-linux*/chrome")
    )
    for c in reversed(candidates):
        if c.exists():
            return str(c)
    return None


# ---------------------------------------------------------------- validation


def validate(slug: str, *, smoke: bool = True) -> dict[str, Any]:
    """Static checks, then a headless smoke render of the feature against a stub SDK with its
    real backend actions. Writes .validation/<slug>/report.json (+ smoke.png)."""
    ensure_repo()
    slug = check_slug(slug)
    d = feature_dir(slug)
    if not d.is_dir():
        raise WorkshopError(f"No feature named {slug!r}.")
    out_dir = VALIDATION / slug
    out_dir.mkdir(parents=True, exist_ok=True)
    errors, warnings = static_check(slug)
    smoke_result: dict[str, Any] | None = None
    if smoke and not errors:
        smoke_result = run_smoke(slug, d, out_dir)
        errors += smoke_result.get("errors", [])
        warnings += smoke_result.get("warnings", [])
    report = {
        "slug": slug,
        "ok": not errors,
        "at": int(time.time()),
        "errors": errors,
        "warnings": warnings,
        "smoke": smoke_result,
        "screenshot": str(out_dir / "smoke.png")
        if smoke_result and (out_dir / "smoke.png").exists()
        else None,
    }
    (out_dir / "report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


def run_smoke(slug: str, d: Path, out_dir: Path) -> dict[str, Any]:
    node = find_node()
    chromium = find_chromium()
    if not node or not chromium:
        return {
            "errors": [],
            "warnings": [
                f"smoke render skipped: {'node' if not node else 'chromium'} not found"
            ],
        }
    if not (VALIDATOR / "node_modules" / "playwright-core").is_dir():
        return {
            "errors": [],
            "warnings": [
                "smoke render skipped: validator/node_modules missing (npm i in validator/)"
            ],
        }
    cmd = [
        node,
        str(VALIDATOR / "smoke.mjs"),
        "--dir",
        str(d),
        "--slug",
        slug,
        "--out",
        str(out_dir),
        "--chromium",
        chromium,
        "--python",
        sys.executable,
        "--runner",
        str(RUNNER),
        "--owner",
        OWNER,
    ]
    try:
        env = dict(os.environ)
        # Hosts without root (hermes-cloud) carry Chromium's missing system libs here (dpkg -x of the .debs).
        libs = (
            HERMES_ROOT
            / "tools"
            / "chromium-libs"
            / "root"
            / "usr"
            / "lib"
            / "x86_64-linux-gnu"
        )
        if libs.is_dir():
            env["LD_LIBRARY_PATH"] = os.pathsep.join(
                filter(None, [str(libs), env.get("LD_LIBRARY_PATH", "")])
            )
        proc = subprocess.run(
            check=False,
            args=cmd,
            capture_output=True,
            text=True,
            timeout=SMOKE_TIMEOUT,
            cwd=str(VALIDATOR),
            env=env,
        )
    except subprocess.TimeoutExpired:
        return {
            "errors": [f"smoke render timed out after {SMOKE_TIMEOUT}s"],
            "warnings": [],
        }
    try:
        return json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        return {
            "errors": [
                f"smoke render crashed: {(proc.stderr or proc.stdout).strip()[-600:]}"
            ],
            "warnings": [],
        }


# ---------------------------------------------------------------- publish / enable / disable


def _publish(slug: str, rev: str) -> None:
    """Copy the committed source to live/<slug> atomically, then (re)link it."""
    src = FEATURES / slug
    LIVE.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f".{slug}-", dir=LIVE))
    for name in ("plugin.js", "backend.py", "feature.json"):
        if (src / name).is_file():
            shutil.copy2(src / name, tmp / name)
    (tmp / ".rev").write_text(rev + "\n", encoding="utf-8")
    final = LIVE / slug
    old = None
    if final.exists():
        old = LIVE / f".{slug}-old-{int(time.time() * 1000)}"
        final.rename(old)
    tmp.rename(final)
    if old:
        shutil.rmtree(old, ignore_errors=True)
    _link(slug)


def _link(slug: str) -> None:
    DESKTOP_PLUGINS.mkdir(parents=True, exist_ok=True)
    link = link_path(slug)
    target = LIVE / slug
    if link.is_symlink() or link.exists():
        if link.is_symlink() and link.resolve() == target.resolve():
            return
        if not link.is_symlink():
            raise WorkshopError(
                f"{link} exists and is not a workshop link; refusing to touch it."
            )
        link.unlink()
    link.symlink_to(target, target_is_directory=True)


def _unlink(slug: str) -> bool:
    link = link_path(slug)
    if link.is_symlink():
        link.unlink()
        return True
    return False


def _commit(slug: str, message: str) -> str:
    _git("add", "-A", "--", f"features/{slug}")
    if _staged(slug):
        _git("commit", "-q", "-m", message, "--", f"features/{slug}")
    return _git("rev-parse", "HEAD").strip()


def _staged(slug: str) -> bool:
    proc = subprocess.run(
        check=False,
        args=[
            "git",
            "-C",
            str(ROOT),
            "diff",
            "--cached",
            "--quiet",
            "--",
            f"features/{slug}",
        ],
        capture_output=True,
    )
    return proc.returncode == 1


def enable(slug: str, *, message: str = "", skip_smoke: bool = False) -> dict[str, Any]:
    """Validate, commit, publish to live/ and link into the Webapp. Refuses on a failed check."""
    slug = check_slug(slug)
    with locked():
        ensure_repo()
        report = validate(slug, smoke=not skip_smoke)
        if not report["ok"]:
            return {
                "ok": False,
                "slug": slug,
                "enabled": is_enabled(slug),
                "report": report,
            }
        meta = read_meta(slug)
        was_live = live_rev(slug)
        meta["updated_at"] = int(time.time())
        meta["updated_by"] = current_author()
        write_meta(slug, meta)
        verb = "update" if versions(slug) else "add"
        rev = _commit(slug, f"{verb}({slug}): {message or meta.get('title') or slug}")
        _publish(slug, rev)
    return {
        "ok": True,
        "slug": slug,
        "enabled": True,
        "rev": rev[:7],
        "updated_existing": bool(was_live),
        "report": report,
        "note": (
            "Live. New features appear in the open Webapp within ~5 s; an UPDATE to a feature that was "
            "already loaded shows after a page reload (the Workshop page offers a Reload button)."
        ),
    }


def disable(slug: str) -> dict[str, Any]:
    slug = check_slug(slug)
    with locked():
        removed = _unlink(slug)
    return {"ok": True, "slug": slug, "enabled": False, "was_enabled": removed}


def reenable(slug: str) -> dict[str, Any]:
    """Turn a disabled feature back on at its last published version, without re-checking."""
    slug = check_slug(slug)
    with locked():
        if not (LIVE / slug / "plugin.js").is_file():
            vers = versions(slug)
            if not vers:
                raise WorkshopError(
                    f"{slug} was never published; run `workshop enable {slug}`."
                )
            _restore_files(slug, vers[0]["sha"])
            _publish(slug, vers[0]["sha"])
        else:
            _link(slug)
    return {"ok": True, "slug": slug, "enabled": True}


def _restore_files(slug: str, sha: str) -> None:
    d = FEATURES / slug
    if d.exists():
        shutil.rmtree(d)
    _git("checkout", sha, "--", f"features/{slug}")


def revert(slug: str, to: str | None = None) -> dict[str, Any]:
    """Roll back to the previous published version (or `to`), commit it and republish.
    With only one version there is nothing to go back to: the feature is disabled instead."""
    slug = check_slug(slug)
    with locked():
        vers = versions(slug)
        if not vers:
            raise WorkshopError(f"{slug} has no published versions.")
        if to:
            match = [v for v in vers if v["sha"].startswith(to)]
            if not match:
                raise WorkshopError(f"No version {to!r} of {slug}.")
            target = match[0]
        elif len(vers) < 2:
            _unlink(slug)
            return {
                "ok": True,
                "slug": slug,
                "enabled": False,
                "reverted_to": None,
                "note": "Only one version exists, so revert turned the feature off.",
            }
        else:
            target = vers[1]
        _restore_files(slug, target["sha"])
        rev = _commit(
            slug,
            f"revert({slug}): back to {target['short']} ({target['subject'][:60]})",
        )
        was_enabled = is_enabled(slug)
        if was_enabled or (LIVE / slug).exists():
            _publish(slug, rev)
            if not was_enabled:
                _unlink(slug)
    return {
        "ok": True,
        "slug": slug,
        "enabled": is_enabled(slug),
        "reverted_to": target["short"],
        "rev": rev[:7],
    }


def delete(slug: str) -> dict[str, Any]:
    """Turn off and remove from the working tree; git history keeps every version."""
    slug = check_slug(slug)
    with locked():
        _unlink(slug)
        if (LIVE / slug).exists():
            shutil.rmtree(LIVE / slug)
        if versions(slug):
            _git("rm", "-r", "-q", "--", f"features/{slug}", check=False)
            if (FEATURES / slug).exists():
                shutil.rmtree(FEATURES / slug)
            _git("commit", "-q", "-m", f"delete({slug})", check=False)
        elif (FEATURES / slug).exists():
            shutil.rmtree(FEATURES / slug)
        shutil.rmtree(VALIDATION / slug, ignore_errors=True)
    return {
        "ok": True,
        "slug": slug,
        "deleted": True,
        "note": "Recoverable from the workshop git history.",
    }


# ---------------------------------------------------------------- backend actions


def _runner_env() -> dict[str, str]:
    keep = {"HOME", "LANG", "LC_ALL", "TZ", "USER", "LOGNAME", "TMPDIR"}
    env = {k: v for k, v in os.environ.items() if k in keep}
    home = env.get("HOME") or str(Path.home())
    env["PATH"] = os.pathsep.join(
        [
            f"{home}/.local/bin",
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
        ]
    )
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def call_action(
    slug: str, action: str, args: dict[str, Any] | None = None, *, live: bool = True
) -> Any:
    slug = check_slug(slug)
    if not ACTION_RE.match(action or ""):
        raise WorkshopError("Bad action name.")
    base = LIVE / slug if live else FEATURES / slug
    if live and not is_enabled(slug):
        raise WorkshopError(f"Feature {slug} is turned off.")
    backend = base / "backend.py"
    if not backend.is_file():
        raise WorkshopError(f"Feature {slug} has no backend.py.")
    payload = json.dumps({"action": action, "args": args or {}})
    try:
        proc = subprocess.run(
            check=False,
            args=[sys.executable, "-I", str(RUNNER), str(backend)],
            input=payload,
            capture_output=True,
            text=True,
            timeout=ACTION_TIMEOUT,
            cwd=str(base),
            env=_runner_env(),
        )
    except subprocess.TimeoutExpired:
        raise WorkshopError(
            f"{slug}.{action} took longer than {ACTION_TIMEOUT}s"
        ) from None
    lines = proc.stdout.strip().splitlines()
    try:
        out = json.loads(lines[-1]) if lines else {}
    except ValueError:
        out = {}
    if not out.get("ok"):
        raise WorkshopError(
            out.get("error")
            or (proc.stderr.strip()[-500:] or f"{slug}.{action} failed")
        )
    return out.get("result")
