"""Inbox plugin backend, mounted at /api/plugins/inbox/.

Serves the triage digest written by the daily cron job and performs the few
mail actions the Email page offers. Every handler is a plain ``def`` so the
blocking Gmail / LLM calls run in FastAPI's worker threads, never on the
gateway's event loop.

Never deletes mail. ``POST /items/{id}/send`` is the only path that sends,
and it requires ``{"confirm": true}`` from the page's confirm dialog.
"""

from __future__ import annotations

import subprocess
import sys
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

_PLUGIN_ROOT = Path(__file__).resolve().parent.parent
if str(_PLUGIN_ROOT) not in sys.path:
    sys.path.insert(0, str(_PLUGIN_ROOT))

import inbox_core as core

router = APIRouter()
_state_lock = threading.Lock()


class DraftBody(BaseModel):
    body: str


class RegenerateBody(BaseModel):
    instruction: str = ""
    current: str | None = None


class SendBody(BaseModel):
    confirm: bool = False


# ---------------------------------------------------------------- helpers


def _job_id() -> str | None:
    return core.load_config().get("cron_job_id")


def _job_status() -> dict[str, Any] | None:
    job_id = _job_id()
    if not job_id:
        return None
    try:
        from cron.jobs import list_jobs

        job = next((j for j in list_jobs(include_disabled=True) if j.get("id") == job_id), None)
    except Exception as exc:  # noqa: BLE001 - status is best-effort; the page still renders the digest
        return {"id": job_id, "error": str(exc)}
    if job is None:
        return {"id": job_id, "missing": True}
    live = job.get("live_execution") or job.get("running_execution")
    return {
        "id": job_id,
        "name": job.get("name"),
        "schedule": job.get("schedule_display") or (job.get("schedule") or {}).get("display"),
        "enabled": job.get("enabled", True),
        "state": job.get("state"),
        "last_run_at": job.get("last_run_at"),
        "last_status": job.get("last_status"),
        "last_error": job.get("last_error"),
        "next_run_at": job.get("next_run_at"),
        "running": bool(live) or job.get("state") == "running",
    }


def _digest_items() -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    digest = core.read_json(core.DIGEST_PATH, None)
    if not digest:
        raise HTTPException(status_code=404, detail="No digest yet. Run triage first.")
    return digest, {it["id"]: it for it in digest.get("items", [])}


def _item(msg_id: str) -> dict[str, Any]:
    _, items = _digest_items()
    item = items.get(msg_id)
    if item is None:
        raise HTTPException(status_code=404, detail="That email is not in today's digest.")
    return item


def _draft_id(item: dict[str, Any]) -> str | None:
    override = core.load_state().get(item["id"], {}).get("draft_id")
    return override or (item.get("draft") or {}).get("id")


def _set_state(msg_id: str, **fields: Any) -> dict[str, Any]:
    with _state_lock:
        return core.update_state(msg_id, **fields)


def _gmail_error(exc: Exception) -> HTTPException:
    text = str(exc)
    if "invalid_grant" in text or "Token is invalid" in text or "401" in text:
        return HTTPException(status_code=502, detail="Gmail authorization expired. Re-run the google-workspace setup.")
    return HTTPException(status_code=502, detail=f"Gmail request failed: {text[:300]}")


# ---------------------------------------------------------------- routes


@router.get("/digest")
def get_digest() -> dict[str, Any]:
    digest = core.read_json(core.DIGEST_PATH, None)
    state = core.load_state()
    if digest:
        for item in digest.get("items", []):
            item["state"] = state.get(item["id"], {})
    return {"digest": digest, "job": _job_status()}


@router.get("/status")
def get_status() -> dict[str, Any]:
    digest = core.read_json(core.DIGEST_PATH, None)
    return {"job": _job_status(), "generated_at": (digest or {}).get("generated_at")}


@router.post("/run")
def run_triage() -> dict[str, Any]:
    """Start the cron job now. `hermes cron run` executes the whole job (2-5 min), so detach it."""
    job_id = _job_id()
    if not job_id:
        raise HTTPException(status_code=409, detail="No triage cron job is configured (data/config.json).")
    status = _job_status() or {}
    if status.get("running"):
        return {"ok": True, "already_running": True, "job": status}
    core.DATA_DIR.mkdir(parents=True, exist_ok=True)
    with (core.DATA_DIR / "run.log").open("ab") as log:
        subprocess.Popen(
            ["hermes", "cron", "run", job_id],
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
    return {"ok": True, "started_at": core.now_iso(), "job": status}


@router.get("/items/{msg_id}")
def get_item(msg_id: str) -> dict[str, Any]:
    item = _item(msg_id)
    try:
        thread = core.thread_view(item["thread_id"])
        draft_id = _draft_id(item)
        draft = core.get_draft(draft_id) if draft_id else None
    except HTTPException:
        raise
    except Exception as exc:
        raise _gmail_error(exc) from exc
    if draft is not None:
        draft["body"] = core.strip_quoted(draft["body"])
    return {"item": {**item, "state": core.load_state().get(msg_id, {})}, "thread": thread, "draft": draft}


@router.put("/items/{msg_id}/draft")
def save_draft(msg_id: str, payload: DraftBody) -> dict[str, Any]:
    item = _item(msg_id)
    body = payload.body.strip()
    if not body:
        raise HTTPException(status_code=422, detail="Draft is empty.")
    try:
        draft_id = core.save_draft(_draft_id(item), item["thread_id"], body)
    except Exception as exc:
        raise _gmail_error(exc) from exc
    state = _set_state(msg_id, draft_id=draft_id, draft_edited=True, draft_saved_at=core.now_iso())
    return {"ok": True, "draft_id": draft_id, "state": state}


@router.post("/items/{msg_id}/regenerate")
def regenerate(msg_id: str, payload: RegenerateBody) -> dict[str, Any]:
    from agent.auxiliary_client import call_llm

    item = _item(msg_id)
    digest, _ = _digest_items()
    try:
        thread = core.thread_view(item["thread_id"], per_message_limit=4000)
    except Exception as exc:
        raise _gmail_error(exc) from exc
    own = core.portal_settings()
    name = str(own.get("owner_name") or "").strip()
    pronouns = [w.strip().lower() for w in str(own.get("owner_pronouns") or "").split("/")]
    their = pronouns[2] if len(pronouns) == 3 and pronouns[2] else "their"
    who = str(own.get("owner_full_name") or "").strip() or name or "the user"
    if str(own.get("owner_bio") or "").strip():
        who += f" ({str(own['owner_bio']).strip()})"
    me = f"{name} (me)" if name else "Me"
    transcript = "\n\n".join(
        f"--- {m['date'][:16]} {me if m['from_me'] else m['from_name'] + ' <' + m['from_email'] + '>'}\n"
        f"{m['body']}"
        for m in thread["messages"]
    )
    voice = digest.get("voice_notes") or "Match the register of the thread; concise, warm, direct."
    current = payload.current if payload.current is not None else (item.get("draft") or {}).get("body", "")
    instruction = payload.instruction.strip() or "Write a better reply."
    system = (
        f"You draft email replies for {who}. Output ONLY the reply body as plain text: "
        "no subject line, no quoted history, no commentary. Answer every question the sender asked. Never invent "
        f"facts, dates, or commitments; put [brackets] around anything {name or 'the user'} must fill in. "
        f"Voice notes from {their} sent mail: {voice}"
    )
    user = (
        f"Subject: {thread['subject']}\n\nThread (oldest first):\n{transcript}\n\n"
        f"Current draft:\n{current or '(none)'}\n\nInstruction: {instruction}"
    )
    try:
        resp = call_llm(
            task=None,
            messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
            max_tokens=900,
            timeout=120,
        )
        body = (resp.choices[0].message.content or "").strip()
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Model call failed: {str(exc)[:300]}") from exc
    if not body:
        raise HTTPException(status_code=502, detail="The model returned an empty draft.")
    try:
        draft_id = core.save_draft(_draft_id(item), item["thread_id"], body)
    except Exception as exc:
        raise _gmail_error(exc) from exc
    state = _set_state(msg_id, draft_id=draft_id, draft_edited=True, draft_saved_at=core.now_iso())
    return {"ok": True, "draft_id": draft_id, "body": body, "state": state}


@router.post("/items/{msg_id}/send")
def send(msg_id: str, payload: SendBody) -> dict[str, Any]:
    if not payload.confirm:
        raise HTTPException(status_code=400, detail="Sending requires explicit confirmation.")
    item = _item(msg_id)
    if core.load_state().get(msg_id, {}).get("sent_at"):
        raise HTTPException(status_code=409, detail="This reply was already sent.")
    draft_id = _draft_id(item)
    try:
        if not draft_id or core.get_draft(draft_id) is None:
            raise HTTPException(status_code=409, detail="No Gmail draft to send. Save the draft first.")
        result = core.send_draft(draft_id)
    except HTTPException:
        raise
    except Exception as exc:
        raise _gmail_error(exc) from exc
    state = _set_state(msg_id, sent_at=core.now_iso(), sent_message_id=result.get("id"))
    return {"ok": True, "state": state}


@router.post("/items/{msg_id}/archive")
def archive(msg_id: str) -> dict[str, Any]:
    item = _item(msg_id)
    try:
        core.archive_thread(item["thread_id"])
    except Exception as exc:
        raise _gmail_error(exc) from exc
    return {"ok": True, "state": _set_state(msg_id, archived_at=core.now_iso())}


@router.post("/items/{msg_id}/unarchive")
def unarchive(msg_id: str) -> dict[str, Any]:
    item = _item(msg_id)
    try:
        core.unarchive_thread(item["thread_id"])
    except Exception as exc:
        raise _gmail_error(exc) from exc
    return {"ok": True, "state": _set_state(msg_id, archived_at=None)}


@router.post("/items/{msg_id}/read")
def mark_read(msg_id: str) -> dict[str, Any]:
    item = _item(msg_id)
    try:
        core.mark_thread_read(item["thread_id"])
    except Exception as exc:
        raise _gmail_error(exc) from exc
    return {"ok": True, "state": _set_state(msg_id, read_at=core.now_iso())}
