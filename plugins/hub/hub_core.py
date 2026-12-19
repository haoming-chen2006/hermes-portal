"""Hermes hub: one read-only view over everything the owner's Hermes agents know.

Every agent profile has its own sessions and cron jobs, and the plugins keep their own stores, so
no single agent could see the whole picture. This module reads all of them in place (never
writes) and answers: overview, search, recent, read, schedule, email, paper, projects, artifacts.

Used three ways: the ``hub`` tool (registered in __init__.py), the ``hub`` CLI (bin/hub) and the
``hermes-hub`` skill. Output is plain JSON-able dicts.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Any


def _root() -> Path:
    try:
        from hermes_constants import get_default_hermes_root

        return Path(get_default_hermes_root())
    except Exception:
        return Path(os.environ.get("HERMES_ROOT", Path.home() / ".hermes"))


ROOT = _root()


def portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    try:
        try:
            import hermes_yaml as yaml
        except ImportError:
            import yaml
        data = yaml.safe_load((ROOT / "portal.yaml").read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001 - a missing or broken settings file means "no settings"
        return {}
    return data if isinstance(data, dict) else {}


SETTINGS = portal_settings()
OWNER = str(SETTINGS.get("owner_name") or "").strip()
PLUGINS = ROOT / "plugins"
CHAT_DIR = PLUGINS / "chat" / "data" / "conversations"
MC_DATA = PLUGINS / "mission-control" / "data"
INBOX_DIGEST = PLUGINS / "inbox" / "data" / "digest.json"
REMINDERS_FILE = PLUGINS / "reminders" / "data" / "reminders.json"
KANBAN_BOARDS = ROOT / "kanban" / "boards"
PAPER_NOTES = Path(os.environ.get("PAPER_NOTES", Path.home() / "paper-notes" / "content" / "notes"))
PAPER_SITE = os.environ.get("PAPER_SITE") or str(SETTINGS.get("paper_site") or "")

SOURCES = ("sessions", "chat", "projects", "cards", "email", "paper", "reminders", "reports")
TEXT_CAP = 8_000
SNIPPET = 220


# --- helpers -----------------------------------------------------------------------


def _ts(value: Any) -> float:
    if value is None or value == "":
        return 0.0
    if isinstance(value, (int, float)):
        return float(value) / (1000 if value > 1e12 else 1)
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _when(ts: float) -> str:
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else ""


def _clip(text: str | None, cap: int = TEXT_CAP) -> str:
    text = text or ""
    return text if len(text) <= cap else text[:cap] + f"\n… [{len(text) - cap} more chars; narrow the read]"


def _tail(text: str, cap: int = 6000) -> str:
    return text if len(text) <= cap else f"[… {len(text) - cap} earlier chars omitted; search for specifics]\n" + text[-cap:]


def _snippet(text: str | None, terms: list[str]) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    if not text:
        return ""
    low = text.lower()
    pos = min((p for p in (low.find(t) for t in terms) if p >= 0), default=0)
    start = max(0, pos - SNIPPET // 3)
    out = text[start : start + SNIPPET]
    return ("…" if start else "") + out + ("…" if start + SNIPPET < len(text) else "")


def _terms(query: str) -> list[str]:
    return [t for t in re.findall(r"[\w@.+-]+", (query or "").lower()) if len(t) > 1]


def _matches(text: str, terms: list[str]) -> bool:
    low = (text or "").lower()
    return all(t in low for t in terms)


def _ro(db: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    return conn


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def profiles() -> list[tuple[str, Path]]:
    out = [("default", ROOT)]
    pdir = ROOT / "profiles"
    if pdir.is_dir():
        for p in sorted(pdir.iterdir()):
            if p.is_dir() and (p / "config.yaml").exists():
                out.append((p.name, p))
    return out


def _profile_home(name: str | None) -> Path:
    if not name or name == "default":
        return ROOT
    if not re.fullmatch(r"[A-Za-z0-9_.-]+", name):
        raise ValueError(f"bad profile name {name!r}")
    return ROOT / "profiles" / name


def _boards() -> list[tuple[str, Path]]:
    if not KANBAN_BOARDS.is_dir():
        return []
    return [(b.name, b / "kanban.db") for b in sorted(KANBAN_BOARDS.iterdir()) if (b / "kanban.db").is_file()]


def _projects_meta() -> dict[str, dict[str, Any]]:
    data = _read_json(MC_DATA / "workspaces.json", {})
    return data if isinstance(data, dict) else {}


def _chats_meta() -> dict[str, dict[str, Any]]:
    data = _read_json(MC_DATA / "chats.json", {})
    return data if isinstance(data, dict) else {}


def _chat_entries(chat_id: str) -> list[dict[str, Any]]:
    out = []
    try:
        for line in (MC_DATA / "chats" / f"{chat_id}.jsonl").read_text(encoding="utf-8").splitlines():
            try:
                out.append(json.loads(line))
            except ValueError:
                pass
    except OSError:
        pass
    return out


def _conversations() -> Iterator[dict[str, Any]]:
    if CHAT_DIR.is_dir():
        for f in CHAT_DIR.glob("*.json"):
            conv = _read_json(f, None)
            if isinstance(conv, dict):
                yield conv


def _paper_notes() -> Iterator[dict[str, Any]]:
    if not PAPER_NOTES.is_dir():
        return
    yield from _paper_notes_from(sorted(PAPER_NOTES.glob("*.md")))


def _paper_notes_from(files: list[Path]) -> Iterator[dict[str, Any]]:
    for f in files:
        try:
            text = f.read_text(encoding="utf-8")
        except OSError:
            continue
        meta: dict[str, Any] = {"id": f.stem, "body": text}
        m = re.match(r"^---\n(.*?)\n---\n?(.*)$", text, re.DOTALL)
        if m:
            for key in ("title", "year", "venue", "url", "chapter", "tldr", "read", "updated"):
                km = re.search(rf"^{key}:\s*(.+)$", m.group(1), re.MULTILINE)
                if km:
                    meta[key] = km.group(1).strip().strip('"')
            tags = re.search(r"^tags:\n((?:\s+-\s.*\n?)+)", m.group(1), re.MULTILINE)
            meta["tags"] = re.findall(r"-\s*(.+)", tags.group(1)) if tags else []
        meta["mtime"] = f.stat().st_mtime
        yield meta


def _cron_jobs() -> list[dict[str, Any]]:
    jobs = []
    for name, home in profiles():
        data = _read_json(home / "cron" / "jobs.json", [])
        for j in data.get("jobs", []) if isinstance(data, dict) else data:
            if isinstance(j, dict):
                jobs.append({**j, "_profile": name, "_home": str(home)})
    return jobs


def _reports(job: dict[str, Any]) -> list[Path]:
    out = Path(job["_home"]) / "cron" / "output" / job["id"]
    if not out.is_dir():
        return []
    return sorted(out.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)


def _open_hint(source: str, ident: str, profile: str | None = None) -> str:
    extra = f' profile="{profile}"' if profile and profile != "default" else ""
    return f'hub action="read" source="{source}" id="{ident}"{extra}'


# --- read --------------------------------------------------------------------------


def _read_session(ident: str, profile: str | None) -> dict[str, Any]:
    candidates = [(profile or "default", _profile_home(profile))] if profile else profiles()
    for name, home in candidates:
        db = home / "state.db"
        if not db.is_file():
            continue
        with closing(_ro(db)) as conn:
            s = conn.execute(
                "SELECT id, title, source, started_at, ended_at, model, input_tokens, output_tokens "
                "FROM sessions WHERE id = ?",
                (ident,),
            ).fetchone()
            if not s:
                continue
            msgs = conn.execute(
                "SELECT role, content, tool_name, tool_calls, timestamp FROM messages "
                "WHERE session_id = ? AND active = 1 ORDER BY id",
                (ident,),
            ).fetchall()
        lines = []
        for m in msgs:
            if m["role"] == "tool":
                lines.append(f"[tool {m['tool_name']} result] {_clip(m['content'], 600)}")
            elif m["role"] == "assistant" and m["tool_calls"] and not m["content"]:
                try:
                    calls = ", ".join((c.get("function") or {}).get("name", "?") for c in json.loads(m["tool_calls"]))
                except (ValueError, TypeError, AttributeError):
                    calls = "?"
                lines.append(f"[assistant calls {calls}]")
            elif m["content"]:
                lines.append(f"## {m['role']} · {_when(m['timestamp'] or 0)}\n{m['content']}")
        return {
            "source": "sessions",
            "profile": name,
            "id": ident,
            "title": s["title"],
            "kind": s["source"],
            "started": _when(s["started_at"] or 0),
            "transcript": _tail("\n\n".join(lines)),
        }
    return {"error": f"session {ident} not found"}


def _read_chat(ident: str) -> dict[str, Any]:
    for conv in _conversations():
        if conv.get("id") == ident:
            body = "\n\n".join(f"## {m.get('role')} · {m.get('created_at', '')[:16]}\n{m.get('content', '')}" for m in conv.get("messages") or [])
            return {"source": "chat", "id": ident, "title": conv.get("title"), "transcript": _tail(body)}
    return {"error": f"chat {ident} not found"}


def _project_chat(slug: str) -> dict[str, Any] | None:
    for chat in _chats_meta().values():
        if slug in (chat.get("project"), chat.get("board"), chat.get("id")):
            return chat
    return None


def _read_project(slug: str) -> dict[str, Any]:
    chat = _project_chat(slug)
    meta = _projects_meta().get(slug) or {}
    if not chat and not meta:
        return {"error": f"project {slug} not found; try hub action=projects"}
    out: dict[str, Any] = {"source": "projects", "id": slug, "name": meta.get("name") or slug, "folder": meta.get("folder")}
    if chat:
        out["manager"] = chat.get("manager")
        out["crew"] = chat.get("crew")
        lines = [
            f"## {e.get('author') or e.get('kind')} · {_when(float(e.get('ts') or 0))}\n{e.get('text', '')}"
            for e in _chat_entries(chat["id"])
            if e.get("kind") in ("user", "assistant", "event")
        ]
        out["transcript"] = _tail("\n\n".join(lines))
        out["cards"] = [c for c in _cards_for_board(chat["board"]) if c.get("tenant") in (f"chat-{chat['id']}", f"chat_{chat['id']}")]
    brief = Path(meta["folder"]) / "_hermes" / "project-brief.md" if meta.get("folder") else None
    if brief and brief.is_file():
        out["brief_path"] = str(brief)
    return out


def _cards_for_board(board: str) -> list[dict[str, Any]]:
    db = KANBAN_BOARDS / board / "kanban.db"
    if not db.is_file():
        return []
    with closing(_ro(db)) as conn:
        rows = conn.execute(
            "SELECT t.id, t.title, t.assignee, t.status, t.tenant, t.created_at, r.summary FROM tasks t "
            "LEFT JOIN task_runs r ON r.id = (SELECT max(id) FROM task_runs WHERE task_id = t.id) "
            "WHERE t.status != 'archived' ORDER BY t.created_at DESC LIMIT 40"
        ).fetchall()
    return [{"id": r["id"], "title": r["title"], "assignee": r["assignee"], "status": r["status"], "tenant": r["tenant"], "created_at": r["created_at"], "summary": _clip(r["summary"], 300)} for r in rows]


def _read_card(ident: str) -> dict[str, Any]:
    for board, db in _boards():
        with closing(_ro(db)) as conn:
            t = conn.execute("SELECT * FROM tasks WHERE id = ?", (ident,)).fetchone()
            if not t:
                continue
            runs = conn.execute(
                "SELECT profile, status, outcome, summary, metadata, error, started_at, ended_at FROM task_runs WHERE task_id = ? ORDER BY id",
                (ident,),
            ).fetchall()
            comments = conn.execute(
                "SELECT author, body, created_at FROM task_comments WHERE task_id = ? ORDER BY created_at", (ident,)
            ).fetchall()
            atts = conn.execute("SELECT filename, stored_path FROM task_attachments WHERE task_id = ?", (ident,)).fetchall()
        return {
            "source": "cards",
            "id": ident,
            "board": board,
            "title": t["title"],
            "assignee": t["assignee"],
            "status": t["status"],
            "body": _clip(t["body"], 6000),
            "runs": [{k: (_clip(r[k], 6000) if isinstance(r[k], str) else r[k]) for k in r} for r in runs],
            "comments": [dict(c) for c in comments],
            "attachments": [dict(a) for a in atts],
            "worker_session": f'hub action="read" source="sessions" profile="{t["assignee"]}" id=<see hub action=search source=sessions query="{ident}">',
        }
    return {"error": f"card {ident} not found"}


def _read_email(ident: str) -> dict[str, Any]:
    d = _read_json(INBOX_DIGEST, {})
    for it in d.get("items", []) if isinstance(d, dict) else []:
        if it.get("id") == ident or it.get("thread_id") == ident:
            return {"source": "email", **it, "note": "Full body/thread: use the google-workspace skill (Gmail) with this id."}
    return {"error": f"email {ident} not in the latest digest; search Gmail with the google-workspace skill"}


def _read_paper(ident: str) -> dict[str, Any]:
    for n in _paper_notes():
        if n["id"] == ident:
            return {"source": "paper", "id": ident, "title": n.get("title"), "url": f"{PAPER_SITE}#{ident}" if PAPER_SITE else None, "note": _clip(n["body"])}
    return {"error": f"paper note {ident} not found"}


def _read_report(ident: str) -> dict[str, Any]:
    parts = ident.split("/")
    if len(parts) != 3 or not all(re.fullmatch(r"[\w.-]+", p) for p in parts):
        return {"error": "report id is <profile>/<job_id>/<file>"}
    f = _profile_home(parts[0]) / "cron" / "output" / parts[1] / parts[2]
    if not f.is_file():
        return {"error": f"report {ident} not found"}
    return {"source": "reports", "id": ident, "when": _when(f.stat().st_mtime), "text": _clip(f.read_text(encoding="utf-8", errors="replace"))}


def read(source: str, ident: str, profile: str | None = None) -> dict[str, Any]:
    if not ident:
        return {"error": "read needs id"}
    readers = {
        "sessions": lambda: _read_session(ident, profile),
        "chat": lambda: _read_chat(ident),
        "projects": lambda: _read_project(ident),
        "cards": lambda: _read_card(ident),
        "email": lambda: _read_email(ident),
        "paper": lambda: _read_paper(ident),
        "reports": lambda: _read_report(ident),
        "reminders": lambda: _read_report(ident),
    }
    fn = readers.get(source)
    if not fn:
        return {"error": f"read source must be one of {sorted(readers)}"}
    try:
        return fn()
    except (sqlite3.Error, ValueError) as exc:
        return {"error": str(exc)}


# --- listings ----------------------------------------------------------------------


def schedule() -> dict[str, Any]:
    """Every cron job on every profile (scheduled reports, watches, triage...) plus Reminders."""
    reminders = (_read_json(REMINDERS_FILE, {}) or {}).get("reminders") or {}
    by_job = {r.get("job_id"): r for r in reminders.values() if isinstance(r, dict)}
    jobs = []
    for j in _cron_jobs():
        reps = _reports(j)
        rem = by_job.get(j["id"])
        state = j.get("state") or ("scheduled" if j.get("enabled") else "paused")
        nxt = (j.get("next_run_at") or "")[:16].replace("T", " ") if state == "scheduled" else "-"
        flag = " ERROR" if j.get("last_status") == "error" else ""
        prof = "" if j["_profile"] == "default" else f" @{j['_profile']}"
        jobs.append(
            {
                "line": f"{j['id']} | {j.get('name')}{prof} | {state} | {j.get('schedule_display')} | next {nxt}{flag}",
                "state": state,
                "profile": j["_profile"],
                "name": j.get("name") or "",
                "report": f"{j['_profile']}/{j['id']}/{reps[0].name}" if reps else None,
                "reminder": bool(rem),
            }
        )
    jobs.sort(key=lambda x: (x["state"] != "scheduled", x["profile"], x["name"]))
    active = sum(1 for x in jobs if x["state"] == "scheduled")
    return {
        "count": len(jobs),
        "active": active,
        "jobs": [x["line"] for x in jobs],
        "format": "id | name [@profile] | state | schedule | next run",
        "note": "Latest report: hub action=read source=reports id=<profile>/<id>/<file> (find via search source=reports). Manage: hermes [-p profile] cron pause|resume|remove <id> — confirm with " + (OWNER or "the user") + " first.",
    }


def email(category: str | None = None, limit: int = 12) -> dict[str, Any]:
    d = _read_json(INBOX_DIGEST, {})
    if not isinstance(d, dict) or not d:
        return {"error": "No email digest yet (the Email digest cron job writes it daily at 7:30)."}
    items = d.get("items", [])
    if category:
        c = category.lower()
        items = [i for i in items if c in str(i.get("label", "")).lower() or c in str(i.get("action", "")).lower() or _matches(f"{i.get('subject')} {i.get('from_name')} {i.get('snippet')}", _terms(c))]
    return {
        "generated_at": d.get("generated_at"),
        "account": d.get("account"),
        "summary": d.get("summary"),
        "counts": d.get("counts"),
        "items": [f"{i.get('id')} | [{i.get('label')}] {i.get('subject')} — {i.get('from_name') or i.get('from_email')}{' | draft ready' if i.get('draft') else ''}" for i in sorted(items, key=lambda i: ["urgent", "needs_reply", "fyi", "low"].index(i.get("label")) if i.get("label") in ["urgent", "needs_reply", "fyi", "low"] else 9)[:limit]],
        "more": max(0, len(items) - limit),
        "note": "This is the latest daily digest (Webapp Email tab). For live mail use the google-workspace skill; never send — drafts only.",
    }


def paper(query: str | None = None, limit: int = 15) -> dict[str, Any]:
    notes = list(_paper_notes())
    if not notes:
        return {"error": f"No paper notes at {PAPER_NOTES} (the notebook lives on the Mac)."}
    if query:
        terms = _terms(query)
        notes = [n for n in notes if _matches(n["body"], terms)]
    notes.sort(key=lambda n: n.get("read") or n.get("updated") or "", reverse=True)
    return {
        "site": PAPER_SITE or None,
        "total": len(notes),
        "notes": [f"{n['id']} | {n.get('title')} | {n.get('chapter')}" for n in notes[:limit]],
        "more": max(0, len(notes) - limit),
        "note": "To add/update notes, use the paper-notebook skill (paper.py add/reprocess/ask).",
    }


def projects() -> dict[str, Any]:
    chats = _chats_meta()
    out = []
    for slug, meta in _projects_meta().items():
        if not meta.get("mode"):
            continue
        chat = chats.get(meta.get("chat_id") or "") or {}
        cards = [c for c in _cards_for_board(slug) if not chat or c.get("tenant") in (f"chat-{chat.get('id')}", f"chat_{chat.get('id')}")]
        ents = _chat_entries(chat["id"]) if chat else []
        last = float(ents[-1].get("ts") or 0) if ents else 0.0
        out.append(
            {
                "slug": slug,
                "name": meta.get("name") or slug,
                "mode": meta.get("mode"),
                "folder": meta.get("folder"),
                "manager": chat.get("manager") or meta.get("manager"),
                "crew": chat.get("crew") or (meta.get("crew") or {}).get("workers"),
                "cards_open": sum(1 for c in cards if c["status"] not in ("done", "blocked")),
                "cards_done": sum(1 for c in cards if c["status"] == "done"),
                "last_activity": _when(last),
                "open": _open_hint("projects", slug),
            }
        )
    out.sort(key=lambda p: p["last_activity"], reverse=True)
    return {"projects": out}


def artifacts(project: str | None = None, limit: int = 40) -> dict[str, Any]:
    """Links and files the projects, workers and chats produced (same index as the Artifacts page)."""
    try:
        import importlib.util

        path = PLUGINS / "mission-control" / "dashboard" / "plugin_api.py"
        spec = importlib.util.spec_from_file_location("_hub_mc_api", path)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)  # type: ignore[union-attr]
        data = mod.artifacts()
    except Exception as exc:
        return {"error": f"artifact index unavailable: {exc}"}
    items = data["items"]
    if project:
        norm = lambda t: re.sub(r"[^a-z0-9]", "", (t or "").lower())
        want = norm(project)
        items = [a for a in items if want in norm(a["group"].get("slug")) or want in norm(a["group"]["name"])]
    return {
        "count": len(items),
        "items": [
            {
                "title": a.get("title"),
                "kind": a["kind"],
                "link": a.get("url") or a.get("path"),
                "project": a["group"]["name"],
                "when": _when(a["ts"]),
                "from": [s.get("title") for s in a["sources"][:2]],
                **({"broken": True} if a.get("broken") else {}),
            }
            for a in items[:limit]
        ],
    }


def recent(source: str | None = None, limit: int = 20) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    want = [source] if source and source != "all" else list(SOURCES)
    if "sessions" in want:
        for name, home in profiles():
            db = home / "state.db"
            if not db.is_file():
                continue
            try:
                with closing(_ro(db)) as conn:
                    for s in conn.execute(
                        "SELECT id, title, source, coalesce(last_activity_at, ended_at, started_at) AS ts "
                        "FROM sessions WHERE source NOT IN ('cron', 'tool', 'subagent') ORDER BY ts DESC LIMIT ?",
                        (limit,),
                    ):
                        items.append({"source": "sessions", "profile": name, "id": s["id"], "title": s["title"] or s["source"], "kind": s["source"], "ts": float(s["ts"] or 0), "open": _open_hint("sessions", s["id"], name)})
            except sqlite3.Error:
                continue
    if "chat" in want:
        for c in _conversations():
            items.append({"source": "chat", "id": c.get("id"), "title": c.get("title"), "ts": _ts(c.get("updated_at")), "open": _open_hint("chat", c.get("id"))})
    if "projects" in want:
        for chat in _chats_meta().values():
            ents = _chat_entries(chat["id"])
            if ents:
                items.append({"source": "projects", "id": chat.get("project") or chat["board"], "title": f"{chat.get('name')} · project chat", "ts": float(ents[-1].get("ts") or 0), "open": _open_hint("projects", chat.get("project") or chat["board"])})
    if "cards" in want:
        for board, _ in _boards():
            for c in _cards_for_board(board)[:limit]:
                items.append({"source": "cards", "id": c["id"], "title": f"{c['title']} ({c['assignee']}, {c['status']})", "ts": float(c["created_at"] or 0), "open": _open_hint("cards", c["id"])})
    if "reports" in want or "reminders" in want:
        for job in _cron_jobs():
            for f in _reports(job)[:3]:
                rid = f"{job['_profile']}/{job['id']}/{f.name}"
                items.append({"source": "reports", "id": rid, "title": f"{job.get('name')} · report", "ts": f.stat().st_mtime, "open": _open_hint("reports", rid)})
    if "paper" in want:
        for n in _paper_notes():
            items.append({"source": "paper", "id": n["id"], "title": n.get("title"), "ts": n["mtime"], "open": _open_hint("paper", n["id"])})
    if "email" in want:
        d = _read_json(INBOX_DIGEST, {})
        if isinstance(d, dict) and d.get("generated_at"):
            items.append({"source": "email", "id": "digest", "title": f"Email digest · {d.get('summary', '')[:120]}", "ts": _ts(d.get("generated_at")), "open": 'hub action="email"'})
    items.sort(key=lambda x: x["ts"], reverse=True)
    lines = [
        f"{_when(x['ts'])} | {x['source']} | {x['title']} | id {x['id']}" + (f" @{x['profile']}" if x.get("profile", "default") != "default" else "")
        for x in items[:limit]
    ]
    return {"items": lines, "format": "when | source | title | id [@profile] — open with action=read source=<source> id=<id>"}


def overview() -> dict[str, Any]:
    profs = []
    total_sessions = 0
    for name, home in profiles():
        n = 0
        if (home / "state.db").is_file():
            try:
                with closing(_ro(home / "state.db")) as conn:
                    n = conn.execute("SELECT count(*) FROM sessions").fetchone()[0]
            except sqlite3.Error:
                pass
        total_sessions += n
        profs.append(f"{name}:{n}")
    sched = schedule()
    d = _read_json(INBOX_DIGEST, {})
    return {
        "what": (f"{OWNER}'s " if OWNER else "") + "Hermes hub — read-only view over every agent's sessions and every store.",
        "machine": os.uname().nodename,
        "profiles": profs,
        "sessions_total": total_sessions,
        "chat_conversations": sum(1 for _ in _conversations()),
        "projects": [p["name"] for p in projects()["projects"]],
        "kanban_boards": [b for b, _ in _boards()],
        "cron_jobs": {"total": sched["count"], "active": sched["active"]},
        "email_digest": {"generated_at": d.get("generated_at"), "items": len(d.get("items", []))} if isinstance(d, dict) and d else None,
        "paper_notes": sum(1 for _ in _paper_notes()),
        "actions": ["overview", "search", "recent", "read", "schedule", "email", "paper", "projects", "artifacts"],
        "sources": list(SOURCES),
    }


# --- long-term memory (summaries + full text on the memory server, see memory_server.py) ---------


def _memory_cfg() -> dict[str, Any]:
    cfg = _read_json(ROOT / "hub" / "memory.json", {}) or {}
    tok = ROOT / "hub" / "memory.token"
    cfg["token"] = tok.read_text().strip() if tok.exists() else ""
    return cfg


def _memory_post(path: str, body: dict[str, Any], timeout: float = 15) -> dict[str, Any]:
    import urllib.request

    cfg = _memory_cfg()
    if not cfg.get("url") or not cfg.get("token"):
        raise OSError("memory server not configured on this machine")
    req = urllib.request.Request(
        cfg["url"].rstrip("/") + path,
        data=json.dumps({k: v for k, v in body.items() if v not in (None, "")}).encode(),
        headers={"Authorization": f"Bearer {cfg['token']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read())


def recall(query: str, limit: int = 5, exclude_session: str | None = None, **filters: Any) -> dict[str, Any]:
    """Semantic + keyword recall over summaries of every past conversation (all profiles, both
    machines). Falls back to the local keyword index when the memory server is unreachable."""
    if not (query or "").strip():
        return {"error": "recall needs query (a natural-language description of what you want to remember)"}
    src = {"sessions": "session", "projects": "project", "chat": "chat", "schedule": "cron", "reports": "cron", "all": None}.get(filters.get("source") or "all", filters.get("source"))
    body = {"query": query, "limit": limit, "exclude_ref": exclude_session, **{k: filters.get(k) for k in ("since", "until", "profile", "project", "machine")}, "source": src}
    try:
        return _memory_post("/v1/recall", body)
    except Exception as exc:  # server down / asleep network: degrade to keyword search
        import hub_index

        out = hub_index.search(query, None, limit, filters.get("profile"), "relevance", exclude_session)
        out["note"] = f"long-term memory server unreachable ({type(exc).__name__}); these are keyword hits from the local hub — open with action=read chunk=…"
        return out


def memory_read(memory: str, query: str | None = None, limit: int = 3, chunk: Any = None) -> dict[str, Any]:
    try:
        chunk = int(chunk) if str(chunk or "").strip().isdigit() else None
        return _memory_post("/v1/read", {"memory": memory, "query": query, "limit": limit, "chunk": chunk})
    except Exception as exc:
        return {"error": f"long-term memory server unreachable ({type(exc).__name__}); use action=search instead"}


def memory_stats() -> dict[str, Any]:
    import urllib.request

    cfg = _memory_cfg()
    req = urllib.request.Request(cfg.get("url", "").rstrip("/") + "/v1/stats", headers={"Authorization": f"Bearer {cfg.get('token', '')}"})
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read())
    except Exception as exc:
        return {"error": f"memory server unreachable: {exc}"}


def run(action: str = "overview", **kw: Any) -> dict[str, Any]:
    started = time.time()
    limit = int(kw.get("limit") or 15)
    try:
        if action == "overview":
            out = overview()
        elif action == "search":
            import hub_index

            out = hub_index.search(kw.get("query") or "", kw.get("source"), int(kw.get("limit") or 8), kw.get("profile"), kw.get("sort") or "relevance", kw.get("exclude_session"))
        elif action == "recent":
            out = recent(kw.get("source"), limit)
        elif action == "recall":
            out = recall(kw.get("query") or "", int(kw.get("limit") or 5), kw.get("exclude_session"), **{k: kw.get(k) for k in ("since", "until", "profile", "source", "project", "machine")})
        elif action == "memory_stats":
            out = memory_stats()
        elif action == "read":
            if kw.get("memory"):
                out = memory_read(kw["memory"], kw.get("query"), int(kw.get("limit") or 3), kw.get("chunk"))
            elif kw.get("chunk"):
                import hub_index

                out = hub_index.read_chunk(kw["chunk"])
            else:
                out = read(kw.get("source") or "", kw.get("id") or "", kw.get("profile"))
        elif action == "schedule":
            out = schedule()
        elif action == "email":
            out = email(kw.get("query") or kw.get("category"), int(kw.get("limit") or 12))
        elif action == "paper":
            out = paper(kw.get("query"), int(kw.get("limit") or 15))
        elif action == "projects":
            out = projects()
        elif action == "artifacts":
            out = artifacts(kw.get("project") or kw.get("query"), int(kw.get("limit") or 40))
        else:
            out = {"error": f"unknown action {action!r}"}
    except Exception as exc:  # a broken store must not take the tool down
        out = {"error": f"{type(exc).__name__}: {exc}"}
    out = _annotate_links(out)
    out["took_ms"] = int((time.time() - started) * 1000)
    return out


_GID_RE = re.compile(r"https://(?:docs|drive)\.google\.com/[^\s\"'<>)\]]*?(?:/d/|[?&]id=)([A-Za-z0-9_-]{10,})[^\s\"'<>)\]]*")


def _annotate_links(out: dict[str, Any]) -> dict[str, Any]:
    """Mark Google links whose file is known not to open (mistyped ids from old replies), and name
    the ones that do, using the Drive lookups the Artifacts page caches."""
    cache = _read_json(MC_DATA / "google_titles.json", {})
    if not cache:
        return out

    def fix(m: re.Match[str]) -> str:
        hit = cache.get(m.group(1))
        if not hit:
            return m.group(0)
        if not hit.get("ok"):
            return m.group(0) + " [BROKEN LINK: this file id does not exist — find the real link via search or artifacts]"
        return m.group(0) + (f" [“{hit.get('name')}”]" if hit.get("name") else "")

    text = json.dumps(out, ensure_ascii=False, default=str)
    new = _GID_RE.sub(lambda m: fix(m).replace('"', "'"), text)
    return out if new == text else json.loads(new)
