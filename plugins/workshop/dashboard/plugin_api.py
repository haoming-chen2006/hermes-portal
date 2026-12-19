"""Workshop backend, mounted at /api/plugins/workshop/.

One fixed router serves every agent-built feature, so a new feature never needs a new route or
a gateway restart: feature UIs reach their backend through ``POST /call/<slug>/<action>``
(``window.hermesWorkshop.call`` in the Webapp), which runs ``ACTIONS[action]`` from the
published ``live/<slug>/backend.py`` in a separate process (workshop_core.call_action).

It also runs build requests: ``POST /build`` queues a turn of the ``builder-worker`` Hermes
profile (``hermes -p builder-worker chat --query-file -``), one at a time, streaming its
progress into the job record the Workshop page polls.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
if str(_PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(_PLUGIN_ROOT))

import workshop_core as core

log = logging.getLogger(__name__)
router = APIRouter()

DATA = _PLUGIN_ROOT / "data"
JOBS_FILE = DATA / "jobs.json"
BUILDER_PROFILE = "builder-worker"
BUILD_BUDGET = 1200  # seconds per build turn
BUILD_MAX_TURNS = 80
MAX_JOBS_KEPT = 50

_lock = threading.Lock()
_queue: list[str] = []
_worker: threading.Thread | None = None
_live: dict[str, dict[str, Any]] = {}


def _err(exc: core.WorkshopError, status: int = 400) -> HTTPException:
    return HTTPException(status_code=status, detail=str(exc))


# ---------------------------------------------------------------- features


@router.get("/features")
def features() -> dict[str, Any]:
    return {"features": core.list_features(), "root": str(core.ROOT)}


@router.get("/status")
def status() -> dict[str, Any]:
    """Cheap poll: live revision per enabled feature (the page compares it with what it loaded)."""
    revs = {}
    if core.LIVE.is_dir():
        for d in core.LIVE.iterdir():
            if d.is_dir() and not d.name.startswith(".") and core.is_enabled(d.name):
                revs[d.name] = core.live_rev(d.name)
    with _lock:
        running = [j for j in _load_jobs() if j.get("status") in ("queued", "running")]
    return {"revs": revs, "busy": len(running)}


@router.get("/features/{slug}")
def feature_detail(slug: str) -> dict[str, Any]:
    try:
        info = core.summary(core.check_slug(slug))
    except core.WorkshopError as exc:
        raise _err(exc, 404) from None
    report = core.last_report(slug)
    shot = core.VALIDATION / slug / "smoke.png"
    info["report"] = report
    info["screenshot"] = (
        "data:image/png;base64," + base64.b64encode(shot.read_bytes()).decode()
        if shot.is_file()
        else None
    )
    return info


@router.post("/features/{slug}/disable")
def feature_disable(slug: str) -> dict[str, Any]:
    try:
        return core.disable(slug)
    except core.WorkshopError as exc:
        raise _err(exc) from None


@router.post("/features/{slug}/enable")
def feature_enable(slug: str) -> dict[str, Any]:
    try:
        return core.reenable(slug)
    except core.WorkshopError as exc:
        raise _err(exc) from None


class RevertBody(BaseModel):
    to: str | None = None


@router.post("/features/{slug}/revert")
def feature_revert(slug: str, body: RevertBody | None = None) -> dict[str, Any]:
    try:
        return core.revert(slug, (body.to if body else None) or None)
    except core.WorkshopError as exc:
        raise _err(exc) from None


@router.delete("/features/{slug}")
def feature_delete(slug: str) -> dict[str, Any]:
    try:
        return core.delete(slug)
    except core.WorkshopError as exc:
        raise _err(exc) from None


class CallBody(BaseModel):
    args: dict[str, Any] = Field(default_factory=dict)


@router.post("/call/{slug}/{action}")
def call(slug: str, action: str, body: CallBody | None = None) -> dict[str, Any]:
    try:
        return {
            "ok": True,
            "result": core.call_action(slug, action, body.args if body else {}),
        }
    except core.WorkshopError as exc:
        raise _err(exc, 422) from None


# ---------------------------------------------------------------- build jobs


def _load_jobs() -> list[dict[str, Any]]:
    try:
        jobs = json.loads(JOBS_FILE.read_text(encoding="utf-8"))
        return jobs if isinstance(jobs, list) else []
    except (OSError, ValueError):
        return []


def _save_jobs(jobs: list[dict[str, Any]]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = JOBS_FILE.with_suffix(".tmp")
    tmp.write_text(
        json.dumps(jobs[-MAX_JOBS_KEPT:], indent=1, ensure_ascii=False),
        encoding="utf-8",
    )
    tmp.replace(JOBS_FILE)


def _update_job(job_id: str, **fields: Any) -> dict[str, Any] | None:
    with _lock:
        jobs = _load_jobs()
        for j in jobs:
            if j["id"] == job_id:
                j.update(fields)
                _save_jobs(jobs)
                return j
    return None


def _hermes() -> str | None:
    for cand in (shutil.which("hermes"), str(Path.home() / ".local/bin/hermes")):
        if cand and Path(cand).exists():
            return cand
    return None


def _profile_exists(name: str) -> bool:
    return (core.HERMES_ROOT / "profiles" / name / "config.yaml").is_file()


def _clean_env(job_id: str) -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("HERMES_") or k == "HERMES_BIN"
    }
    env["PATH"] = os.pathsep.join(
        [
            env.get("PATH", ""),
            "/opt/homebrew/bin",
            "/usr/local/bin",
            str(Path.home() / ".local/bin"),
        ]
    )
    env["WORKSHOP_JOB"] = job_id
    return env


def _prompt(job: dict[str, Any]) -> str:
    owner = core.owner_name() or "the user"
    asked = f"{owner[:1].upper()}{owner[1:]} asked for this in {core.owner_their()}"
    return f"""[Hermes Workshop · build request · job {job["id"]} · from {job["source"]}]
{asked} Hermes Webapp:

\"\"\"{job["request"]}\"\"\"

Build it as a live Webapp feature. First load the `webapp-feature-builder` skill and follow it
exactly: `workshop new <slug> ... --job {job["id"]}`, write the files, `workshop check`, fix until it
passes, `workshop enable`. Use `workshop list` first: if a feature already covers this, update that
one instead of adding a near-duplicate.
Stop and ask instead of building if the request is unclear, needs secrets, would send email or
messages, post anything publicly, spend money, delete data, or call a host {owner} hasn't approved.
Finish with 2-4 plain sentences for {owner}: what you built, exactly where the button is, and how to
use it. Never claim it is live unless `workshop enable` returned "ok": true.
"""


def _snapshot() -> dict[str, str]:
    snap = {}
    for f in core.list_features():
        vers = f.get("versions") or []
        snap[f["slug"]] = vers[0]["sha"] if vers else ""
    return snap


def _run_job(job_id: str) -> None:
    job = next((j for j in _load_jobs() if j["id"] == job_id), None)
    if not job:
        return
    hermes = _hermes()
    if not hermes:
        _update_job(
            job_id,
            status="error",
            error="hermes CLI not found",
            finished_at=int(time.time()),
        )
        return
    before = _snapshot()
    live = {"text": "", "tools": []}
    with _lock:
        _live[job_id] = live
    _update_job(job_id, status="running", started_at=int(time.time()))
    args = [hermes]
    if job.get("profile") and job["profile"] != "default":
        args += ["-p", job["profile"]]
    args += [
        "chat",
        "--query-file",
        "-",
        "--format",
        "stream-json",
        "--max-turns",
        str(BUILD_MAX_TURNS),
    ]
    result: dict[str, Any] = {}
    try:
        proc = subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            cwd=str(core.ROOT),
            env=_clean_env(job_id),
            errors="replace",
        )
        with _lock:
            live["pid"] = proc.pid
        assert proc.stdin and proc.stdout
        proc.stdin.write(_prompt(job))
        proc.stdin.close()
        deadline = time.monotonic() + BUILD_BUDGET
        timer = threading.Timer(BUILD_BUDGET, proc.kill)
        timer.daemon = True
        timer.start()
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            kind = ev.get("type")
            if kind == "text":
                live["text"] += ev.get("text", "")
            elif kind == "tool_use":
                inp = ev.get("input")
                live["tools"].append(
                    {
                        "id": ev.get("tool_call_id"),
                        "name": ev.get("name"),
                        "input": json.dumps(inp)[:600] if inp else "",
                    }
                )
            elif kind == "tool_result":
                for t in live["tools"]:
                    if t["id"] == ev.get("tool_call_id"):
                        t["output"] = str(ev.get("output", ""))[:600]
                        t["is_error"] = bool(ev.get("is_error"))
            elif kind == "result":
                result = ev
        timer.cancel()
        proc.wait(timeout=30)
        if time.monotonic() > deadline:
            result = {"error": f"build exceeded {BUILD_BUDGET // 60} min", **result}
        elif not result and proc.returncode:
            result = {
                "error": (proc.stderr.read() if proc.stderr else "")[-500:]
                or "builder exited"
            }
    except (OSError, subprocess.SubprocessError) as exc:
        result = {"error": str(exc)}
    after = _snapshot()
    changed = sorted(s for s, sha in after.items() if before.get(s) != sha)
    text = (result.get("text") or live["text"]).strip()
    _update_job(
        job_id,
        status="error" if result.get("error") and not changed else "done",
        error=result.get("error"),
        text=text[-6000:],
        tools=live["tools"][-60:],
        session_id=result.get("session_id"),
        features=changed,
        finished_at=int(time.time()),
    )
    with _lock:
        _live.pop(job_id, None)


def _drain() -> None:
    global _worker
    while True:
        with _lock:
            if not _queue:
                _worker = None
                return
            job_id = _queue.pop(0)
        try:
            _run_job(job_id)
        except Exception as exc:  # keep the queue alive whatever one job does
            log.exception("workshop: build job failed")
            _update_job(
                job_id, status="error", error=str(exc), finished_at=int(time.time())
            )


def _recover() -> None:
    """Jobs left 'running' by a gateway restart can't be resumed; mark them."""
    with _lock:
        jobs = _load_jobs()
        dirty = False
        for j in jobs:
            if (
                j.get("status") in ("queued", "running")
                and j["id"] not in _queue
                and j["id"] not in _live
            ):
                j["status"] = "error"
                j["error"] = "interrupted (Hermes restarted during the build)"
                dirty = True
        if dirty:
            _save_jobs(jobs)


_recover()


class BuildBody(BaseModel):
    request: str = Field(min_length=3, max_length=4000)
    source: str = "workshop"
    profile: str | None = None


@router.post("/build")
def build(body: BuildBody) -> dict[str, Any]:
    global _worker
    profile = (body.profile or "").strip() or (
        BUILDER_PROFILE if _profile_exists(BUILDER_PROFILE) else "default"
    )
    if profile != "default" and not _profile_exists(profile):
        raise HTTPException(
            status_code=400, detail=f"No Hermes profile named {profile!r}."
        )
    job = {
        "id": "b" + uuid.uuid4().hex[:8],
        "request": body.request.strip(),
        "source": body.source[:40] or "workshop",
        "profile": profile,
        "status": "queued",
        "created_at": int(time.time()),
    }
    with _lock:
        jobs = _load_jobs()
        jobs.append(job)
        _save_jobs(jobs)
        _queue.append(job["id"])
        if _worker is None:
            _worker = threading.Thread(
                target=_drain, daemon=True, name="workshop-build"
            )
            _worker.start()
    return {"ok": True, "job": job}


def _job_view(j: dict[str, Any]) -> dict[str, Any]:
    live = _live.get(j["id"])
    if live:
        j = {**j, "text": live["text"][-6000:], "tools": live["tools"][-60:]}
    return j


@router.get("/jobs")
def jobs() -> dict[str, Any]:
    with _lock:
        rows = [_job_view(j) for j in reversed(_load_jobs())]
    return {"jobs": rows[:20]}


@router.get("/jobs/{job_id}")
def job_detail(job_id: str) -> dict[str, Any]:
    with _lock:
        for j in _load_jobs():
            if j["id"] == job_id:
                return _job_view(j)
    raise HTTPException(status_code=404, detail="No such build job")


@router.post("/jobs/{job_id}/stop")
def job_stop(job_id: str) -> dict[str, Any]:
    with _lock:
        if job_id in _queue:
            _queue.remove(job_id)
            stopped = "dequeued"
        elif job_id in _live and _live[job_id].get("pid"):
            try:
                os.kill(_live[job_id]["pid"], 15)
            except OSError:
                pass
            stopped = "killed"
        else:
            stopped = "not running"
    if stopped == "dequeued":
        _update_job(
            job_id,
            status="error",
            error=f"stopped by {core.owner_name() or 'the user'}",
            finished_at=int(time.time()),
        )
    return {"ok": True, "result": stopped}
