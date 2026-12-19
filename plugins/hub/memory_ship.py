"""Ship this machine's conversations to the memory server (full text; it summarises).

Collects every profile's sessions (including messages Hermes compacted out of context — they stay in
state.db with compacted=1), project-manager chats and Chat-page conversations. Only episodes whose
content changed since the last successful ship are sent; secrets are scrubbed with Hermes's own
egress redactor first. If the server is unreachable nothing is marked shipped, so the next run
retries.

Runs: periodically (Hermes cron --no-agent on the Mac, systemd timer on the server), and in the
background from the hub plugin's session hooks (``--trigger finalize|compaction --session ID``).

  python memory_ship.py [--trigger periodic] [--session ID] [--dry-run] [--limit N]
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from contextlib import closing
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
_agent = Path.home() / ".hermes" / "hermes-agent"
if str(_agent) not in sys.path:
    sys.path.insert(1, str(_agent))
if not (_agent / "venv").is_dir():
    try:
        import hermes_bootstrap  # noqa: F401
    except Exception:
        pass

import hub_core as hc

HUB_DIR = hc.ROOT / "hub"
STATE = HUB_DIR / "ship_state.json"
LOCK = HUB_DIR / "ship.lock"
TOOL_RESULT_CAP = 400
MIN_CHARS = 200            # user+assistant text below this is not worth remembering
HIDDEN_SOURCES = ("tool",)  # Hermes integrations, not conversations

try:
    from agent.redact import redact_for_egress as _redact
except Exception:  # pragma: no cover - fallback when Hermes isn't importable
    _SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,})")

    def _redact(text: str) -> str:
        return _SECRET.sub("[redacted]", text or "")


def config() -> dict[str, Any]:
    cfg = hc._read_json(HUB_DIR / "memory.json", {}) or {}
    tok = HUB_DIR / "memory.token"
    cfg["token"] = tok.read_text().strip() if tok.exists() else ""
    return cfg


def post(cfg: dict[str, Any], path: str, body: dict[str, Any], timeout: float = 60) -> dict[str, Any]:
    req = urllib.request.Request(
        cfg["url"].rstrip("/") + path,
        data=json.dumps(body, ensure_ascii=False).encode(),
        headers={"Authorization": f"Bearer {cfg['token']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


# --- collectors ----------------------------------------------------------------------------


def _project_sessions() -> dict[str, dict[str, Any]]:
    """manager session id -> project chat meta (those sessions ship as the richer project chat)."""
    return {c["session_id"]: c for c in hc._chats_meta().values() if c.get("session_id")}


def _session_episodes(machine: str, only: str | None) -> list[tuple[str, str, Any]]:
    """[(episode_id, signature, loader)] — loader builds the payload only when needed."""
    skip = _project_sessions()
    out = []
    for name, home in hc.profiles():
        db = home / "state.db"
        if not db.is_file():
            continue
        try:
            with closing(hc._ro(db)) as conn:
                q = (
                    "SELECT s.id, s.source, s.title, s.started_at, s.ended_at, s.end_reason, s.parent_session_id, "
                    "count(m.id) AS n, coalesce(max(m.id), 0) AS last, "
                    "coalesce(sum(CASE WHEN m.role IN ('user','assistant') THEN length(m.content) END), 0) AS ua "
                    "FROM sessions s LEFT JOIN messages m ON m.session_id = s.id AND (m.active = 1 OR m.compacted = 1) "
                    "AND m._compressed_summary = 0 AND m.role IN ('user','assistant','tool') "
                    f"WHERE s.source NOT IN ({','.join('?' * len(HIDDEN_SOURCES))})" + (" AND s.id = ?" if only else "") + " GROUP BY s.id"
                )
                rows = conn.execute(q, (*HIDDEN_SOURCES, *([only] if only else []))).fetchall()
        except sqlite3.Error:
            continue
        for r in rows:
            if r["id"] in skip or r["ua"] < MIN_CHARS:
                continue
            kind = "cron" if r["source"] == "cron" else "session"
            eid = f"{machine}:{name}:{kind}:{r['id']}"
            sig = f"{r['n']}:{r['last']}:{1 if r['ended_at'] else 0}"
            out.append((eid, sig, (_load_session, name, db, dict(r), kind, machine)))
    return out


def _load_session(name: str, db: Path, s: dict[str, Any], kind: str, machine: str) -> dict[str, Any]:
    with closing(hc._ro(db)) as conn:
        rows = conn.execute(
            "SELECT role, content, tool_name, tool_calls, timestamp FROM messages WHERE session_id = ? "
            "AND (active = 1 OR compacted = 1) AND _compressed_summary = 0 AND role IN ('user','assistant','tool') ORDER BY id",
            (s["id"],),
        ).fetchall()
    msgs = []
    for m in rows:
        text = m["content"] or ""
        if kind == "cron" and m["role"] == "user" and len(text) > 1500:
            text = text[:1500] + " [… scheduled-job prompt truncated]"  # same prompt every run
        if m["role"] == "tool":
            if not text.strip():
                continue
            flat = re.sub(r"\s+", " ", text)[: TOOL_RESULT_CAP // (2 if kind == "cron" else 1)]
            text = f"[tool {m['tool_name'] or ''} → {flat}]"
        elif m["role"] == "assistant" and m["tool_calls"]:
            try:
                calls = ", ".join((c.get("function") or {}).get("name", "?") for c in json.loads(m["tool_calls"]))
            except (ValueError, TypeError, AttributeError):
                calls = "?"
            text = (text + "\n" if text.strip() else "") + f"[calls {calls}]"
        if text.strip():
            msgs.append({"ts": m["timestamp"], "role": m["role"], "text": _redact(text)})
    return {
        "id": f"{machine}:{name}:{kind}:{s['id']}",
        "machine": machine, "profile": name, "kind": kind, "source": s["source"], "ref": s["id"],
        "title": s["title"] or f"{s['source']} session", "started": s["started_at"], "ended": s["ended_at"] or None,
        "finalized": bool(s["ended_at"] or s["end_reason"]) or s["source"] in ("oneshot", "cron", "subagent", "kanban"),
        "meta": {"parent": s["parent_session_id"], "end_reason": s["end_reason"]},
        "messages": msgs,
    }


def _project_episodes(machine: str) -> list[tuple[str, str, Any]]:
    out = []
    for chat in hc._chats_meta().values():
        path = hc.MC_DATA / "chats" / f"{chat['id']}.jsonl"
        if not path.exists():
            continue
        st = path.stat()
        eid = f"{machine}:{chat.get('manager') or 'manager'}:project:{chat['id']}"
        out.append((eid, f"{st.st_size}:{int(st.st_mtime)}", (_load_project, chat, eid, machine)))
    return out


def _load_project(chat: dict[str, Any], eid: str, machine: str) -> dict[str, Any]:
    msgs = []
    for e in hc._chat_entries(chat["id"]):
        kind = e.get("kind")
        if kind == "tool":
            msgs.append({"ts": float(e.get("ts") or 0), "role": "assistant", "text": f"[calls {e.get('name') or '?'}]"})
            continue
        if kind == "tool_result":
            out = e.get("output")
            flat = re.sub(r"\s+", " ", out if isinstance(out, str) else json.dumps(out, ensure_ascii=False))[:TOOL_RESULT_CAP]
            msgs.append({"ts": float(e.get("ts") or 0), "role": "tool", "text": _redact(f"[tool {e.get('name') or ''} → {flat}]")})
            continue
        if kind not in ("user", "assistant", "event") or not (e.get("text") or "").strip():
            continue
        role = "event" if kind == "event" else (e.get("author") or kind)
        msgs.append({"ts": float(e.get("ts") or 0), "role": role, "text": _redact(e["text"])})
    return {
        "id": eid, "machine": machine, "profile": chat.get("manager") or "manager", "kind": "project", "source": "project-chat",
        "ref": chat.get("project") or chat.get("board"), "title": f"{chat.get('name')} · project chat",
        "project": chat.get("project") or chat.get("board"), "messages": msgs,
        "meta": {"chat_id": chat["id"], "session_id": chat.get("session_id"), "crew": chat.get("crew")},
    }


def _chat_episodes(machine: str) -> list[tuple[str, str, Any]]:
    out = []
    if not hc.CHAT_DIR.is_dir():
        return out
    for f in hc.CHAT_DIR.glob("*.json"):
        st = f.stat()
        eid = f"{machine}:chat:chat:{f.stem}"
        out.append((eid, f"{st.st_size}:{int(st.st_mtime)}", (_load_chat, f, eid, machine)))
    return out


def _load_chat(f: Path, eid: str, machine: str) -> dict[str, Any]:
    conv = hc._read_json(f, {}) or {}
    msgs = [{"ts": hc._ts(m.get("created_at")), "role": m.get("role"), "text": _redact(m.get("content") or "")} for m in conv.get("messages") or [] if (m.get("content") or "").strip()]
    return {"id": eid, "machine": machine, "profile": "chat", "kind": "chat", "source": "chat-page", "ref": conv.get("id") or f.stem, "title": conv.get("title") or "Chat", "messages": msgs}


def _excluded() -> set[str]:
    """Ids listed in ~/.hermes/hub/memory_exclude.txt (session id, chat id or full episode id; # comments)
    are never shipped, and are deleted from the memory server if they were — the "forget this" switch."""
    try:
        lines = (HUB_DIR / "memory_exclude.txt").read_text().splitlines()
    except OSError:
        return set()
    return {ln.split("#", 1)[0].strip() for ln in lines if ln.split("#", 1)[0].strip()}


def _is_excluded(eid: str, excl: set[str]) -> bool:
    return bool(excl) and (eid in excl or eid.rsplit(":", 1)[-1] in excl)


# --- main ------------------------------------------------------------------------------------


def ship(trigger: str = "periodic", only_session: str | None = None, dry_run: bool = False, limit: int | None = None) -> dict[str, Any]:
    cfg = config()
    if not cfg.get("url") or not cfg.get("token"):
        return {"error": f"memory not configured ({HUB_DIR / 'memory.json'} + memory.token)"}
    machine = cfg.get("machine") or os.uname().nodename.split(".")[0]
    HUB_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "w") as lk:
        try:
            fcntl.flock(lk, fcntl.LOCK_EX | (fcntl.LOCK_NB if trigger == "periodic" else 0))
        except BlockingIOError:
            return {"skipped": "another ship is running"}
        state = hc._read_json(STATE, {}) or {}
        cands = _session_episodes(machine, only_session)
        if not only_session:
            cands += _project_episodes(machine) + _chat_episodes(machine)
        excl = _excluded()
        forget = [eid for eid, _, _ in cands if _is_excluded(eid, excl) and state.get(eid) != "forgotten"]
        cands = [c for c in cands if not _is_excluded(c[0], excl)]
        todo = [(eid, sig, ld) for eid, sig, ld in cands if state.get(eid) != sig or trigger in ("finalize", "compaction")]
        if limit:
            todo = todo[:limit]
        if dry_run:
            return {"candidates": len(cands), "changed": len(todo), "sample": [e for e, _, _ in todo[:10]]}
        sent = changed = 0
        batch: list[dict[str, Any]] = []
        sigs: list[tuple[str, str]] = []
        size = 0

        def flush() -> None:
            nonlocal batch, sigs, size, sent, changed
            if not batch:
                return
            res = post(cfg, "/v1/ingest", {"episodes": batch, "trigger": trigger}, timeout=120)
            sent += res.get("ingested", 0)
            changed += res.get("changed_segments", 0)
            for eid, sig in sigs:
                state[eid] = sig
            STATE.write_text(json.dumps(state))
            batch, sigs, size = [], [], 0

        try:
            if forget:
                post(cfg, "/v1/ingest", {"episodes": [], "deleted": forget, "trigger": trigger})
                for eid in forget:
                    state[eid] = "forgotten"
                STATE.write_text(json.dumps(state))
            for eid, sig, (fn, *args) in todo:
                ep = fn(*args)
                if not ep.get("messages"):
                    state[eid] = sig
                    continue
                if trigger in ("finalize", "compaction"):
                    ep["finalized"] = True
                n = sum(len(m["text"]) for m in ep["messages"])
                if size + n > 3_000_000:
                    flush()
                batch.append(ep)
                sigs.append((eid, sig))
                size += n
            flush()
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            return {"error": f"memory server unreachable: {exc}", "sent": sent}
        return {"machine": machine, "candidates": len(cands), "sent": sent, "changed_segments": changed}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--trigger", default="periodic", choices=["periodic", "turn", "finalize", "compaction", "manual"])
    ap.add_argument("--session")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--limit", type=int)
    ap.add_argument("--quiet", action="store_true", help="print nothing on success (cron: empty stdout = silent)")
    a = ap.parse_args()
    res = ship(a.trigger, a.session, a.dry_run, a.limit)
    if "error" in res or not a.quiet:
        print(json.dumps(res))
    return 1 if "error" in res else 0


if __name__ == "__main__":
    raise SystemExit(main())
