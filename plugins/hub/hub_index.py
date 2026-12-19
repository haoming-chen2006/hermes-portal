"""One keyword index (SQLite FTS5) over every Hermes store, so agents search instead of reading.

``~/.hermes/hub/index.db`` holds small chunks (≤ CHUNK chars) of: every profile's session messages
(user + assistant text), Chat conversations, project chats, Kanban cards with handoffs, the email
digest, paper notes, cron jobs and their reports. A search returns the best few chunks as short
snippets; the agent then reads only the one chunk it needs.

Refresh is incremental and cheap: session messages by id watermark per profile, everything else by
file mtime. ``ensure_fresh()`` runs it at most every REFRESH_EVERY seconds, under a lock so
concurrent agents never write at once (a busy index is searched as-is).
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

import hub_core as hc

INDEX_DIR = hc.ROOT / "hub"
INDEX_DB = INDEX_DIR / "index.db"
LOCK = INDEX_DIR / "index.lock"
CHUNK = 1200
REFRESH_EVERY = 30.0
SCHEMA_VERSION = "2"

SCHEMA = """
CREATE TABLE IF NOT EXISTS docs (
  rowid INTEGER PRIMARY KEY,
  key TEXT UNIQUE NOT NULL,      -- <group>|<item>|<chunk>; group is what gets replaced on change
  grp TEXT NOT NULL,
  source TEXT NOT NULL,          -- sessions chat projects cards email paper schedule reports
  ref TEXT NOT NULL,             -- id to read (session id, card id, note id, ...)
  profile TEXT,
  title TEXT,
  ts REAL,
  body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS docs_grp ON docs(grp);
CREATE INDEX IF NOT EXISTS docs_ref ON docs(source, ref);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
  title, body, content='docs', content_rowid='rowid', tokenize='porter unicode61'
);
CREATE TRIGGER IF NOT EXISTS docs_ai AFTER INSERT ON docs BEGIN
  INSERT INTO fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);
END;
CREATE TRIGGER IF NOT EXISTS docs_ad AFTER DELETE ON docs BEGIN
  INSERT INTO fts(fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);
END;
CREATE TABLE IF NOT EXISTS marks (name TEXT PRIMARY KEY, value TEXT);
"""


def _connect() -> sqlite3.Connection:
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(INDEX_DB, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.executescript(SCHEMA)
    if _mark(conn, "schema") != SCHEMA_VERSION:
        conn.executescript("DELETE FROM docs; DELETE FROM marks;")
        _set_mark(conn, "schema", SCHEMA_VERSION)
        conn.commit()
    return conn


def _mark(conn: sqlite3.Connection, name: str) -> str | None:
    row = conn.execute("SELECT value FROM marks WHERE name = ?", (name,)).fetchone()
    return row[0] if row else None


def _set_mark(conn: sqlite3.Connection, name: str, value: Any) -> None:
    conn.execute(
        "INSERT INTO marks(name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        (name, str(value)),
    )


def _chunks(text: str) -> list[str]:
    text = re.sub(r"[ \t]+", " ", text or "").strip()
    if len(text) <= CHUNK:
        return [text] if text else []
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + CHUNK)
        if end < len(text):
            cut = max(text.rfind("\n", start + CHUNK // 2, end), text.rfind(". ", start + CHUNK // 2, end))
            end = cut + 1 if cut > start else end
        out.append(text[start:end].strip())
        start = end
    return [c for c in out if c]


def _put(conn: sqlite3.Connection, grp: str, item: str, source: str, ref: str, title: str, ts: float, body: str, profile: str | None = None) -> None:
    for i, chunk in enumerate(_chunks(body)):
        conn.execute(
            "INSERT OR REPLACE INTO docs(key, grp, source, ref, profile, title, ts, body) VALUES (?,?,?,?,?,?,?,?)",
            (f"{grp}|{item}|{i}", grp, source, ref, profile, title or "", float(ts or 0), chunk),
        )


def _replace_group(conn: sqlite3.Connection, grp: str) -> None:
    conn.execute("DELETE FROM docs WHERE grp = ?", (grp,))


def _changed(conn: sqlite3.Connection, grp: str, *paths: Path) -> bool:
    sig = ",".join(f"{p.stat().st_mtime_ns}:{p.stat().st_size}" if p.exists() else "-" for p in paths)
    if _mark(conn, f"file:{grp}") == sig:
        return False
    _set_mark(conn, f"file:{grp}", sig)
    return True


# --- per-source indexers --------------------------------------------------------------


def _index_sessions(conn: sqlite3.Connection) -> int:
    added = 0
    for name, home in hc.profiles():
        db = home / "state.db"
        if not db.is_file():
            continue
        mark = f"sess:{name}"
        last = int(_mark(conn, mark) or 0)
        try:
            with closing(hc._ro(db)) as src:
                rows = src.execute(
                    "SELECT m.id, m.session_id, m.role, m.content, m.timestamp, s.title, s.source "
                    "FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.id > ? "
                    "AND m.role IN ('user', 'assistant') AND m.active = 1 AND length(m.content) > 0 "
                    "ORDER BY m.id LIMIT 20000",
                    (last,),
                ).fetchall()
        except sqlite3.Error:
            continue
        for r in rows:
            title = r["title"] or f"{r['source']} session"
            body = f"{r['role']}: {r['content']}"
            _put(conn, f"sess:{name}:{r['session_id']}", str(r["id"]), "sessions", r["session_id"], title, r["timestamp"], body, name)
            last = max(last, r["id"])
            added += 1
        _set_mark(conn, mark, last)
    return added


def _index_chat(conn: sqlite3.Connection) -> None:
    if not hc.CHAT_DIR.is_dir():
        return
    seen = set()
    for f in hc.CHAT_DIR.glob("*.json"):
        grp = f"chat:{f.stem}"
        seen.add(grp)
        if not _changed(conn, grp, f):
            continue
        _replace_group(conn, grp)
        conv = hc._read_json(f, {})
        for m in conv.get("messages") or []:
            _put(conn, grp, m.get("id") or "", "chat", conv.get("id") or f.stem, conv.get("title") or "Chat", hc._ts(m.get("created_at")), f"{m.get('role')}: {m.get('content', '')}")
    _drop_missing(conn, "chat:", seen)


def _index_projects(conn: sqlite3.Connection) -> None:
    seen = set()
    for chat in hc._chats_meta().values():
        path = hc.MC_DATA / "chats" / f"{chat['id']}.jsonl"
        grp = f"proj:{chat['id']}"
        seen.add(grp)
        if not _changed(conn, grp, path):
            continue
        _replace_group(conn, grp)
        slug = chat.get("project") or chat["board"]
        for i, e in enumerate(hc._chat_entries(chat["id"])):
            if e.get("kind") in ("user", "assistant"):
                _put(conn, grp, str(i), "projects", slug, f"{chat.get('name')} · project chat", e.get("ts") or 0, f"{e.get('author') or e.get('kind')}: {e.get('text', '')}")
    _drop_missing(conn, "proj:", seen)


def _index_cards(conn: sqlite3.Connection) -> None:
    seen = set()
    for board, db in hc._boards():
        grp = f"cards:{board}"
        seen.add(grp)
        if not _changed(conn, grp, db, db.with_name(db.name + "-wal")):
            continue
        _replace_group(conn, grp)
        try:
            with closing(hc._ro(db)) as src:
                rows = src.execute(
                    "SELECT t.id, t.title, t.body, t.assignee, t.status, t.created_at, t.completed_at, "
                    "(SELECT group_concat(coalesce(summary, ''), '\n') FROM task_runs WHERE task_id = t.id) AS summaries, "
                    "(SELECT group_concat(author || ': ' || body, '\n') FROM task_comments WHERE task_id = t.id) AS comments "
                    "FROM tasks t WHERE t.status != 'archived'"
                ).fetchall()
        except sqlite3.Error:
            continue
        for r in rows:
            title = f"{r['title']} ({r['assignee']}, {r['status']}, board {board})"
            body = "\n".join(filter(None, [r["title"], f"handoff: {r['summaries']}" if r["summaries"] else "", r["body"], r["comments"]]))
            _put(conn, grp, r["id"], "cards", r["id"], title, r["completed_at"] or r["created_at"] or 0, body)
    _drop_missing(conn, "cards:", seen)


def _index_email(conn: sqlite3.Connection) -> None:
    grp = "email"
    if not _changed(conn, grp, hc.INBOX_DIGEST):
        return
    _replace_group(conn, grp)
    d = hc._read_json(hc.INBOX_DIGEST, {})
    if not isinstance(d, dict):
        return
    if d.get("summary"):
        _put(conn, grp, "summary", "email", "digest", "Email digest summary", hc._ts(d.get("generated_at")), d["summary"])
    for it in d.get("items", []):
        title = f"{it.get('subject')} — {it.get('from_name') or it.get('from_email')}"
        body = f"[{it.get('label')}] from {it.get('from_name')} <{it.get('from_email')}> subject: {it.get('subject')}. {it.get('reason') or ''} {it.get('snippet') or ''}"
        _put(conn, grp, it.get("id") or "", "email", it.get("id") or "", title, hc._ts(it.get("received") or d.get("generated_at")), body)


def _index_paper(conn: sqlite3.Connection) -> None:
    if not hc.PAPER_NOTES.is_dir():
        return
    seen = set()
    for f in hc.PAPER_NOTES.glob("*.md"):
        grp = f"paper:{f.stem}"
        seen.add(grp)
        if not _changed(conn, grp, f):
            continue
        _replace_group(conn, grp)
        for n in hc._paper_notes_from([f]):
            head = f"{n.get('title')} — chapter {n.get('chapter')}; tags {', '.join(n.get('tags') or [])}. tldr: {n.get('tldr', '')}"
            _put(conn, grp, "head", "paper", n["id"], n.get("title") or n["id"], n["mtime"], head)
            body = re.sub(r"^---\n.*?\n---\n?", "", n["body"], flags=re.S)
            _put(conn, grp, "body", "paper", n["id"], n.get("title") or n["id"], n["mtime"], body)
    _drop_missing(conn, "paper:", seen)


def _index_schedule(conn: sqlite3.Connection) -> None:
    seen = set()
    for name, home in hc.profiles():
        jobs_file = home / "cron" / "jobs.json"
        grp = f"cron:{name}"
        seen.add(grp)
        if not _changed(conn, grp, jobs_file):
            continue
        _replace_group(conn, grp)
        data = hc._read_json(jobs_file, [])
        for j in data.get("jobs", []) if isinstance(data, dict) else data:
            if not isinstance(j, dict):
                continue
            state = j.get("state") or ("scheduled" if j.get("enabled") else "paused")
            body = f"scheduled job {j.get('name')} ({state}, {j.get('schedule_display')}, profile {name}, id {j.get('id')}). {j.get('prompt') or j.get('script') or ''}"
            _put(conn, grp, j.get("id") or "", "schedule", j.get("id") or "", f"{j.get('name')} · job on {name}", hc._ts(j.get("last_run_at") or j.get("created_at")), body, name)
    _drop_missing(conn, "cron:", seen)


def _index_reports(conn: sqlite3.Connection) -> None:
    for job in hc._cron_jobs():
        for f in hc._reports(job)[:30]:
            grp = f"rep:{job['_profile']}/{job['id']}/{f.name}"
            if _mark(conn, f"file:{grp}"):
                continue
            _set_mark(conn, f"file:{grp}", "1")
            try:
                text = f.read_text(encoding="utf-8", errors="replace")[:6000]
            except OSError:
                continue
            if "Status:** silent" in text:
                continue
            _put(conn, grp, "r", "reports", f"{job['_profile']}/{job['id']}/{f.name}", f"{job.get('name')} · report", f.stat().st_mtime, text, job["_profile"])


def _drop_missing(conn: sqlite3.Connection, prefix: str, seen: set[str]) -> None:
    for (grp,) in conn.execute("SELECT DISTINCT grp FROM docs WHERE grp LIKE ?", (prefix + "%",)).fetchall():
        if grp not in seen:
            _replace_group(conn, grp)
            conn.execute("DELETE FROM marks WHERE name = ?", (f"file:{grp}",))


@contextmanager
def _lock() -> Iterator[bool]:
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    with open(LOCK, "w") as fh:
        try:
            fcntl.flock(fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        try:
            yield True
        finally:
            fcntl.flock(fh, fcntl.LOCK_UN)


def refresh(force: bool = False) -> dict[str, Any]:
    with _lock() as got:
        if not got:
            return {"refreshed": False, "reason": "another agent is refreshing"}
        with closing(_connect()) as conn:
            last = float(_mark(conn, "refreshed_at") or 0)
            if not force and time.time() - last < REFRESH_EVERY:
                return {"refreshed": False, "age_s": int(time.time() - last)}
            t = time.time()
            added = _index_sessions(conn)
            for fn in (_index_chat, _index_projects, _index_cards, _index_email, _index_paper, _index_schedule, _index_reports):
                try:
                    fn(conn)
                except (sqlite3.Error, OSError, ValueError, KeyError):
                    continue
            _set_mark(conn, "refreshed_at", time.time())
            conn.commit()
            return {"refreshed": True, "new_messages": added, "took_ms": int((time.time() - t) * 1000)}


def _fts_terms(query: str) -> list[str]:
    return [t for t in re.findall(r"[\w@.+-]+", query.lower()) if len(t) > 1 and t not in {"the", "and", "or", "of", "to", "a", "in", "my", "is"}]


def _q(terms: list[str], op: str) -> str:
    return f" {op} ".join('"' + t.replace('"', "") + '"' + ("*" if len(t) >= 4 else "") for t in terms)


def search(query: str, source: str | None = None, limit: int = 8, profile: str | None = None, sort: str = "relevance", exclude_session: str | None = None) -> dict[str, Any]:
    terms = _fts_terms(query or "")
    if not terms:
        return {"error": "Give a query with at least one keyword."}
    refresh()
    limit = max(1, min(int(limit or 8), 25))
    where, args = [], []
    if source and source not in ("all", ""):
        where.append("d.source = ?")
        args.append("reports" if source == "reminders" else source)
    if profile:
        where.append("d.profile = ?")
        args.append(profile)
    if exclude_session:
        where.append("d.ref != ?")
        args.append(exclude_session)
    extra = (" AND " + " AND ".join(where)) if where else ""
    order = "d.ts DESC" if sort == "recent" else "bm25(fts, 4.0, 1.0)"
    rows: list[sqlite3.Row] = []
    with closing(_connect()) as conn:
        for op in ("AND", "OR"):
            rows = conn.execute(
                "SELECT d.key, d.source, d.ref, d.profile, d.title, d.ts, "
                "snippet(fts, 1, '«', '»', '…', 18) AS snip FROM fts JOIN docs d ON d.rowid = fts.rowid "
                f"WHERE fts MATCH ?{extra} ORDER BY {order} LIMIT ?",
                [_q(terms, op), *args, limit * 5],
            ).fetchall()
            if rows:
                break
        total = len(rows)
    hits, seen = [], set()
    for r in rows:
        k = (r["source"], r["ref"])
        if k in seen:
            continue
        seen.add(k)
        hit = {"source": r["source"], "id": r["ref"], "title": r["title"], "when": hc._when(r["ts"] or 0), "snippet": r["snip"], "chunk": r["key"]}
        if r["profile"] and r["source"] in ("sessions", "schedule", "reports") and r["profile"] != "default":
            hit["profile"] = r["profile"]
        hits.append(hit)
        if len(hits) >= limit:
            break
    return {
        "query": query,
        "hits": hits,
        "more": total > len(hits),
        "next": 'Open one hit: hub action="read" chunk="<chunk>" (just that passage) or source+id (whole item, capped).',
    }


def read_chunk(key: str, context: int = 1) -> dict[str, Any]:
    """One indexed passage plus its neighbours in the same item group — the cheap read."""
    with closing(_connect()) as conn:
        row = conn.execute("SELECT rowid, * FROM docs WHERE key = ?", (key,)).fetchone()
        if not row:
            return {"error": "chunk not found (index refreshed?); search again"}
        near = conn.execute(
            "SELECT body, ts FROM docs WHERE grp = ? AND rowid BETWEEN ? AND ? ORDER BY rowid",
            (row["grp"], row["rowid"] - context, row["rowid"] + context),
        ).fetchall()
    return {
        "source": row["source"],
        "id": row["ref"],
        "title": row["title"],
        "when": hc._when(row["ts"] or 0),
        **({"profile": row["profile"]} if row["profile"] else {}),
        "text": "\n---\n".join(n["body"] for n in near),
    }


def stats() -> dict[str, Any]:
    refresh()
    with closing(_connect()) as conn:
        by = {r[0]: r[1] for r in conn.execute("SELECT source, count(*) FROM docs GROUP BY source")}
        age = time.time() - float(_mark(conn, "refreshed_at") or 0)
    return {"chunks": by, "index_age_s": int(age), "db_mb": round(os.path.getsize(INDEX_DB) / 1e6, 1)}


if __name__ == "__main__":
    print(json.dumps(refresh(force=True)))
    print(json.dumps(stats()))
