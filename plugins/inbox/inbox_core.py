"""Shared Gmail + digest logic for the Inbox plugin.

Used by three callers: the cron pre-run script (collect), the triage agent's
CLI (``bin/inbox_tool.py``: thread / voice / commit), and the dashboard
backend (``dashboard/plugin_api.py``). Gmail access goes through the
google-workspace skill's ``google_api.build_service`` so OAuth refresh and
scopes stay owned by that skill.

Safety contract: nothing here deletes mail. ``send_draft`` is the only call
that sends, and only the dashboard's explicit Send action reaches it.
"""

from __future__ import annotations

import base64
import contextlib
import datetime as dt
import email.utils
import html
import json
import os
import re
import sys
import tempfile
import threading
from collections.abc import Iterator
from email.message import EmailMessage
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

HERMES_HOME = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
if HERMES_HOME.parent.name == "profiles":
    HERMES_HOME = HERMES_HOME.parent.parent
PLUGIN_DIR = Path(__file__).resolve().parent
DATA_DIR = PLUGIN_DIR / "data"
DIGEST_PATH = DATA_DIR / "digest.json"
BATCH_PATH = DATA_DIR / "batch.json"
STATE_PATH = DATA_DIR / "state.json"
CONFIG_PATH = DATA_DIR / "config.json"
GWS_SCRIPTS = HERMES_HOME / "skills" / "productivity" / "google-workspace" / "scripts"

TZ = ZoneInfo("America/Los_Angeles")
LABELS = ("urgent", "needs_reply", "fyi", "low")
DEFAULT_QUERY = "in:inbox newer_than:1d"
MAX_THREADS = 100

_local = threading.local()


# ---------------------------------------------------------------- files


def portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    try:
        import hermes_yaml as yaml

        data = yaml.safe_load((HERMES_HOME / "portal.yaml").read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001 - a missing or broken settings file means "no settings"
        return {}
    return data if isinstance(data, dict) else {}


def now_iso() -> str:
    return dt.datetime.now(TZ).isoformat(timespec="seconds")


def read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path: Path, data: Any) -> None:
    """Atomic write so the dashboard never reads a half-written digest."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise


def load_state() -> dict[str, Any]:
    return read_json(STATE_PATH, {})


def update_state(msg_id: str, **fields: Any) -> dict[str, Any]:
    state = load_state()
    entry = state.setdefault(msg_id, {})
    entry.update(fields)
    write_json(STATE_PATH, state)
    return entry


def load_config() -> dict[str, Any]:
    return read_json(CONFIG_PATH, {})


# ---------------------------------------------------------------- gmail


def gmail() -> Any:
    """One Gmail client per thread: googleapiclient's httplib2 transport is not thread-safe."""
    svc = getattr(_local, "service", None)
    if svc is None:
        if str(GWS_SCRIPTS) not in sys.path:
            sys.path.insert(0, str(GWS_SCRIPTS))
        from google_api import build_service  # type: ignore[import-not-found]

        svc = _local.service = build_service("gmail", "v1")
    return svc


def my_address() -> str:
    cfg = load_config()
    if cfg.get("account"):
        return str(cfg["account"])
    return str(gmail().users().getProfile(userId="me").execute(num_retries=4)["emailAddress"])


def _walk(part: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield part
    for child in part.get("parts") or []:
        yield from _walk(child)


def _b64(data: str) -> str:
    return base64.urlsafe_b64decode(data.encode()).decode("utf-8", "replace")


def clean(s: str) -> str:
    s = re.sub(r"[\u034f\u200b-\u200f\u2007\u2060\ufeff\u00ad\u00a0]+", " ", html.unescape(s or ""))
    return re.sub(r"\s+", " ", s).strip()


def html_to_text(s: str) -> str:
    s = re.sub(r"(?is)<(script|style|head)[^>]*>.*?</\1>", " ", s)
    s = re.sub(r"(?i)<br\s*/?>|</p>|</div>|</tr>|</li>|</h\d>", "\n", s)
    s = re.sub(r"<[^>]+>", " ", s)
    return html.unescape(s)


def body_text(msg: dict[str, Any]) -> str:
    plain: list[str] = []
    rich: list[str] = []
    for part in _walk(msg.get("payload", {})):
        data = part.get("body", {}).get("data")
        mime = part.get("mimeType", "")
        if not data or part.get("filename"):
            continue
        if mime == "text/plain":
            plain.append(_b64(data))
        elif mime == "text/html":
            rich.append(html_to_text(_b64(data)))
    text = "\n".join(plain) if plain else "\n".join(rich)
    text = text or msg.get("snippet", "")
    text = re.sub(r"[\u200b-\u200f\u034f\ufeff\u00ad]+", "", text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def strip_quoted(text: str) -> str:
    """Drop the quoted history under 'On <date>, <x> wrote:' so threads read cleanly."""
    m = re.search(r"\n(On .{5,200}? wrote:|-----Original Message-----|From: .+\nSent: )", text, re.DOTALL)
    if m:
        text = text[: m.start()]
    lines = [ln for ln in text.split("\n") if not ln.startswith(">")]
    return "\n".join(lines).strip()


def headers(msg: dict[str, Any]) -> dict[str, str]:
    return {h["name"].lower(): h["value"] for h in msg.get("payload", {}).get("headers", [])}


def parse_addr(value: str) -> tuple[str, str]:
    name, addr = email.utils.parseaddr(value or "")
    return name.strip().strip('"'), addr.lower()


def msg_time(msg: dict[str, Any]) -> str:
    ms = int(msg.get("internalDate") or 0)
    return dt.datetime.fromtimestamp(ms / 1000, TZ).isoformat(timespec="seconds")


def attachments(msg: dict[str, Any]) -> list[str]:
    return [p["filename"] for p in _walk(msg.get("payload", {})) if p.get("filename")]


def message_view(msg: dict[str, Any], me: str, *, limit: int | None = None) -> dict[str, Any]:
    h = headers(msg)
    name, addr = parse_addr(h.get("from", ""))
    text = strip_quoted(body_text(msg))
    if limit and len(text) > limit:
        text = text[:limit].rstrip() + " …"
    return {
        "id": msg["id"],
        "from_name": name or addr,
        "from_email": addr,
        "to": h.get("to", ""),
        "cc": h.get("cc", ""),
        "date": msg_time(msg),
        "from_me": addr == me.lower(),
        "body": text,
        "attachments": attachments(msg),
        "unread": "UNREAD" in msg.get("labelIds", []),
    }


def get_thread(thread_id: str) -> dict[str, Any]:
    return gmail().users().threads().get(userId="me", id=thread_id, format="full").execute(num_retries=4)


def thread_view(thread_id: str, *, per_message_limit: int | None = None) -> dict[str, Any]:
    me = my_address()
    thread = get_thread(thread_id)
    msgs = [m for m in thread.get("messages", []) if "DRAFT" not in m.get("labelIds", [])]
    subject = headers(msgs[0]).get("subject", "(no subject)") if msgs else ""
    return {
        "thread_id": thread_id,
        "subject": subject,
        "messages": [message_view(m, me, limit=per_message_limit) for m in msgs],
    }


def _reply_language_line() -> str:
    """'' for English; an instruction line when display.language is Chinese.

    Meant for the collect printout the triage agent reads (the cron job's own prompt is fixed at creation).
    """
    try:
        import hermes_yaml as yaml
    except ImportError:
        return ""
    try:
        config = yaml.safe_load((HERMES_HOME / "config.yaml").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, yaml.YAMLError):
        return ""
    display = config.get("display") if isinstance(config, dict) else None
    language = str(display.get("language") or "") if isinstance(display, dict) else ""
    if not language.strip().lower().startswith(("zh", "chinese")):
        return ""
    return (
        "\n\nLanguage: write the digest `summary` and every `reason` and `action` in Simplified Chinese "
        "(简体中文). Keep `label` values, ids and `voice_notes` in English, and write each reply `draft` in "
        "the language of its email thread."
    )


def collect(query: str = DEFAULT_QUERY, max_threads: int = MAX_THREADS) -> dict[str, Any]:
    """Fetch one compact record per inbox thread in the window; write batch.json."""
    svc = gmail()
    me = my_address()
    listing = svc.users().threads().list(userId="me", q=query, maxResults=max_threads).execute(num_retries=4)
    refs = listing.get("threads", [])
    items: list[dict[str, Any]] = []
    for ref in refs:
        thread = (
            svc.users()
            .threads()
            .get(
                userId="me",
                id=ref["id"],
                format="metadata",
                metadataHeaders=["From", "To", "Cc", "Subject", "Date", "List-Unsubscribe", "Precedence"],
            )
            .execute(num_retries=4)
        )
        msgs = [m for m in thread.get("messages", []) if "DRAFT" not in m.get("labelIds", [])]
        if not msgs:
            continue
        inbound = [m for m in msgs if parse_addr(headers(m).get("from", ""))[1] != me.lower()]
        anchor = inbound[-1] if inbound else msgs[-1]
        last = msgs[-1]
        h = headers(anchor)
        name, addr = parse_addr(h.get("from", ""))
        labels = sorted({lbl for m in msgs for lbl in m.get("labelIds", [])})
        items.append(
            {
                "id": anchor["id"],
                "thread_id": thread["id"],
                "from_name": name or addr,
                "from_email": addr,
                "to": h.get("to", ""),
                "cc": h.get("cc", ""),
                "subject": h.get("subject", "(no subject)"),
                "snippet": clean(anchor.get("snippet", "")),
                "received": msg_time(anchor),
                "message_count": len(msgs),
                "last_from_me": parse_addr(headers(last).get("from", ""))[1] == me.lower(),
                "unread": any("UNREAD" in m.get("labelIds", []) for m in msgs),
                "bulk": bool(h.get("list-unsubscribe")) or h.get("precedence", "").lower() in ("bulk", "list"),
                "gmail_labels": labels,
            }
        )
    batch = {
        "collected_at": now_iso(),
        "account": me,
        "query": query,
        "scanned": len(items),
        "truncated": bool(listing.get("nextPageToken")),
        "items": items,
    }
    write_json(BATCH_PATH, batch)
    return batch


def sent_samples(n: int = 25, lines: int = 25) -> list[dict[str, str]]:
    svc = gmail()
    me = my_address()
    listing = (
        svc.users()
        .messages()
        .list(userId="me", q="in:sent -in:chats newer_than:120d", maxResults=n)
        .execute(num_retries=4)
    )
    out: list[dict[str, str]] = []
    for ref in listing.get("messages", []):
        msg = svc.users().messages().get(userId="me", id=ref["id"], format="full").execute(num_retries=4)
        v = message_view(msg, me)
        body = "\n".join(v["body"].split("\n")[:lines])
        out.append({"to": v["to"], "subject": headers(msg).get("subject", ""), "body": body})
    return out


# ---------------------------------------------------------------- drafts


def _reply_message(thread_id: str, body: str) -> dict[str, Any]:
    me = my_address()
    thread = get_thread(thread_id)
    msgs = [m for m in thread.get("messages", []) if "DRAFT" not in m.get("labelIds", [])]
    inbound = [m for m in msgs if parse_addr(headers(m).get("from", ""))[1] != me.lower()]
    anchor = (inbound or msgs)[-1]
    h = headers(anchor)
    subject = h.get("subject", "")
    if not re.match(r"(?i)^re:", subject):
        subject = f"Re: {subject}"
    mime = EmailMessage()
    mime["To"] = h.get("reply-to") or h.get("from", "")
    mime["From"] = me
    mime["Subject"] = subject
    if h.get("message-id"):
        mime["In-Reply-To"] = h["message-id"]
        mime["References"] = f"{h.get('references', '')} {h['message-id']}".strip()
    mime.set_content(body)
    raw = base64.urlsafe_b64encode(mime.as_bytes()).decode()
    return {"raw": raw, "threadId": thread_id}


def create_draft(thread_id: str, body: str) -> str:
    res = (
        gmail()
        .users()
        .drafts()
        .create(userId="me", body={"message": _reply_message(thread_id, body)})
        .execute(num_retries=4)
    )
    return str(res["id"])


def update_draft(draft_id: str, thread_id: str, body: str) -> str:
    res = (
        gmail()
        .users()
        .drafts()
        .update(
            userId="me",
            id=draft_id,
            body={"id": draft_id, "message": _reply_message(thread_id, body)},
        )
        .execute(num_retries=4)
    )
    return str(res["id"])


def get_draft(draft_id: str) -> dict[str, Any] | None:
    from googleapiclient.errors import HttpError

    try:
        d = gmail().users().drafts().get(userId="me", id=draft_id, format="full").execute(num_retries=4)
    except HttpError as exc:
        if exc.resp.status == 404:  # sent or discarded in Gmail
            return None
        raise
    msg = d.get("message", {})
    h = headers(msg)
    return {"id": d["id"], "to": h.get("to", ""), "subject": h.get("subject", ""), "body": body_text(msg)}


def save_draft(draft_id: str | None, thread_id: str, body: str) -> str:
    """Update the draft if it still exists in Gmail, otherwise create a fresh one."""
    if draft_id and get_draft(draft_id) is not None:
        return update_draft(draft_id, thread_id, body)
    return create_draft(thread_id, body)


def send_draft(draft_id: str) -> dict[str, Any]:
    res = gmail().users().drafts().send(userId="me", body={"id": draft_id}).execute(num_retries=4)
    return {"id": res.get("id"), "thread_id": res.get("threadId")}


def modify(msg_id: str, *, add: list[str] | None = None, remove: list[str] | None = None) -> None:
    gmail().users().messages().modify(
        userId="me",
        id=msg_id,
        body={"addLabelIds": add or [], "removeLabelIds": remove or []},
    ).execute(num_retries=4)


def archive_thread(thread_id: str) -> None:
    gmail().users().threads().modify(userId="me", id=thread_id, body={"removeLabelIds": ["INBOX"]}).execute(
        num_retries=4
    )


def unarchive_thread(thread_id: str) -> None:
    gmail().users().threads().modify(userId="me", id=thread_id, body={"addLabelIds": ["INBOX"]}).execute(num_retries=4)


def mark_thread_read(thread_id: str) -> None:
    gmail().users().threads().modify(userId="me", id=thread_id, body={"removeLabelIds": ["UNREAD"]}).execute(
        num_retries=4
    )


# ---------------------------------------------------------------- digest


def commit(decisions: dict[str, Any]) -> dict[str, Any]:
    """Merge the agent's per-thread decisions with batch.json, create/update Gmail drafts, write digest.json.

    ``decisions`` = {"summary": str, "voice_notes": str,
                     "items": [{"id", "label", "reason", "action"?, "draft"?}]}
    Facts (sender, subject, dates) always come from batch.json, never from the model.
    """
    batch = read_json(BATCH_PATH, None)
    if not batch:
        raise RuntimeError("batch.json missing: run collect first")
    by_id = {it["id"]: it for it in batch["items"]}
    by_thread = {it["thread_id"]: it for it in batch["items"]}
    previous = read_json(DIGEST_PATH, {})
    state = load_state()
    prev_drafts: dict[str, dict[str, Any]] = {}
    for it in previous.get("items", []):
        own = state.get(it["id"], {}).get("draft_id")
        if it.get("draft") or own:
            prev_drafts[it["thread_id"]] = {
                **(it.get("draft") or {"body": ""}),
                "id": own or it["draft"]["id"],
                "for_id": it["id"],
            }

    decided: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    for d in decisions.get("items", []):
        key = d.get("id") or ""
        src = by_id.get(key) or by_thread.get(d.get("thread_id") or key)
        if src is None:
            errors.append(f"unknown id {key!r}")
            continue
        label = d.get("label", "fyi")
        if label not in LABELS:
            label = {"reply": "needs_reply", "needs-reply": "needs_reply", "reference": "fyi"}.get(label, "fyi")
        decided[src["id"]] = {
            "label": label,
            "reason": str(d.get("reason", "")).strip(),
            "action": str(d.get("action", "") or "").strip(),
            "draft": str(d.get("draft", "") or "").strip(),
        }

    items: list[dict[str, Any]] = []
    for src in batch["items"]:
        dec = decided.get(src["id"]) or {
            "label": "low" if src["bulk"] else "fyi",
            "reason": "Not classified by the triage run.",
            "action": "",
            "draft": "",
        }
        item = {**src, "label": dec["label"], "reason": dec["reason"], "action": dec["action"], "draft": None}
        prior = prev_drafts.get(src["thread_id"])
        if prior:
            prior_state = state.get(prior.get("for_id", ""), {})
            prior = {**prior, "id": prior_state.get("draft_id") or prior["id"]}
            if prior_state.get("sent_at"):
                prior = None  # that draft became a sent message; a new reply needs a new draft
        edited = bool(prior and state.get(prior.get("for_id", ""), {}).get("draft_edited"))
        try:
            if prior and edited and get_draft(prior["id"]) is not None:
                item["draft"] = prior  # user already edited it; never overwrite their words
            elif dec["draft"]:
                draft_id = save_draft(prior["id"] if prior else None, src["thread_id"], dec["draft"])
                item["draft"] = {"id": draft_id, "body": dec["draft"], "for_id": src["id"], "created_at": now_iso()}
        except Exception as exc:  # noqa: BLE001 - one failed draft must not lose the whole digest
            errors.append(f"draft for {src['id']}: {exc}")
        items.append(item)

    order = {lbl: i for i, lbl in enumerate(LABELS)}
    items.sort(key=lambda it: it["received"], reverse=True)
    items.sort(key=lambda it: order[it["label"]])
    counts = {lbl: sum(1 for it in items if it["label"] == lbl) for lbl in LABELS}
    digest = {
        "version": 1,
        "generated_at": now_iso(),
        "account": batch["account"],
        "query": batch["query"],
        "summary": str(decisions.get("summary", "")).strip(),
        "voice_notes": str(decisions.get("voice_notes", "")).strip(),
        "coverage": {
            "scanned": batch["scanned"],
            "truncated": batch["truncated"],
            "classified": len(decided),
            "errors": errors,
        },
        "counts": counts,
        "items": items,
    }
    write_json(DIGEST_PATH, digest)
    return digest
