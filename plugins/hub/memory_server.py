"""Memory server: the one long-term memory store, on hermes-cloud (tailnet HTTP + bearer token).

  POST /v1/ingest  {"episodes": [...], "trigger": "..."}   ← memory_ship.py on every machine
  POST /v1/recall  {"query", "limit", "since", "until", "profile", "source", "project", "machine"}
  POST /v1/read    {"memory", "query", "limit", "chunk"}
  POST /v1/kick    wake the summariser now
  GET  /v1/stats   counts, vectors, spend
  GET  /health     unauthenticated liveness

A background thread summarises/embeds pending segments every minute (or on kick), capped by a daily
USD budget. Run:  python memory_server.py  [--host 127.0.0.1 --host 100.79.225.119] [--port 4830]
"""

from __future__ import annotations

import argparse
import hmac
import json
import logging
import os
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
from memory_store import Store, parse_time

HUB_DIR = Path.home() / ".hermes" / "hub"
TOKEN_FILE = HUB_DIR / "memory.token"
DB = HUB_DIR / "memory.db"
DAILY_BUDGET = float(os.environ.get("HUB_MEMORY_DAILY_USD", "1.0"))
log = logging.getLogger("hub-memory")


def load_token() -> str:
    if not TOKEN_FILE.exists():
        HUB_DIR.mkdir(parents=True, exist_ok=True)
        TOKEN_FILE.write_text(secrets.token_urlsafe(32))
        TOKEN_FILE.chmod(0o600)
    return TOKEN_FILE.read_text().strip()


class Worker(threading.Thread):
    def __init__(self, store: Store):
        super().__init__(daemon=True, name="summariser")
        self.store = store
        self.wake = threading.Event()
        self.last: dict[str, Any] = {}

    def run(self) -> None:
        while True:
            try:
                res = self.store.summarize_pending(DAILY_BUDGET)
                self.last = {**res, "at": time.strftime("%H:%M:%S")}
                if res["summarized"] or res["embedded"] or res["episodes_rolled"]:
                    log.info("summariser %s", res)
                    if res["pending_left"] and res["summarized"]:
                        continue  # backlog: keep going
            except Exception:
                log.exception("summariser pass failed")
            self.wake.wait(60)
            self.wake.clear()


def make_handler(store: Store, token: str, worker: Worker) -> type[BaseHTTPRequestHandler]:
    class H(BaseHTTPRequestHandler):
        server_version = "hub-memory/1"

        def log_message(self, fmt: str, *args: Any) -> None:
            log.debug("%s " + fmt, self.address_string(), *args)

        def _send(self, code: int, obj: Any) -> None:
            body = json.dumps(obj, ensure_ascii=False, default=str).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _authed(self) -> bool:
            got = self.headers.get("Authorization", "").removeprefix("Bearer ").strip()
            if hmac.compare_digest(got, token):
                return True
            self._send(401, {"error": "unauthorized"})
            return False

        def do_GET(self) -> None:
            if self.path == "/health":
                return self._send(200, {"ok": True})
            if not self._authed():
                return
            if self.path == "/v1/stats":
                return self._send(200, {**store.stats(), "worker": worker.last, "daily_budget_usd": DAILY_BUDGET})
            self._send(404, {"error": "not found"})

        def do_POST(self) -> None:
            if not self._authed():
                return
            try:
                n = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._send(400, {"error": "bad json"})
            try:
                if self.path == "/v1/ingest":
                    res = [store.ingest(ep, body.get("trigger", "")) for ep in body.get("episodes") or []]
                    for eid in body.get("deleted") or []:
                        store.delete_episode(eid)
                    if any(r["changed"] for r in res) or body.get("trigger") in ("finalize", "compaction"):
                        worker.wake.set()
                    return self._send(200, {"ingested": len(res), "changed_segments": sum(r["changed"] for r in res)})
                if self.path == "/v1/recall":
                    q = (body.get("query") or "").strip()
                    if not q:
                        return self._send(400, {"error": "query required"})
                    filters = {k: body.get(k) for k in ("profile", "source", "project", "machine", "exclude_ref") if body.get(k)}
                    filters["since"] = parse_time(body.get("since"))
                    filters["until"] = parse_time(body.get("until"), end=True)
                    return self._send(200, store.recall(q, int(body.get("limit") or 5), **filters))
                if self.path == "/v1/read":
                    return self._send(200, store.read(body.get("memory") or "", body.get("query"), int(body.get("limit") or 3), body.get("chunk")))
                if self.path == "/v1/kick":
                    worker.wake.set()
                    return self._send(200, {"kicked": True})
            except Exception as exc:
                log.exception("request failed")
                return self._send(500, {"error": f"{type(exc).__name__}: {exc}"})
            self._send(404, {"error": "not found"})

    return H


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", action="append", default=None)
    ap.add_argument("--port", type=int, default=4830)
    a = ap.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    store = Store(DB)
    token = load_token()
    worker = Worker(store)
    worker.start()
    handler = make_handler(store, token, worker)
    servers = [ThreadingHTTPServer((h, a.port), handler) for h in (a.host or ["127.0.0.1"])]
    for s in servers[1:]:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    log.info("memory server on %s:%s (db %s)", ",".join(a.host or ["127.0.0.1"]), a.port, DB)
    servers[0].serve_forever()


if __name__ == "__main__":
    main()
