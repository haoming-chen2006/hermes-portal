"""Reminders plugin backend, mounted at /api/plugins/reminders/.

A reminder is a Hermes cron job; every mutation goes through Hermes' own cron API
(``tools.cronjob_tools.cronjob`` — the same entry point as ``hermes cron`` and the agent's
cronjob tool), and "Run now" queues the job for the gateway ticker with ``cron.jobs.trigger_job``
(the path the cronjob tool itself uses for gateway-delivered runs). This router only adds the
reminder registry, the report timeline and the notify-channel status.

Handlers are plain ``def`` so blocking file/cron work runs in FastAPI's worker threads.
"""

from __future__ import annotations

import json
import logging
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
if str(_PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(_PLUGIN_ROOT))

import reminders_core as core

router = APIRouter()
log = logging.getLogger(__name__)
_lock = threading.RLock()
_call_cache: dict[str, Any] = {"at": 0.0, "value": None}
CALL_STATUS_TTL = 300


class Schedule(BaseModel):
    mode: Literal["minutes", "hours", "days", "daily", "weekdays", "cron"]
    every: int | None = None
    at: str | None = None
    expr: str | None = None


class Notify(BaseModel):
    discord: bool = False
    call: bool = False


class ReminderIn(BaseModel):
    kind: Literal["scheduled", "watch"]
    name: str = ""
    prompt: str = ""
    url: str = ""
    condition: str = ""
    schedule: Schedule
    skills: list[str] = Field(default_factory=list)
    notify: Notify = Field(default_factory=Notify)


class ReminderPatch(BaseModel):
    name: str | None = None
    prompt: str | None = None
    url: str | None = None
    condition: str | None = None
    schedule: Schedule | None = None
    skills: list[str] | None = None
    notify: Notify | None = None


class Confirm(BaseModel):
    confirm: bool = False


# ---------------------------------------------------------------- cron access


def _cron(**kwargs: Any) -> dict[str, Any]:
    from tools.cronjob_tools import cronjob

    result = json.loads(cronjob(**kwargs))
    if not result.get("success"):
        raise HTTPException(
            status_code=400,
            detail=result.get("error") or "Hermes cron refused the change.",
        )
    return result


def _jobs() -> dict[str, dict[str, Any]]:
    from cron.jobs import list_jobs

    return {j["id"]: j for j in list_jobs(include_disabled=True)}


def _output_dir() -> Path:
    try:
        from cron.jobs import get_cron_output_dir

        return Path(get_cron_output_dir())
    except Exception:  # noqa: BLE001
        return core.CRON_OUTPUT_DIR


def _job_view(job: dict[str, Any] | None) -> dict[str, Any] | None:
    if job is None:
        return None
    live = job.get("live_execution") or job.get("running_execution")
    queued = bool(job.get("manual_run_at")) and job.get("enabled", True)
    return {
        "id": job["id"],
        "enabled": job.get("enabled", True),
        "state": job.get("state"),
        "schedule": job.get("schedule_display"),
        "next_run_at": job.get("next_run_at"),
        "last_run_at": job.get("last_run_at"),
        "last_status": job.get("last_status"),
        "last_error": job.get("last_error"),
        "deliver": job.get("deliver"),
        "skills": job.get("skills") or [],
        "running": bool(live) or job.get("state") == "running",
        "queued": queued,
        "paused_reason": job.get("paused_reason"),
    }


def _validate(r: dict[str, Any]) -> None:
    if r["kind"] == "watch":
        url = (r.get("url") or "").strip()
        if not url.lower().startswith(("http://", "https://")):
            raise HTTPException(
                status_code=422,
                detail="A watch needs a page URL starting with http:// or https://.",
            )
    elif not (r.get("prompt") or "").strip():
        raise HTTPException(
            status_code=422, detail="Tell Hermes what to do on each run."
        )
    try:
        core.schedule_string(r["schedule"])
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _default_name(r: dict[str, Any]) -> str:
    if r["kind"] == "watch":
        from urllib.parse import urlparse

        host = urlparse(r["url"]).netloc.removeprefix("www.")
        cond = (r.get("condition") or "").strip()
        return f"{host}: {cond}"[:60] if cond else f"Watch {host}"[:60]
    words = " ".join(r["prompt"].split())
    return words[:57] + "…" if len(words) > 58 else words


def _cron_fields(r: dict[str, Any]) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "name": core.JOB_PREFIX + r["name"],
        "prompt": core.compose_prompt(r),
        "schedule": core.schedule_string(r["schedule"]),
        "skills": core.job_skills(r),
        "deliver": "discord" if r["notify"].get("discord") else "local",
        # Failures stay in the Reminders timeline; a flaky page must not page Discord.
        "failure_deliver": "local",
    }
    if r["kind"] == "watch":
        fields["monitor_script"] = core.WATCH_SCRIPT
        fields["workdir"] = str(core.reminder_dir(r["rid"]))
    return fields


def _write_watch_config(r: dict[str, Any]) -> None:
    core.write_json(
        core.reminder_dir(r["rid"]) / "watch.json",
        {"url": r["url"].strip(), "name": r["name"]},
    )


def ensure_upkeep() -> str | None:
    """One silent no-agent cron job archives reports before retention prunes them and keeps the
    rules skill fresh. Created on first use; recreated if someone removed it."""
    core.ensure_scripts()
    with _lock:
        reg = core.load_registry()
        jobs = _jobs()
        job_id = reg.get("upkeep_job_id")
        if job_id in jobs:
            return job_id
        existing = next(
            (j for j in jobs.values() if j.get("name") == core.UPKEEP_JOB_NAME), None
        )
        if existing is None:
            res = _cron(
                action="create",
                schedule="every 30m",
                name=core.UPKEEP_JOB_NAME,
                script=core.UPKEEP_SCRIPT,
                no_agent=True,
                deliver="local",
                catch_up=False,
            )
            job_id = res["job_id"]
        else:
            job_id = existing["id"]
        reg["upkeep_job_id"] = job_id
        core.save_registry(reg)
        return job_id


# ---------------------------------------------------------------- views


def _reminder_view(
    job_id: str, r: dict[str, Any], job: dict[str, Any] | None
) -> dict[str, Any]:
    index = core.harvest(r["rid"], job_id, _output_dir())
    entries = sorted(index.values(), key=lambda e: e["at"], reverse=True)
    reports = [e for e in entries if e["kind"] == "report"]
    view: dict[str, Any] = {
        "id": job_id,
        "kind": r["kind"],
        "name": r["name"],
        "prompt": r.get("prompt", ""),
        "url": r.get("url", ""),
        "condition": r.get("condition", ""),
        "schedule": r["schedule"],
        "schedule_label": core.schedule_label(r["schedule"]),
        "skills": r.get("skills", []),
        "notify": r["notify"],
        "created_at": r.get("created_at"),
        "job": _job_view(job),
        "counts": {
            "reports": len(reports),
            "quiet": sum(1 for e in entries if e["kind"] == "quiet"),
            "errors": sum(1 for e in entries if e["kind"] == "error"),
            "runs": len(entries),
        },
        "latest": reports[0] if reports else None,
        "last_run": entries[0] if entries else None,
    }
    if r["kind"] == "watch":
        view["watch"] = core.watch_stats(core.reminder_dir(r["rid"]))
    return view


def _get(job_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    reg = core.load_registry()
    r = reg["reminders"].get(job_id)
    if r is None:
        raise HTTPException(status_code=404, detail="No such reminder.")
    return reg, r


def _call_status() -> dict[str, Any]:
    now = time.time()
    if _call_cache["value"] is not None and now - _call_cache["at"] < CALL_STATUS_TTL:
        return _call_cache["value"]
    value: dict[str, Any]
    try:
        proc = subprocess.run(
            [
                "uv",
                "run",
                "--directory",
                str(core.PORTAL_SERVER),
                "python",
                "-m",
                "portal.channels",
                "status",
            ],
            capture_output=True,
            check=False,
            text=True,
            timeout=60,
            stdin=subprocess.DEVNULL,
        )
        data = json.loads(proc.stdout[proc.stdout.find("{") :])
        value = {
            "available": True,
            "configured": not data.get("dry_run", True),
            "missing": data.get("missing", []),
        }
    except Exception as exc:  # noqa: BLE001 - shown as "unavailable", never as configured
        value = {
            "available": False,
            "configured": False,
            "missing": [],
            "error": str(exc)[:200],
        }
    _call_cache.update(at=now, value=value)
    return value


def _discord_status() -> dict[str, Any]:
    try:
        from agent.secret_scope import load_env_file

        env = load_env_file(core.HERMES_HOME / ".env")
    except Exception:  # noqa: BLE001
        env = {}
    return {
        "configured": bool(
            env.get("DISCORD_BOT_TOKEN") and env.get("DISCORD_HOME_CHANNEL")
        )
    }


# ---------------------------------------------------------------- routes


@router.get("/overview")
def overview() -> dict[str, Any]:
    upkeep_id = None
    upkeep_error = None
    try:
        upkeep_id = ensure_upkeep()
    except Exception as exc:  # noqa: BLE001 - the page still works; the banner says why
        upkeep_error = str(exc)[:300]
    try:
        rules = core.sync_rules_skill()
    except Exception as exc:  # noqa: BLE001
        rules = {"skill": core.RULES_SKILL, "error": str(exc)[:300]}
    reg = core.load_registry()
    jobs = _jobs()
    reminders = [
        _reminder_view(jid, r, jobs.get(jid)) for jid, r in reg["reminders"].items()
    ]
    reminders.sort(key=lambda v: v.get("created_at") or "", reverse=True)
    mine = set(reg["reminders"]) | {upkeep_id}
    others = [
        {**_job_view(j), "name": j.get("name"), "no_agent": bool(j.get("no_agent"))}
        for jid, j in jobs.items()
        if jid not in mine
    ]
    others.sort(key=lambda j: (not j["enabled"], j["name"] or ""))
    return {
        "reminders": reminders,
        "others": others,
        "rules": rules if rules.get("available", True) else None,
        "upkeep": {"job_id": upkeep_id, "error": upkeep_error},
        "notify": {"discord": _discord_status()},
    }


@router.get("/notify/call")
def call_status() -> dict[str, Any]:
    return _call_status()


@router.get("/reminders/{job_id}/timeline")
def timeline(job_id: str, limit: int = 300) -> dict[str, Any]:
    _, r = _get(job_id)
    rdir = core.reminder_dir(r["rid"])
    index = core.harvest(r["rid"], job_id, _output_dir())
    items: list[dict[str, Any]] = []
    for name, e in sorted(index.items(), key=lambda kv: kv[1]["at"], reverse=True)[
        :limit
    ]:
        if e["kind"] == "quiet":
            if items and items[-1]["type"] == "quiet":
                items[-1]["count"] += 1
                items[-1]["from"] = e["at"]
            else:
                items.append(
                    {"type": "quiet", "count": 1, "from": e["at"], "to": e["at"]}
                )
            continue
        try:
            body = (rdir / "reports" / name).read_text(encoding="utf-8")
        except OSError:
            body = "_(report text no longer available)_"
        items.append({"type": e["kind"], "id": name, "at": e["at"], "body": body})
    return {"items": items, "total": len(index)}


@router.get("/reminders/{job_id}/snapshot")
def snapshot(job_id: str) -> dict[str, Any]:
    _, r = _get(job_id)
    rdir = core.reminder_dir(r["rid"])
    last = rdir / "last.txt"
    return {
        "text": last.read_text(encoding="utf-8")[:20000] if last.exists() else None,
        "snapshots": sorted(
            (p.name for p in (rdir / "snapshots").glob("*.txt")), reverse=True
        ),
    }


@router.post("/reminders")
def create(body: ReminderIn) -> dict[str, Any]:
    r = body.model_dump()
    r["name"] = " ".join(r["name"].split()) or ""
    r["url"] = r["url"].strip()
    _validate(r)
    r["name"] = r["name"] or _default_name(r)
    r["rid"] = core.new_reminder_id()
    r["created_at"] = core.now_iso()
    core.ensure_scripts()
    core.sync_rules_skill()
    core.reminder_dir(r["rid"]).mkdir(parents=True, exist_ok=True)
    if r["kind"] == "watch":
        _write_watch_config(r)
    with _lock:
        try:
            res = _cron(action="create", **_cron_fields(r))
        except Exception:
            core.remove_reminder_data(r["rid"])
            raise
        reg = core.load_registry()
        reg["reminders"][res["job_id"]] = r
        core.save_registry(reg)
    try:
        ensure_upkeep()
    except Exception:
        log.exception("reminders: could not ensure the upkeep job")
    return _reminder_view(res["job_id"], r, _jobs().get(res["job_id"]))


@router.put("/reminders/{job_id}")
def update(job_id: str, body: ReminderPatch) -> dict[str, Any]:
    with _lock:
        reg, r = _get(job_id)
        patch = {
            k: v
            for k, v in body.model_dump(exclude_unset=True).items()
            if v is not None
        }
        url_changed = "url" in patch and patch["url"].strip() != r.get("url")
        updated = {**r, **patch}
        updated["name"] = " ".join(updated["name"].split()) or _default_name(updated)
        updated["url"] = (updated.get("url") or "").strip()
        _validate(updated)
        before = _cron_fields(r)
        # Only send what changed: re-sending `schedule` re-anchors the next run from now.
        fields = {k: v for k, v in _cron_fields(updated).items() if before.get(k) != v}
        if fields:
            _cron(action="update", job_id=job_id, **fields)
        if updated["kind"] == "watch":
            _write_watch_config(updated)
            if url_changed:
                from cron.jobs import update_job

                update_job(job_id, {"monitor_state": None})
                (core.reminder_dir(r["rid"]) / "last.txt").unlink(missing_ok=True)
        reg["reminders"][job_id] = updated
        core.save_registry(reg)
    return _reminder_view(job_id, updated, _jobs().get(job_id))


@router.post("/reminders/{job_id}/pause")
def pause(job_id: str) -> dict[str, Any]:
    _get(job_id)
    _cron(action="pause", job_id=job_id, reason="Paused from Reminders")
    return {"ok": True, "job": _job_view(_jobs().get(job_id))}


@router.post("/reminders/{job_id}/resume")
def resume(job_id: str) -> dict[str, Any]:
    _get(job_id)
    _cron(action="resume", job_id=job_id)
    return {"ok": True, "job": _job_view(_jobs().get(job_id))}


@router.post("/reminders/{job_id}/run")
def run_now(job_id: str) -> dict[str, Any]:
    """Queue one extra run for the gateway's next scheduler tick (usually within a minute)."""
    from cron.jobs import trigger_job

    _get(job_id)
    job = _jobs().get(job_id)
    if job is None:
        raise HTTPException(
            status_code=404, detail="The cron job behind this reminder is gone."
        )
    if not job.get("enabled", True):
        raise HTTPException(
            status_code=409, detail="This reminder is paused. Resume it to run it."
        )
    view = _job_view(job) or {}
    if view.get("running"):
        return {"ok": True, "already_running": True, "job": view}
    updated = trigger_job(job_id)
    try:
        from tools.cronjob_tools import _notify_provider_jobs_changed_safe

        _notify_provider_jobs_changed_safe()
    except Exception:
        log.debug("reminders: provider notify failed", exc_info=True)
    return {"ok": True, "queued_at": core.now_iso(), "job": _job_view(updated)}


@router.post("/reminders/{job_id}/delete")
def delete(job_id: str, body: Confirm) -> dict[str, Any]:
    if not body.confirm:
        raise HTTPException(
            status_code=400, detail="Deleting a reminder requires confirmation."
        )
    with _lock:
        reg, r = _get(job_id)
        if job_id in _jobs():
            _cron(action="remove", job_id=job_id)
        reg["reminders"].pop(job_id, None)
        core.save_registry(reg)
        core.remove_reminder_data(r["rid"])
    return {"ok": True}
