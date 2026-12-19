"""``hub`` command line: thin argparse front end over hub_core.run (prints JSON)."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
_agent = Path.home() / ".hermes" / "hermes-agent"
if not (_agent / "venv").is_dir():  # self-contained install (server): load Hermes's dependency paths
    sys.path.insert(1, str(_agent))
    try:
        import hermes_bootstrap  # noqa: F401
    except Exception:
        pass
import hub_core


def main() -> int:
    p = argparse.ArgumentParser(prog="hub", description="Read-only global hub over all Hermes agents and stores.")
    p.add_argument("action", nargs="?", default="overview", choices=["overview", "recall", "memory-stats", "ship", "search", "recent", "read", "schedule", "email", "paper", "projects", "artifacts"])
    p.add_argument("args", nargs="*", help="recall/search: query words · read: SOURCE ID | chunk KEY | memory ID [detail words] · email/paper/artifacts: filter")
    p.add_argument("--since")
    p.add_argument("--until")
    p.add_argument("--project")
    p.add_argument("--source")
    p.add_argument("--profile")
    p.add_argument("--limit", type=int)
    p.add_argument("--sort", choices=["relevance", "recent"])
    a = p.parse_args()
    kw: dict = {"source": a.source, "profile": a.profile, "limit": a.limit, "sort": a.sort, "since": a.since, "until": a.until, "project": a.project}
    if a.action == "ship":
        import memory_ship

        out = memory_ship.ship("manual")
        json.dump(out, sys.stdout, indent=1)
        sys.stdout.write("\n")
        return 1 if "error" in out else 0
    if a.action == "memory-stats":
        a.action = "memory_stats"
    if a.action == "read" and a.args[:1] == ["memory"] and len(a.args) >= 2:
        kw.update(memory=a.args[1], query=" ".join(a.args[2:]) or None)
    elif a.action == "read":
        if len(a.args) < 2:
            p.error("read needs SOURCE ID, e.g. hub read cards t_1234abcd")
        if a.args[0] == "chunk":
            kw.update(chunk=a.args[1])
        else:
            kw.update(source=a.args[0], id=a.args[1])
    elif a.args:
        kw["query"] = " ".join(a.args)
    out = hub_core.run(a.action, **{k: v for k, v in kw.items() if v is not None})
    json.dump(out, sys.stdout, indent=1, ensure_ascii=False, default=str)
    sys.stdout.write("\n")
    return 1 if "error" in out else 0


if __name__ == "__main__":
    raise SystemExit(main())
