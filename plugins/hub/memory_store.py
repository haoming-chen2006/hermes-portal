"""Episodic memory store: full transcripts + LLM summaries + hybrid (BM25 + vector) recall.

Runs inside the memory server on hermes-cloud (memory_server.py). Shippers on every machine POST
whole conversations ("episodes") to it; this module keeps them in one SQLite file and makes them
cheap to search:

  episode  one conversation (a session, project chat, Chat-page conversation, cron run)
  segment  a ~6k-token slice of an episode, cut deterministically (size / long time gaps). Each gets
           a short LLM summary + atomic facts + keywords (the "summary layer") and an embedding.
  chunk    ~1200-char passages of a segment's full text (the "full-text layer"), FTS5-indexed and
           embedded, so exact names/ids that a summary dropped are still findable.

recall() fuses four ranked lists with Reciprocal Rank Fusion (k=60): vector + BM25 over summaries,
vector + BM25 over chunks, rolled up to segments. read() drills into one memory's full text and
returns only the best passages. Summaries are written in the background by summarize_pending(),
gated so a still-growing conversation is not re-summarised on every turn.

Pure stdlib (no numpy / sqlite-vec on these hosts): vectors are 512-d float32 blobs, normalised,
scored with a dot product over an in-memory cache.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
import re
import sqlite3
import threading
import time
from array import array
from collections.abc import Iterable
from datetime import datetime
from operator import mul
from pathlib import Path
from typing import Any

import memory_llm as llm

log = logging.getLogger("hub-memory")

SEG_MAX = 24_000          # chars per segment (~6k tokens) before a new one starts
SEG_MIN = 4_000           # a time gap only splits a segment that already has this much
GAP_SPLIT = 8 * 3600      # seconds of silence that start a new segment
CHUNK = 1200
IDLE_BEFORE_SUMMARY = 20 * 60   # an open (last) segment waits until the episode is idle this long
GROWTH_RESUMMARY = 0.25         # ... or has grown this fraction since its last summary
RRF_K = 10  # small k: a #1 in one list beats being mid-pack in all (big sessions have many entries)
SUMMARY_MODEL = "gpt-6-luna"
EPISODE_MODEL = "gpt-6-luna"
SCHEMA_VERSION = "1"

SCHEMA = """
CREATE TABLE IF NOT EXISTS episodes (
  id TEXT PRIMARY KEY,           -- <machine>:<profile>:<kind>:<ref>
  short TEXT UNIQUE NOT NULL,    -- m + 8 hex, what agents see
  machine TEXT, profile TEXT, kind TEXT, source TEXT, ref TEXT, title TEXT, project TEXT,
  started REAL, ended REAL, n_msgs INTEGER, chars INTEGER,
  summary TEXT, keywords TEXT, sum_status TEXT DEFAULT 'pending', sum_chars INTEGER DEFAULT 0,
  emb BLOB, finalized INTEGER DEFAULT 0, updated REAL, meta TEXT
);
CREATE TABLE IF NOT EXISTS segments (
  id TEXT PRIMARY KEY,           -- <episode id>#<idx>
  episode_id TEXT NOT NULL, idx INTEGER NOT NULL,
  started REAL, ended REAL, chars INTEGER, hash TEXT, text TEXT,
  summary TEXT, facts TEXT, keywords TEXT, title TEXT,
  status TEXT DEFAULT 'pending', sum_chars INTEGER DEFAULT 0, summarized_at REAL, emb BLOB
);
CREATE INDEX IF NOT EXISTS seg_ep ON segments(episode_id, idx);
CREATE INDEX IF NOT EXISTS seg_status ON segments(status);
CREATE TABLE IF NOT EXISTS chunks (
  rowid INTEGER PRIMARY KEY, segment_id TEXT NOT NULL, idx INTEGER, text TEXT NOT NULL, emb BLOB
);
CREATE INDEX IF NOT EXISTS chunk_seg ON chunks(segment_id, idx);
CREATE VIRTUAL TABLE IF NOT EXISTS chunk_fts USING fts5(text, content='chunks', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunk_fts(rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunk_fts(chunk_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
-- one row per searchable summary (segment or episode); key = segment id or episode id
CREATE TABLE IF NOT EXISTS sums (rowid INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, episode_id TEXT, body TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS sum_fts USING fts5(body, content='sums', content_rowid='rowid', tokenize='porter unicode61');
CREATE TRIGGER IF NOT EXISTS sums_ai AFTER INSERT ON sums BEGIN
  INSERT INTO sum_fts(rowid, body) VALUES (new.rowid, new.body); END;
CREATE TRIGGER IF NOT EXISTS sums_ad AFTER DELETE ON sums BEGIN
  INSERT INTO sum_fts(sum_fts, rowid, body) VALUES ('delete', old.rowid, old.body); END;
CREATE TABLE IF NOT EXISTS usage (ts REAL, kind TEXT, model TEXT, in_tok INTEGER, out_tok INTEGER, cost REAL, ref TEXT);
CREATE TABLE IF NOT EXISTS marks (name TEXT PRIMARY KEY, value TEXT);
"""


def _now() -> float:
    return time.time()


def _day(ts: float | None) -> str:
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d") if ts else "?"


def _when(a: float | None, b: float | None) -> str:
    if not a:
        return ""
    s, e = datetime.fromtimestamp(a), datetime.fromtimestamp(b or a)
    if s.date() == e.date():
        return s.strftime("%Y-%m-%d %H:%M")
    return s.strftime("%Y-%m-%d") + " → " + e.strftime("%Y-%m-%d")


def short_id(episode_id: str) -> str:
    return "m" + hashlib.sha1(episode_id.encode()).hexdigest()[:8]


def _pack(vec: list[float]) -> bytes:
    n = math.sqrt(sum(x * x for x in vec)) or 1.0
    return array("f", (x / n for x in vec)).tobytes()


def _unpack(blob: bytes) -> array:
    a = array("f")
    a.frombytes(blob)
    return a


def _chunks(text: str) -> list[str]:
    text = text.strip()
    if len(text) <= CHUNK:
        return [text] if text else []
    out, start = [], 0
    while start < len(text):
        end = min(len(text), start + CHUNK)
        if end < len(text):
            cut = max(text.rfind("\n[", start + CHUNK // 2, end), text.rfind("\n", start + CHUNK // 2, end), text.rfind(". ", start + CHUNK // 2, end))
            end = cut + 1 if cut > start else end
        out.append(text[start:end].strip())
        start = end
    return [c for c in out if c]


def _fmt_msg(m: dict[str, Any]) -> str:
    ts = m.get("ts")
    stamp = datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M") if ts else ""
    return f"[{stamp}] {m.get('role', '?')}: {m.get('text', '').strip()}"


def segment_messages(msgs: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Deterministic on any prefix: appending messages never changes earlier segments."""
    segs: list[list[dict[str, Any]]] = []
    cur: list[dict[str, Any]] = []
    size, last_ts = 0, None
    for m in msgs:
        n = len(m.get("text") or "") + 24
        gap = (m.get("ts") or 0) - (last_ts or m.get("ts") or 0)
        if cur and ((size + n > SEG_MAX and size >= SEG_MIN) or (gap > GAP_SPLIT and size >= SEG_MIN)):
            segs.append(cur)
            cur, size = [], 0
        cur.append(m)
        size += n
        last_ts = m.get("ts") or last_ts
    if cur:
        segs.append(cur)
    return segs


# --- query helpers -----------------------------------------------------------------------

_STOP = {"the", "and", "or", "of", "to", "a", "in", "my", "is", "what", "did", "we", "i", "you", "about", "for", "on", "that", "with", "was", "how", "when", "where", "which", "who", "do", "does", "it", "this", "an", "be", "are", "at", "from", "by", "me", "our", "any"}


def _fts_query(query: str, op: str = "OR") -> str | None:
    terms = [t for t in re.findall(r"[\w@.+-]+", (query or "").lower()) if len(t) > 1 and t not in _STOP]
    if not terms:
        return None
    return f" {op} ".join('"' + t.replace('"', "") + '"' + ("*" if len(t) >= 4 else "") for t in terms[:16])


_REL = re.compile(r"^(\d+)\s*([hdwmy])$", re.IGNORECASE)


def parse_time(value: str | None, end: bool = False) -> float | None:
    if not value:
        return None
    v = str(value).strip().lower()
    m = _REL.match(v)
    if m:
        mult = {"h": 3600, "d": 86400, "w": 604800, "m": 2_592_000, "y": 31_536_000}[m.group(2)]
        return _now() - int(m.group(1)) * mult
    for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d", "%Y-%m"):
        try:
            ts = datetime.strptime(v, fmt).timestamp()
            if end and fmt == "%Y-%m-%d":
                ts += 86400 - 1
            elif end and fmt == "%Y-%m":
                ts += 31 * 86400
            return ts
        except ValueError:
            continue
    return None


class Store:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(self.path, timeout=30, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA synchronous=NORMAL")
        self.conn.executescript(SCHEMA)
        self._vec_cache: dict[str, Any] = {"gen": -1}
        self.gen = 0
        self.conn.commit()

    # --- ingest ---------------------------------------------------------------------------

    def ingest(self, ep: dict[str, Any], trigger: str = "") -> dict[str, Any]:
        """Upsert one episode (full message list). Only segments whose text changed go pending."""
        eid = str(ep["id"])
        msgs = [m for m in ep.get("messages") or [] if (m.get("text") or "").strip()]
        segs = segment_messages(msgs)
        changed = 0
        with self.lock:
            c = self.conn
            row = c.execute("SELECT short FROM episodes WHERE id = ?", (eid,)).fetchone()
            started = min((m.get("ts") or 0 for m in msgs), default=ep.get("started")) or ep.get("started")
            ended = max((m.get("ts") or 0 for m in msgs), default=ep.get("ended")) or ep.get("ended")
            fields = {
                "machine": ep.get("machine"), "profile": ep.get("profile"), "kind": ep.get("kind"), "source": ep.get("source"),
                "ref": ep.get("ref"), "title": (ep.get("title") or "")[:200], "project": ep.get("project"),
                "started": started, "ended": ended, "n_msgs": len(msgs), "chars": sum(len(m.get("text") or "") for m in msgs),
                "updated": _now(), "meta": json.dumps(ep.get("meta") or {}),
            }
            if row:
                c.execute(f"UPDATE episodes SET {', '.join(k + ' = ?' for k in fields)} WHERE id = ?", (*fields.values(), eid))
            else:
                c.execute(
                    f"INSERT INTO episodes(id, short, {', '.join(fields)}) VALUES (?, ?, {', '.join('?' for _ in fields)})",
                    (eid, short_id(eid), *fields.values()),
                )
            if ep.get("finalized") or trigger in ("finalize", "compaction"):
                c.execute("UPDATE episodes SET finalized = 1 WHERE id = ?", (eid,))
            for i, seg in enumerate(segs):
                sid = f"{eid}#{i}"
                text = "\n".join(_fmt_msg(m) for m in seg)
                h = hashlib.sha1(text.encode()).hexdigest()
                old = c.execute("SELECT hash FROM segments WHERE id = ?", (sid,)).fetchone()
                if old and old["hash"] == h:
                    continue
                changed += 1
                s_start, s_end = seg[0].get("ts"), seg[-1].get("ts")
                if old:
                    c.execute("UPDATE segments SET started=?, ended=?, chars=?, hash=?, text=?, status='pending' WHERE id=?", (s_start, s_end, len(text), h, text, sid))
                else:
                    c.execute(
                        "INSERT INTO segments(id, episode_id, idx, started, ended, chars, hash, text, status) VALUES (?,?,?,?,?,?,?,?, 'pending')",
                        (sid, eid, i, s_start, s_end, len(text), h, text),
                    )
                c.execute("DELETE FROM chunks WHERE segment_id = ?", (sid,))
                for j, ch in enumerate(_chunks(text)):
                    c.execute("INSERT INTO chunks(segment_id, idx, text) VALUES (?,?,?)", (sid, j, ch))
            # segments past the end (transcript was rewound/shortened)
            for (sid,) in c.execute("SELECT id FROM segments WHERE episode_id = ? AND idx >= ?", (eid, len(segs))).fetchall():
                self._drop_segment(sid)
            if changed:
                c.execute("UPDATE episodes SET sum_status = 'pending' WHERE id = ?", (eid,))
                self.gen += 1
            c.commit()
        return {"id": eid, "memory": short_id(eid), "segments": len(segs), "changed": changed}

    def _drop_segment(self, sid: str) -> None:
        self.conn.execute("DELETE FROM chunks WHERE segment_id = ?", (sid,))
        self.conn.execute("DELETE FROM sums WHERE key = ?", (sid,))
        self.conn.execute("DELETE FROM segments WHERE id = ?", (sid,))

    def delete_episode(self, eid: str) -> None:
        with self.lock:
            for (sid,) in self.conn.execute("SELECT id FROM segments WHERE episode_id = ?", (eid,)).fetchall():
                self._drop_segment(sid)
            self.conn.execute("DELETE FROM sums WHERE key = ?", (eid,))
            self.conn.execute("DELETE FROM episodes WHERE id = ?", (eid,))
            self.conn.commit()
            self.gen += 1

    # --- background summaries + embeddings ---------------------------------------------

    def spent_today(self) -> float:
        start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
        return float(self.conn.execute("SELECT coalesce(sum(cost), 0) FROM usage WHERE ts >= ?", (start,)).fetchone()[0])

    def _log_usage(self, kind: str, res: dict[str, Any], ref: str) -> None:
        self.conn.execute(
            "INSERT INTO usage VALUES (?,?,?,?,?,?,?)",
            (_now(), kind, res.get("model"), res.get("in_tok", 0), res.get("out_tok", 0), res.get("cost", 0.0), ref),
        )

    def _ready(self, seg: sqlite3.Row, ep: sqlite3.Row, last_idx: int) -> bool:
        if seg["idx"] < last_idx or ep["finalized"]:
            return True  # closed segment, or the conversation ended / was compacted
        idle = _now() - float(ep["ended"] or 0) >= IDLE_BEFORE_SUMMARY
        if not seg["summarized_at"]:
            return idle
        grown = (seg["chars"] - (seg["sum_chars"] or 0)) >= GROWTH_RESUMMARY * max(seg["sum_chars"] or 1, 4000)
        return idle and grown

    def summarize_pending(self, budget_usd: float, max_items: int = 200, workers: int = 4) -> dict[str, Any]:
        """Summarise pending segments (LLM, or cheap extract for cron runs), then roll episodes up,
        then embed whatever lacks vectors. Stops when today's spend reaches ``budget_usd``."""
        from concurrent.futures import ThreadPoolExecutor

        done = skipped = 0
        with self.lock:
            rows = self.conn.execute(
                "SELECT s.*, e.kind, e.title AS ep_title, e.profile, e.source, e.project, e.finalized, e.ended AS ep_ended, "
                "(SELECT max(idx) FROM segments WHERE episode_id = s.episode_id) AS last_idx "
                "FROM segments s JOIN episodes e ON e.id = s.episode_id WHERE s.status = 'pending' ORDER BY e.ended DESC"
            ).fetchall()
        todo = []
        for r in rows:
            ep = {"finalized": r["finalized"], "ended": r["ep_ended"]}
            if self._ready(r, ep, r["last_idx"]):  # type: ignore[arg-type]
                todo.append(r)
        todo = todo[:max_items]

        def work(r: sqlite3.Row) -> tuple[sqlite3.Row, dict[str, Any] | None]:
            if r["kind"] == "cron":
                return r, _cron_extract(r)
            if self.spent_today() >= budget_usd:
                return r, None
            with self.lock:
                fails = self.conn.execute("SELECT count(*) FROM usage WHERE kind = 'summary-failed' AND ref = ? AND ts > ?", (r["id"], r["summarized_at"] or 0)).fetchone()[0]
            if fails >= 2:
                return r, _extract_fallback(r)
            return r, llm.summarize_segment(r["text"], title=r["ep_title"], meta=f"{r['source']} · profile {r['profile']}" + (f" · project {r['project']}" if r["project"] else ""), when=_when(r["started"], r["ended"]), model=SUMMARY_MODEL)

        with ThreadPoolExecutor(max_workers=workers) as pool:
            for r, res in pool.map(work, todo):
                if res is None or res.get("error"):
                    skipped += 1
                    if res is not None:
                        log.warning("summary failed for %s: %s", r["id"], res.get("error"))
                        if res.get("model"):
                            with self.lock:
                                self._log_usage("summary-failed", res, r["id"])
                    continue
                with self.lock:
                    if res.get("model"):
                        self._log_usage("summary", res, r["id"])
                    cur = self.conn.execute("SELECT hash FROM segments WHERE id = ?", (r["id"],)).fetchone()
                    if not cur or cur["hash"] != r["hash"]:
                        continue  # changed while we summarised; next pass
                    facts = "\n".join(f"- {f}" for f in res.get("facts") or [])
                    kw = ", ".join(res.get("keywords") or [])
                    self.conn.execute(
                        "UPDATE segments SET summary=?, facts=?, keywords=?, title=?, status='done', sum_chars=chars, summarized_at=?, emb=NULL WHERE id=?",
                        (res.get("summary") or "", facts, kw, res.get("title") or "", _now(), r["id"]),
                    )
                    body = f"{r['ep_title']} — {res.get('title') or ''}\n{res.get('summary') or ''}\n{facts}\n{kw}"
                    self.conn.execute("DELETE FROM sums WHERE key = ?", (r["id"],))
                    self.conn.execute("INSERT INTO sums(key, episode_id, body) VALUES (?,?,?)", (r["id"], r["episode_id"], body))
                    self.conn.commit()
                    done += 1
        rolled = self._rollup_episodes(budget_usd)
        embedded = self.embed_missing()
        with self.lock:
            self.gen += 1
            left = self.conn.execute("SELECT count(*) FROM segments WHERE status = 'pending'").fetchone()[0]
        return {"summarized": done, "skipped": skipped, "episodes_rolled": rolled, "embedded": embedded, "pending_left": left, "spent_today": round(self.spent_today(), 4)}

    def _rollup_episodes(self, budget_usd: float) -> int:
        n = 0
        with self.lock:
            eps = self.conn.execute(
                "SELECT e.* FROM episodes e WHERE e.sum_status = 'pending' AND NOT EXISTS "
                "(SELECT 1 FROM segments s WHERE s.episode_id = e.id AND s.status = 'pending')"
            ).fetchall()
        for e in eps:
            with self.lock:
                segs = self.conn.execute("SELECT idx, started, ended, title, summary, keywords FROM segments WHERE episode_id = ? ORDER BY idx", (e["id"],)).fetchall()
            if not segs:
                continue
            if len(segs) == 1 or e["kind"] == "cron":
                summary, kw, res = segs[-1]["summary"] or "", segs[-1]["keywords"] or "", None
            else:
                if self.spent_today() >= budget_usd:
                    continue
                parts = "\n\n".join(f"Part {s['idx'] + 1} ({_when(s['started'], s['ended'])}) {s['title'] or ''}: {s['summary']}" for s in segs[-40:])
                res = llm.summarize_episode(parts, title=e["title"], model=EPISODE_MODEL)
                if res.get("error"):
                    continue
                summary, kw = res.get("summary") or "", ", ".join(res.get("keywords") or [])
            with self.lock:
                if res:
                    self._log_usage("episode", res, e["id"])
                self.conn.execute("UPDATE episodes SET summary=?, keywords=?, sum_status='done', sum_chars=chars, emb=NULL WHERE id=?", (summary, kw, e["id"]))
                self.conn.execute("DELETE FROM sums WHERE key = ?", (e["id"],))
                if len(segs) > 1:
                    self.conn.execute("INSERT INTO sums(key, episode_id, body) VALUES (?,?,?)", (e["id"], e["id"], f"{e['title']}\n{summary}\n{kw}"))
                self.conn.commit()
            n += 1
        return n

    def embed_missing(self, batch: int = 96) -> int:
        total = 0
        jobs: list[tuple[str, str, str]] = []  # (table, key, text)
        with self.lock:
            for r in self.conn.execute(
                "SELECT s.id, s.title, s.summary, s.facts, s.started, e.title AS ep FROM segments s JOIN episodes e ON e.id = s.episode_id "
                "WHERE s.status = 'done' AND s.emb IS NULL"
            ):
                jobs.append(("segments", r["id"], f"{r['ep']} ({_day(r['started'])}) — {r['title']}\n{r['summary']}\n{r['facts']}"[:6000]))
            for r in self.conn.execute("SELECT id, title, summary, started FROM episodes WHERE sum_status='done' AND emb IS NULL AND (SELECT count(*) FROM segments WHERE episode_id = episodes.id) > 1"):
                jobs.append(("episodes", r["id"], f"{r['title']} ({_day(r['started'])})\n{r['summary']}"[:6000]))
            # full-text chunks: not for cron runs (their summaries suffice; BM25 still covers them)
            for r in self.conn.execute(
                "SELECT c.rowid, c.text, e.title, s.started FROM chunks c JOIN segments s ON s.id = c.segment_id "
                "JOIN episodes e ON e.id = s.episode_id WHERE c.emb IS NULL AND e.kind != 'cron'"
            ):
                jobs.append(("chunks", str(r["rowid"]), f"{r['title']} ({_day(r['started'])}): {r['text']}"))
        for i in range(0, len(jobs), batch):
            part = jobs[i : i + batch]
            res = llm.embed([t for _, _, t in part])
            if res.get("error"):
                break
            with self.lock:
                self._log_usage("embed", res, f"{len(part)} texts")
                for (table, key, _), vec in zip(part, res["vectors"], strict=False):
                    col = "rowid" if table == "chunks" else "id"
                    self.conn.execute(f"UPDATE {table} SET emb = ? WHERE {col} = ?", (_pack(vec), int(key) if table == "chunks" else key))
                self.conn.commit()
                self.gen += 1
            total += len(part)
        return total

    # --- recall -----------------------------------------------------------------------

    def _vectors(self) -> dict[str, Any]:
        if self._vec_cache["gen"] == self.gen:
            return self._vec_cache
        with self.lock:
            segs = [(r[0], _unpack(r[1])) for r in self.conn.execute("SELECT id, emb FROM segments WHERE emb IS NOT NULL")]
            eps = [(r[0], _unpack(r[1])) for r in self.conn.execute("SELECT id, emb FROM episodes WHERE emb IS NOT NULL")]
            chs = [(r[0], r[1], _unpack(r[2])) for r in self.conn.execute("SELECT rowid, segment_id, emb FROM chunks WHERE emb IS NOT NULL")]
        self._vec_cache = {"gen": self.gen, "segs": segs, "eps": eps, "chunks": chs}
        return self._vec_cache

    def _filters(self, f: dict[str, Any]) -> tuple[str, list[Any]]:
        where, args = [], []
        if f.get("since"):
            where.append("coalesce(s.ended, e.ended) >= ?")
            args.append(f["since"])
        if f.get("until"):
            where.append("coalesce(s.started, e.started) <= ?")
            args.append(f["until"])
        for col in ("profile", "machine", "project"):
            if f.get(col):
                where.append(f"e.{col} = ?")
                args.append(f[col])
        if f.get("source"):
            src = f["source"]
            if src in ("session", "cron", "chat", "project"):
                where.append("e.kind = ?")
            else:
                where.append("e.source = ?")
            args.append(src)
        if f.get("exclude_ref"):
            where.append("e.ref != ?")
            args.append(f["exclude_ref"])
        return (" AND ".join(where) or "1"), args

    def recall(self, query: str, limit: int = 5, **filters: Any) -> dict[str, Any]:
        t0 = _now()
        limit = max(1, min(int(limit or 5), 10))
        fsql, fargs = self._filters(filters)
        with self.lock:
            allowed = {r[0]: r[1] for r in self.conn.execute(f"SELECT s.id, s.episode_id FROM segments s JOIN episodes e ON e.id = s.episode_id WHERE {fsql}", fargs)}
        if not allowed:
            return {"query": query, "memories": [], "note": "no memories match those filters"}
        allowed_eps = set(allowed.values())
        lists: dict[str, list[str]] = {}
        best_chunk: dict[str, int] = {}
        qv = None
        er = llm.embed([query])
        if not er.get("error"):
            qv = _unpack(_pack(er["vectors"][0]))
            with self.lock:
                self._log_usage("query", er, "recall")
                self.conn.commit()
        if qv is not None:
            vc = self._vectors()
            seg_scores = [(sum(map(mul, qv, v)), sid) for sid, v in vc["segs"] if sid in allowed]
            ep_scores = [(sum(map(mul, qv, v)), eid) for eid, v in vc["eps"] if eid in allowed_eps]
            lists["vec_sum"] = [k for _, k in sorted(seg_scores + ep_scores, reverse=True)[:50]]
            ch = sorted(((sum(map(mul, qv, v)), rid, sid) for rid, sid, v in vc["chunks"] if sid in allowed), reverse=True)[:150]
            lists["vec_chunk"] = _dedupe([sid for _, _, sid in ch])[:50]
            for _, rid, sid in reversed(ch):
                best_chunk[sid] = rid
        fq = _fts_query(query)
        if fq:
            with self.lock:
                rows = self.conn.execute("SELECT s.key FROM sum_fts JOIN sums s ON s.rowid = sum_fts.rowid WHERE sum_fts MATCH ? ORDER BY bm25(sum_fts) LIMIT 200", (fq,)).fetchall()
                lists["bm25_sum"] = [r[0] for r in rows if r[0] in allowed or r[0] in allowed_eps][:50]
                rows = self.conn.execute("SELECT c.rowid, c.segment_id FROM chunk_fts JOIN chunks c ON c.rowid = chunk_fts.rowid WHERE chunk_fts MATCH ? ORDER BY bm25(chunk_fts) LIMIT 400", (fq,)).fetchall()
            hits = [(r[0], r[1]) for r in rows if r[1] in allowed]
            lists["bm25_chunk"] = _dedupe([sid for _, sid in hits])[:50]
            for rid, sid in reversed(hits[:150]):
                best_chunk[sid] = rid  # keyword hit makes the better snippet
        score: dict[str, float] = {}
        for keys in lists.values():
            w = 1.0
            for rank, k in enumerate(keys):
                score[k] = score.get(k, 0.0) + w / (RRF_K + rank + 1)
        ranked = sorted(score.items(), key=lambda kv: kv[1], reverse=True)
        out, per_ep = [], {}
        terms = [t.strip('"*') for t in (fq or "").split(" OR ")]
        with self.lock:
            for key, _score in ranked:
                is_ep = "#" not in key
                eid = key if is_ep else allowed.get(key)
                if not eid or per_ep.get(eid, 0) >= 2:
                    continue
                e = self.conn.execute("SELECT * FROM episodes WHERE id = ?", (eid,)).fetchone()
                if not e:
                    continue
                nseg = self.conn.execute("SELECT count(*) FROM segments WHERE episode_id = ?", (eid,)).fetchone()[0]
                if is_ep:
                    summ, when, mem = e["summary"], _when(e["started"], e["ended"]), e["short"]
                    if not summ:
                        continue
                    snippet = ""
                else:
                    s = self.conn.execute("SELECT * FROM segments WHERE id = ?", (key,)).fetchone()
                    summ = s["summary"] or _pending_preview(s["text"])
                    when = _when(s["started"], s["ended"])
                    mem = f"{e['short']}#{s['idx']}" if nseg > 1 else e["short"]
                    snippet = ""
                    rid = best_chunk.get(key)
                    if rid:
                        ct = self.conn.execute("SELECT text FROM chunks WHERE rowid = ?", (rid,)).fetchone()
                        snippet = _snip(ct[0], terms) if ct else ""
                per_ep[eid] = per_ep.get(eid, 0) + 1
                hit = {
                    "memory": mem,
                    "title": e["title"],
                    "when": when,
                    "where": f"{e['source']} @{e['profile']}" + (f" · project {e['project']}" if e["project"] else "") + f" ({e['machine']})",
                    "summary": _clip(summ, 600),
                }
                if snippet:
                    hit["match"] = snippet
                if nseg > 1 and not is_ep:
                    hit["part"] = f"{int(key.rsplit('#', 1)[1]) + 1} of {nseg}"
                out.append(hit)
                if len(out) >= limit:
                    break
        return {
            "query": query,
            "memories": out,
            "next": 'Details: hub action="read" memory="<memory>" query="<what you need>" (best passages of that conversation\'s full text).',
            "took_ms": int((_now() - t0) * 1000),
        }

    def _resolve(self, memory: str) -> tuple[sqlite3.Row | None, list[str]]:
        m = re.fullmatch(r"(m[0-9a-f]{8})(?:#(\d+))?", (memory or "").strip())
        if not m:
            return None, []
        e = self.conn.execute("SELECT * FROM episodes WHERE short = ?", (m.group(1),)).fetchone()
        if not e:
            return None, []
        if m.group(2) is not None:
            return e, [f"{e['id']}#{int(m.group(2))}"]
        return e, [r[0] for r in self.conn.execute("SELECT id FROM segments WHERE episode_id = ? ORDER BY idx", (e["id"],))]

    def read(self, memory: str, query: str | None = None, limit: int = 3, chunk: int | None = None) -> dict[str, Any]:
        """Drill into one memory: best ``limit`` passages for ``query`` (BM25 + vector), else the
        summary + facts and the opening/closing passages. Never the whole transcript."""
        limit = max(1, min(int(limit or 3), 6))
        with self.lock:
            e, sids = self._resolve(memory)
            if not e:
                return {"error": f"unknown memory {memory!r}; use an id from hub action=recall"}
            segs = {r["id"]: r for r in self.conn.execute(f"SELECT * FROM segments WHERE id IN ({','.join('?' * len(sids))})", sids)}
            rows = self.conn.execute(f"SELECT rowid, segment_id, idx, text, emb FROM chunks WHERE segment_id IN ({','.join('?' * len(sids))}) ORDER BY segment_id, idx", sids).fetchall()
        head = {
            "memory": memory,
            "title": e["title"],
            "when": _when(e["started"], e["ended"]),
            "where": f"{e['source']} @{e['profile']}" + (f" · project {e['project']}" if e["project"] else "") + f" ({e['machine']})",
            "origin": {"kind": e["kind"], "ref": e["ref"], "machine": e["machine"], "profile": e["profile"]},
        }
        if query or chunk is not None:
            pass  # the caller already saw the summary in recall; spend the budget on passages
        elif len(sids) == 1:
            s = segs.get(sids[0])
            if s is not None:
                head["summary"] = s["summary"] or e["summary"]
                if s["facts"]:
                    head["facts"] = _clip(s["facts"], 1200)
        else:
            head["summary"] = e["summary"]
            head["parts"] = [f"#{segs[k]['idx']} {_when(segs[k]['started'], segs[k]['ended'])} {segs[k]['title'] or ''}" for k in sids if k in segs][:30]
        if not rows:
            return head
        if chunk is not None:
            pick = [r for r in rows if r["rowid"] == int(chunk)]
        elif query:
            pick = self._rank_chunks(rows, query)[:limit]
        else:
            pick = rows[:1] + rows[-1:] if len(rows) > 1 else rows
        head["passages"] = [{"chunk": r["rowid"], "text": r["text"]} for r in sorted(pick, key=lambda r: r["rowid"])]
        head["next"] = f'Neighbouring passage: hub action="read" memory="{memory}" chunk=<chunk±1>. Original transcript: hub action="read" source="sessions" id="<origin.ref>" (Mac sessions only, capped).'
        return head

    def _rank_chunks(self, rows: list[sqlite3.Row], query: str) -> list[sqlite3.Row]:
        by_id = {r["rowid"]: r for r in rows}
        score: dict[int, float] = {}
        fq = _fts_query(query)
        if fq:
            with self.lock:
                ids = ",".join(str(i) for i in by_id)
                hits = self.conn.execute(f"SELECT rowid FROM chunk_fts WHERE chunk_fts MATCH ? AND rowid IN ({ids}) ORDER BY bm25(chunk_fts) LIMIT 30", (fq,)).fetchall()
            for rank, (rid,) in enumerate(hits):
                score[rid] = score.get(rid, 0) + 1 / (RRF_K + rank + 1)
        er = llm.embed([query])
        if not er.get("error"):
            qv = _unpack(_pack(er["vectors"][0]))
            vs = sorted(((sum(map(mul, qv, _unpack(r["emb"]))), r["rowid"]) for r in rows if r["emb"]), reverse=True)[:30]
            for rank, (_, rid) in enumerate(vs):
                score[rid] = score.get(rid, 0) + 1 / (RRF_K + rank + 1)
        if not score:
            return rows[:1]
        return [by_id[rid] for rid, _ in sorted(score.items(), key=lambda kv: kv[1], reverse=True)]

    # --- admin -------------------------------------------------------------------------

    def stats(self) -> dict[str, Any]:
        with self.lock:
            c = self.conn
            kinds = {r[0]: r[1] for r in c.execute("SELECT kind, count(*) FROM episodes GROUP BY kind")}
            seg = {r[0]: r[1] for r in c.execute("SELECT status, count(*) FROM segments GROUP BY status")}
            usage = {r[0]: {"calls": r[1], "in_tok": r[2], "out_tok": r[3], "usd": round(r[4] or 0, 4)} for r in c.execute("SELECT kind, count(*), sum(in_tok), sum(out_tok), sum(cost) FROM usage GROUP BY kind")}
            machines = {r[0]: r[1] for r in c.execute("SELECT machine, count(*) FROM episodes GROUP BY machine")}
            emb = c.execute("SELECT (SELECT count(*) FROM segments WHERE emb IS NOT NULL), (SELECT count(*) FROM chunks WHERE emb IS NOT NULL), (SELECT count(*) FROM chunks)").fetchone()
            last = c.execute("SELECT max(updated) FROM episodes").fetchone()[0]
        return {
            "episodes": kinds, "by_machine": machines, "segments": seg,
            "vectors": {"segments": emb[0], "chunks": emb[1], "chunks_total": emb[2]},
            "usage": usage, "spent_today_usd": round(self.spent_today(), 4),
            "last_ingest": _when(last, last), "db_mb": round(self.path.stat().st_size / 1e6, 1),
        }


def _dedupe(seq: Iterable[str]) -> list[str]:
    seen, out = set(), []
    for x in seq:
        if x not in seen:
            seen.add(x)
            out.append(x)
    return out


def _clip(text: str | None, cap: int) -> str:
    text = (text or "").strip()
    return text if len(text) <= cap else text[:cap].rsplit(" ", 1)[0] + " …"


def _snip(text: str, terms: list[str], width: int = 240) -> str:
    flat = re.sub(r"\s+", " ", text)
    low = flat.lower()
    pos = min((p for p in (low.find(t) for t in terms if t) if p >= 0), default=0)
    start = max(0, pos - width // 3)
    return ("…" if start else "") + flat[start : start + width] + ("…" if start + width < len(flat) else "")


def _pending_preview(text: str) -> str:
    return "(summary pending) " + _clip(re.sub(r"\s+", " ", text or ""), 400)


def _cron_extract(r: sqlite3.Row) -> dict[str, Any]:
    """Cron runs repeat the same prompt every time: summary = job + the run's own final output."""
    text = r["text"] or ""
    parts = re.split(r"\n(?=\[[^\]]*\] assistant: )", text)
    final = parts[-1].split("assistant: ", 1)[-1] if len(parts) > 1 else text[-1500:]
    final = re.sub(r"\s+", " ", final).strip()
    return {"title": f"{r['ep_title']} run {_day(r['started'])}", "summary": _clip(final, 600), "facts": [], "keywords": [r["ep_title"] or "cron"]}


def _extract_fallback(r: sqlite3.Row) -> dict[str, Any]:
    """After repeated LLM failures: an extractive summary (first user ask + last assistant reply)."""
    text = r["text"] or ""
    first = re.search(r"\] user: (.*?)(?=\n\[|$)", text, re.DOTALL)
    last = re.split(r"\n(?=\[[^\]]*\] assistant: )", text)[-1].split("assistant: ", 1)[-1]
    body = f"Asked: {_clip(first.group(1) if first else '', 300)} … Last reply: {_clip(re.sub(r'\s+', ' ', last), 400)}"
    return {"title": r["ep_title"], "summary": "(extractive) " + body, "facts": [], "keywords": []}
