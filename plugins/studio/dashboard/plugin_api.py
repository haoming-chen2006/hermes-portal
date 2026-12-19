"""Studio backend, mounted at /api/plugins/studio/.

  GET /a/{id}[?v=N]    the artifact itself: an interactive page (served under a CSP sandbox, so its
                       scripts get an opaque origin even when opened in its own tab) or, for a
                       video, a minimal script-free player page
  GET /raw/{id}[?v=N]  the video file (range requests, so it seeks)
  GET /meta/{id}       JSON metadata the Webapp overlay reads
  GET /list            JSON list, newest first

Agents publish with ``bin/studio.py publish``; the Webapp opens these links in an overlay
(``webapp/plugin.js``).
"""

from __future__ import annotations

import html
import sys
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, HTMLResponse

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
if str(_PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(_PLUGIN_ROOT))

import studio_core as core

router = APIRouter()

# The same open source-list the Webapp gives its own guest previews (any CDN library, image,
# fetch); the isolation is the opaque sandbox, not the list.
_GUEST_SOURCES = (
    "default-src 'none'; "
    "script-src * data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; "
    "style-src * data: 'unsafe-inline'; img-src * data: blob:; font-src * data:; "
    "media-src * data: blob:; connect-src * data: blob:; worker-src * data: blob:; "
    "frame-src * data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; "
    "frame-ancestors 'self'"
)
HTML_POLICY = f"{_GUEST_SOURCES}; sandbox allow-scripts allow-forms allow-downloads allow-pointer-lock allow-popups allow-modals"
PLAYER_POLICY = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'"
_HEADERS = {
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}
_VIDEO_TYPES = {".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime"}


def _meta(artifact_id: str) -> dict[str, Any]:
    meta = core.load(artifact_id) if core.valid_id(artifact_id) else None
    if meta is None:
        raise HTTPException(status_code=404, detail="No such artifact.")
    return meta


def _file(meta: dict[str, Any], v: int | None) -> Path:
    path = core.version_file(meta, v)
    if path is None:
        raise HTTPException(status_code=404, detail="No such version.")
    return path


def _player(meta: dict[str, Any], v: int | None) -> str:
    title = html.escape(meta.get("title") or meta["id"])
    src = f"../raw/{meta['id']}" + (f"?v={v}" if v else "")
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<style>html,body{{margin:0;height:100%;background:#0b0b0f;color:#e8e8ee;font:15px system-ui,sans-serif}}
body{{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px}}
video{{max-width:100%;max-height:calc(100% - 48px);background:#000;border-radius:8px}}
h1{{font-size:15px;font-weight:600;margin:0;opacity:.8}}</style></head>
<body><video src="{src}" controls autoplay playsinline preload="auto"></video><h1>{title}</h1></body></html>"""


@router.get("/a/{artifact_id}")
def artifact(artifact_id: str, v: int | None = None) -> HTMLResponse:
    meta = _meta(artifact_id)
    path = _file(meta, v)
    if meta.get("kind") == "video":
        return HTMLResponse(
            _player(meta, v),
            headers={**_HEADERS, "Content-Security-Policy": PLAYER_POLICY},
        )
    raw = path.read_text(encoding="utf-8", errors="replace")
    return HTMLResponse(
        core.framed_html(raw),
        headers={**_HEADERS, "Content-Security-Policy": HTML_POLICY},
    )


@router.api_route("/raw/{artifact_id}", methods=["GET", "HEAD"])
def raw(artifact_id: str, v: int | None = None) -> FileResponse:
    meta = _meta(artifact_id)
    if meta.get("kind") != "video":
        raise HTTPException(
            status_code=404, detail="Only videos have a raw file; open /a/ for pages."
        )
    path = _file(meta, v)
    return FileResponse(
        path,
        media_type=_VIDEO_TYPES.get(path.suffix, "application/octet-stream"),
        headers={
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/meta/{artifact_id}")
def meta(artifact_id: str) -> dict[str, Any]:
    return core.public_meta(_meta(artifact_id))


@router.get("/list")
def list_artifacts(limit: int = 200) -> dict[str, Any]:
    return {"artifacts": core.list_all(max(1, min(limit, 1000)))}
