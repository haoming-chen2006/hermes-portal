"""Hub plugin: registers the ``hub`` tool (read-only global memory over all agents and stores)."""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import hub_core

# owner_name, owner_pronouns ("he/him/his") and hub_scope (where the agents run) from portal.yaml.
_PRONOUNS = [w.strip().lower() for w in str(hub_core.SETTINGS.get("owner_pronouns") or "").split("/")]
_THEIR = _PRONOUNS[2] if len(_PRONOUNS) == 3 and _PRONOUNS[2] else "their"
_SCOPE = str(hub_core.SETTINGS.get("hub_scope") or "").strip()

SCHEMA = {
    "name": "hub",
    "description": (
        (f"{hub_core.OWNER}'s" if hub_core.OWNER else "The user's")
        + f" global memory across all {_THEIR} Hermes agents (every profile{', ' + _SCOPE if _SCOPE else ''}). Two layers: "
        "action=recall — long-term memory: semantic+keyword search over summaries of every past conversation "
        "(sessions incl. compacted parts, project chats, Chat page, cron runs); pass a natural-language query "
        "(+ optional since/until like '30d' or '2026-11-01', profile, project) → a few ranked memories with "
        "summaries; then action=read memory=<id> query=<detail> → only the best passages of that conversation's "
        "full text. action=search — exact keywords over every store (sessions, chats, Kanban cards, email "
        "digest, paper notes, schedule, reports) → snippets; action=read chunk=<chunk> opens one. Listings: "
        "schedule, email, paper, projects, artifacts, recent, overview. Never load whole transcripts."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["recall", "search", "read", "schedule", "email", "paper", "projects", "artifacts", "recent", "overview"],
            },
            "query": {"type": "string", "description": "recall: what you want to remember, in words; search: keywords; read memory=: the detail you need; email/paper: filter."},
            "memory": {"type": "string", "description": "read: a memory id from recall (e.g. m1a2b3c4d or m1a2b3c4d#2)."},
            "since": {"type": "string", "description": "recall: only conversations active since — '7d', '3w', '2m', or YYYY-MM-DD."},
            "until": {"type": "string", "description": "recall: only conversations active until (same formats)."},
            "project": {"type": "string", "description": "recall: project slug (e.g. cs-161); artifacts: project filter."},
            "source": {
                "type": "string",
                "enum": ["all", "sessions", "chat", "projects", "cards", "email", "paper", "schedule", "reports"],
                "description": "Restrict search/recent; with id for a whole-item read.",
            },
            "chunk": {"type": "string", "description": "read: the `chunk` of a search hit, or a passage number within a memory (with memory=)."},
            "id": {"type": "string", "description": "read: item id from a hit (whole item, capped)."},
            "profile": {"type": "string", "description": "Limit to one agent profile (e.g. manager, slides-worker)."},
            "sort": {"type": "string", "enum": ["relevance", "recent"], "description": "search order (default relevance)."},
            "limit": {"type": "integer", "description": "Max hits (default 8, max 25)."},
        },
        "required": ["action"],
    },
}


def _handler(args: dict, **ctx: object) -> str:
    args = dict(args or {})
    action = args.pop("action", "overview")
    if ctx.get("session_id"):
        args["exclude_session"] = str(ctx["session_id"])
    return json.dumps(hub_core.run(action, **args), ensure_ascii=False, default=str)


_SHIP = Path(__file__).resolve().parent / "memory_ship.py"


def _ship_in_background(trigger: str, session_id: object) -> None:
    """Hand a finished/compacted session to the long-term memory server without blocking the agent."""
    if not session_id or not (hub_core.ROOT / "hub" / "memory.json").exists():
        return
    import subprocess
    import time

    try:
        with open(hub_core.ROOT / "hub" / "hook.log", "a") as fh:  # tiny audit trail of hook ships
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} {trigger} {session_id}\n")
        subprocess.Popen(
            [sys.executable, str(_SHIP), "--trigger", trigger, "--session", str(session_id), "--quiet"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
        )
    except OSError:
        pass  # the periodic ship picks it up


_last_turn_ship: dict[str, float] = {}


def _on_turn_end(**kw: object) -> None:
    """on_session_end fires after every turn (one-shots, gateway, CLI alike); ship at most every
    2 minutes per session — the server only re-summarises once a conversation is idle or has grown."""
    import time

    sid = str(kw.get("session_id") or "")
    now = time.time()
    if not sid or now - _last_turn_ship.get(sid, 0) < 120:
        return
    _last_turn_ship[sid] = now
    _ship_in_background("turn", sid)


def _on_finalize(**kw: object) -> None:
    _ship_in_background("finalize", kw.get("old_session_id") or kw.get("session_id"))


def _on_compaction(**kw: object) -> None:
    _ship_in_background("compaction", kw.get("session_id") or kw.get("old_session_id"))


def register(ctx) -> None:
    ctx.register_hook("on_session_end", _on_turn_end)
    ctx.register_hook("on_session_finalize", _on_finalize)
    ctx.register_hook("post_compaction", _on_compaction)
    ctx.register_tool(name="hub", toolset="hub", schema=SCHEMA, handler=_handler, emoji="🗂️",
                      description="Global read-only hub over all agents' sessions, chats, email, paper, schedule, artifacts")
