#!/usr/bin/env python3
"""CLI the daily triage agent uses to read mail and publish the Inbox digest.

  inbox_tool.py collect                 fetch today's inbox threads -> data/batch.json, print compact list
  inbox_tool.py thread THREAD_ID        print a full thread (quoted history stripped)
  inbox_tool.py voice [--n 25]          print recent sent replies for voice calibration
  inbox_tool.py commit DECISIONS.json   create/update Gmail drafts and write data/digest.json

Read + draft only: this tool never sends, archives, or deletes mail.
"""

from __future__ import annotations

import argparse
import json
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore", category=FutureWarning)
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import inbox_core as core


def _compact(batch: dict) -> str:
    lines = [
        f"Inbox batch for {batch['account']} — query `{batch['query']}` — {batch['scanned']} threads"
        + (" (TRUNCATED: more threads exist)" if batch["truncated"] else ""),
        f"Full records: {core.BATCH_PATH}",
        "",
        "id | thread_id | received | from | subject | flags | snippet",
    ]
    for it in batch["items"]:
        flags = ",".join(
            f
            for f, on in (
                ("unread", it["unread"]),
                ("bulk", it["bulk"]),
                ("you-replied-last", it["last_from_me"]),
                (f"{it['message_count']}msgs", it["message_count"] > 1),
                *((c.removeprefix("CATEGORY_").lower(), True) for c in it["gmail_labels"] if c.startswith("CATEGORY_")),
            )
            if on
        )
        snippet = it["snippet"][: 90 if it["bulk"] else 200]
        lines.append(
            f"{it['id']} | {it['thread_id']} | {it['received'][:16]} | {it['from_name']} <{it['from_email']}> | "
            f"{it['subject'][:120]} | {flags} | {snippet}"
        )
    return "\n".join(lines)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("collect")
    c.add_argument("--query", default=core.DEFAULT_QUERY)
    c.add_argument("--max", type=int, default=core.MAX_THREADS)
    t = sub.add_parser("thread")
    t.add_argument("thread_id")
    v = sub.add_parser("voice")
    v.add_argument("--n", type=int, default=25)
    m = sub.add_parser("commit")
    m.add_argument("decisions", type=Path)
    args = p.parse_args()

    if args.cmd == "collect":
        print(_compact(core.collect(args.query, args.max)) + core._reply_language_line())
    elif args.cmd == "thread":
        view = core.thread_view(args.thread_id, per_message_limit=4000)
        print(f"Subject: {view['subject']}\n")
        for msg in view["messages"]:
            who = "YOU" if msg["from_me"] else f"{msg['from_name']} <{msg['from_email']}>"
            att = f"  [attachments: {', '.join(msg['attachments'])}]" if msg["attachments"] else ""
            print(f"--- {msg['date'][:16]}  {who}  to: {msg['to']}{att}\n{msg['body']}\n")
    elif args.cmd == "voice":
        for s in core.sent_samples(args.n):
            print(f"--- to: {s['to']}  subject: {s['subject']}\n{s['body']}\n")
    elif args.cmd == "commit":
        digest = core.commit(json.loads(args.decisions.read_text(encoding="utf-8")))
        drafts = sum(1 for it in digest["items"] if it["draft"])
        print(
            json.dumps(
                {
                    "ok": True,
                    "digest": str(core.DIGEST_PATH),
                    "counts": digest["counts"],
                    "drafts": drafts,
                    "errors": digest["coverage"]["errors"],
                },
                indent=2,
            )
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
