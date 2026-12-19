#!/usr/bin/env python3
"""Publish StudyHelper outputs to Studio so they open on the spot inside the Hermes Webapp.

  studio.py publish FILE --title "Binary search explainer" [--id EXISTING_ID] [--description ..] [--note ..]
      Copies FILE (.html page or .mp4 video) into the Studio store and prints JSON plus the
      markdown link to paste into the reply. Re-publishing the same file (or --id ID) adds a new
      version to the same artifact/link; --new forces a separate artifact.
  studio.py list [--limit 20]
  studio.py link ID

Standard library only; works with any python3.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import studio_core as core


def _duration(path: Path) -> float | None:
    ffprobe = shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe"
    try:
        out = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                str(path),
            ],
            capture_output=True,
            text=True,
            timeout=30,
            check=True,
        ).stdout.strip()
        return float(out)
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def _markdown(res: dict) -> str:
    icon = "▶" if res["kind"] == "video" else "✦"
    label = "Watch" if res["kind"] == "video" else "Open"
    return f"[{icon} {label}: {res['title']}]({res['link']})"


def main() -> int:
    ap = argparse.ArgumentParser(
        prog="studio.py",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("publish")
    p.add_argument("file")
    p.add_argument("--title", required=True)
    p.add_argument("--id", dest="artifact_id")
    p.add_argument("--description", default="")
    p.add_argument("--note", default="")
    p.add_argument(
        "--new",
        action="store_true",
        help="separate artifact even if this file was published before",
    )
    p_list = sub.add_parser("list")
    p_list.add_argument("--limit", type=int, default=20)
    p_link = sub.add_parser("link")
    p_link.add_argument("artifact_id")
    args = ap.parse_args()

    if args.cmd == "publish":
        path = Path(args.file).expanduser()
        duration = (
            _duration(path) if core.KINDS.get(path.suffix.lower()) == "video" else None
        )
        try:
            res = core.publish(
                path,
                args.title,
                args.artifact_id,
                args.description,
                args.note,
                duration=duration,
                new=args.new,
            )
        except (OSError, ValueError) as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        res["markdown"] = _markdown(res)
        print(json.dumps(res, indent=2, ensure_ascii=False))
        print(f"\nPaste this line into your reply:\n{res['markdown']}")
        return 0
    if args.cmd == "list":
        for m in core.list_all(args.limit):
            print(
                f"{m['id']}\t{m['kind']}\tv{m['version']}\t{m['title']}\t{core.link_for(m['id'])}"
            )
        return 0
    meta = core.load(args.artifact_id) if core.valid_id(args.artifact_id) else None
    if meta is None:
        print(f"error: no artifact {args.artifact_id!r}", file=sys.stderr)
        return 1
    print(_markdown({**core.public_meta(meta), "link": core.link_for(meta["id"])}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
