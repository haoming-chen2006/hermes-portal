"""Studio artifact store: interactive HTML pages and narrated videos the agents publish.

One folder per artifact under ``data/artifacts/<id>/``: ``meta.json`` plus one file per version
(``v1.html``, ``v2.html`` … or ``v1.mp4`` …). Publishing again with the same id adds a version,
like Claude's artifact versions; the link always opens the latest unless ``?v=N`` is given.

Shared by the backend (``dashboard/plugin_api.py``) and the agents' CLI (``bin/studio.py``).
Standard library only.
"""

from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import tempfile
import time
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("STUDIO_DATA_DIR") or PLUGIN_ROOT / "data")
ARTIFACTS_DIR = DATA_DIR / "artifacts"
ROUTE_PREFIX = "/api/plugins/studio"

KINDS = {
    ".html": "html",
    ".htm": "html",
    ".mp4": "video",
    ".webm": "video",
    ".mov": "video",
}
MAX_BYTES = {"html": 8 * 1024 * 1024, "video": 400 * 1024 * 1024}
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,80}$")


def valid_id(artifact_id: str) -> bool:
    return bool(_ID_RE.match(artifact_id or ""))


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:48].rstrip("-") or "artifact"


def public_base() -> str:
    """The Webapp's public origin (``webapp.public_url`` in the Hermes config), so links work from
    any device on the tailnet and from Discord. ``STUDIO_PUBLIC_URL`` overrides it."""
    env = os.environ.get("STUDIO_PUBLIC_URL", "").strip()
    if env:
        return env.rstrip("/")
    home = Path(os.environ.get("HERMES_ROOT") or Path.home() / ".hermes")
    try:
        text = (home / "config.yaml").read_text(encoding="utf-8")
    except OSError:
        return ""
    m = re.search(
        r"(?m)^webapp:\s*\n(?:[ \t]+.*\n)*?[ \t]+public_url:\s*['\"]?([^'\"\s#]+)", text
    )
    return m.group(1).rstrip("/") if m else ""


def link_for(artifact_id: str) -> str:
    return f"{public_base()}{ROUTE_PREFIX}/a/{artifact_id}"


def _dir(artifact_id: str) -> Path:
    if not valid_id(artifact_id):
        raise ValueError(f"bad artifact id {artifact_id!r}")
    return ARTIFACTS_DIR / artifact_id


def load(artifact_id: str) -> dict[str, Any] | None:
    try:
        return json.loads((_dir(artifact_id) / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _write_meta(meta: dict[str, Any]) -> None:
    folder = _dir(meta["id"])
    fd, tmp = tempfile.mkstemp(dir=folder, prefix=".meta-", suffix=".json")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, folder / "meta.json")


def version_file(meta: dict[str, Any], version: int | None = None) -> Path | None:
    versions = meta.get("versions") or []
    if not versions:
        return None
    entry = (
        versions[-1]
        if version is None
        else next((v for v in versions if v["v"] == version), None)
    )
    if entry is None:
        return None
    path = _dir(meta["id"]) / entry["file"]
    return path if path.is_file() else None


def public_meta(meta: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": meta["id"],
        "title": meta.get("title") or meta["id"],
        "kind": meta.get("kind"),
        "description": meta.get("description") or "",
        "created": meta.get("created"),
        "updated": meta.get("updated"),
        "version": len(meta.get("versions") or []),
        "versions": [
            {"v": v["v"], "created": v["created"], "note": v.get("note", "")}
            for v in meta.get("versions") or []
        ],
        "duration": meta.get("duration"),
        "profile": meta.get("profile") or "",
        "source_path": meta.get("source_path") or "",
        "url": f"{ROUTE_PREFIX}/a/{meta['id']}",
    }


def publish(
    path: str | Path,
    title: str,
    artifact_id: str | None = None,
    description: str = "",
    note: str = "",
    profile: str = "",
    duration: float | None = None,
    new: bool = False,
) -> dict[str, Any]:
    """Copy ``path`` into the store as a new artifact, or as the next version of ``artifact_id``.

    Re-publishing the same file (same absolute path) adds a version to the artifact it created, so
    fix-and-republish loops keep one link; ``new=True`` forces a separate artifact."""
    src = Path(path).expanduser().resolve()
    if not src.is_file():
        raise FileNotFoundError(f"no such file: {src}")
    kind = KINDS.get(src.suffix.lower())
    if kind is None:
        raise ValueError(
            f"unsupported file type {src.suffix!r}; publish .html or .mp4/.webm/.mov"
        )
    size = src.stat().st_size
    if size > MAX_BYTES[kind]:
        raise ValueError(
            f"{src.name} is {size // 1_000_000} MB; the {kind} limit is {MAX_BYTES[kind] // 1_000_000} MB"
        )

    now = int(time.time())
    if not artifact_id and not new:
        artifact_id = _artifact_for_source(src)
    if artifact_id:
        meta = load(artifact_id)
        if meta is None:
            raise ValueError(f"no artifact {artifact_id!r} to update")
        if meta.get("kind") != kind:
            raise ValueError(
                f"artifact {artifact_id!r} is a {meta.get('kind')}, not a {kind}"
            )
    else:
        base = slugify(title)
        artifact_id = f"{base}-{secrets.token_hex(3)}"
        while _dir(artifact_id).exists():
            artifact_id = f"{base}-{secrets.token_hex(3)}"
        _dir(artifact_id).mkdir(parents=True)
        meta = {"id": artifact_id, "kind": kind, "created": now, "versions": []}

    version = len(meta["versions"]) + 1
    filename = f"v{version}{src.suffix.lower()}"
    shutil.copyfile(src, _dir(artifact_id) / filename)
    meta["versions"].append(
        {"v": version, "file": filename, "created": now, "note": note, "bytes": size}
    )
    meta.update(
        title=title or meta.get("title") or artifact_id,
        description=description or meta.get("description", ""),
        updated=now,
        source_path=str(src),
        profile=profile
        or os.environ.get("HERMES_PROFILE", "")
        or meta.get("profile", ""),
    )
    if duration is not None:
        meta["duration"] = round(float(duration), 2)
    _write_meta(meta)
    return {**public_meta(meta), "link": link_for(artifact_id)}


def _artifact_for_source(src: Path) -> str | None:
    best = None
    if ARTIFACTS_DIR.is_dir():
        for folder in ARTIFACTS_DIR.iterdir():
            meta = load(folder.name) if valid_id(folder.name) else None
            if (
                meta
                and meta.get("source_path") == str(src)
                and (
                    best is None
                    or (meta.get("updated") or 0) > (best.get("updated") or 0)
                )
            ):
                best = meta
    return best["id"] if best else None


def list_all(limit: int = 200) -> list[dict[str, Any]]:
    out = []
    if ARTIFACTS_DIR.is_dir():
        for folder in ARTIFACTS_DIR.iterdir():
            if folder.is_dir() and valid_id(folder.name):
                meta = load(folder.name)
                if meta:
                    out.append(public_meta(meta))
    out.sort(key=lambda m: m.get("updated") or 0, reverse=True)
    return out[:limit]


# Esc inside the sandboxed frame never reaches the Webapp (the frame is its own window), so the
# served page tells its parent; the overlay closes on that message. A no-op when opened in a tab.
ESC_BRIDGE = (
    "<script>(function(){if(window.parent===window)return;"
    "document.addEventListener('keydown',function(e){if(e.key==='Escape')"
    "window.parent.postMessage({type:'hermes-studio-escape'},'*')},true)})();</script>"
)


def framed_html(raw: str) -> str:
    idx = raw.lower().rfind("</body>")
    return raw[:idx] + ESC_BRIDGE + raw[idx:] if idx != -1 else raw + ESC_BRIDGE
