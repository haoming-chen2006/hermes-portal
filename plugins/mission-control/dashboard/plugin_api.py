"""Projects (Mission Control) — backend routes, mounted at /api/plugins/mission-control/.

A read/launch surface over infrastructure Hermes already has; it owns no state of its own:

- Teams are Kanban Swarm v1 graphs (``hermes_cli.kanban_swarm``): a root card that doubles as
  the team's shared blackboard, parallel worker cards, a verifier and a synthesizer.
- The team thread is the root card's comment stream (blackboard posts + human messages).
- Workers are Hermes profiles. Onboarding clones an existing worker profile through
  ``hermes_cli.profiles.create_profile`` (the same call ``POST /api/profiles`` makes), then
  mirrors the template's shared wiring (symlinked memories / Google tokens, external skill dirs).
- Preloaded skills are the profile's ``skills.auto_load`` list.
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import urllib.error
import urllib.request
from collections.abc import Iterable, Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

import hermes_yaml as yaml
from fastapi import APIRouter, HTTPException, Query
from hermes_cli import kanban_db as kb
from hermes_cli import kanban_db_connect as kbc
from hermes_cli import kanban_swarm as ks
from pydantic import BaseModel, Field

log = logging.getLogger(__name__)

router = APIRouter()

PLUGIN_ID = "mission-control"
HUMAN_AUTHOR = (os.environ.get("USER") or "you").strip() or "you"
ORCHESTRATOR = "default"
TOPOLOGY_PREFIX = ks.BLACKBOARD_PREFIX + '{"key": "topology"'
PROTOCOL_MARKER = "\n\n## Swarm protocol"
ACTIVE_STATUSES = ("running", "review")
WAITING_STATUSES = ("ready", "todo", "scheduled", "triage")
TEAM_LIMIT = 40
SHARED_LINK_NAMES = (
    "memories",
    "google_token.json",
    "google_client_secret.json",
    "google_oauth_pending.json",
)
PRIVATE_PROFILE_FILES = frozenset(
    {"config.yaml", ".env", "SOUL.md", "profile.yaml", "state.db"}
)
TEXT_ARTIFACT_SUFFIXES = (
    ".md",
    ".markdown",
    ".txt",
    ".json",
    ".csv",
    ".html",
    ".py",
    ".yaml",
    ".yml",
)
ARTIFACT_INLINE_BYTES = 96 * 1024
LOG_TAIL_BYTES = 24 * 1024
PLAN_TIMEOUT_SECONDS = 120

_DISPATCH_NUDGE_SECONDS = 8.0
_last_nudge: dict[str, float] = {}
_nudge_lock = threading.Lock()

_SKILL_CACHE_SECONDS = 60.0
_skill_cache: dict[str, tuple[float, float, int]] = {}


# --- boards / connections ----------------------------------------------------


def _resolve_board(board: str | None) -> str:
    """Normalise ``board`` (400 malformed / 404 unknown or archived); omitted = the current board."""
    if not board:
        return kb.get_current_board() or kb.DEFAULT_BOARD
    try:
        slug = kb._normalize_board_slug(board) or kb.DEFAULT_BOARD
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    if slug != kb.DEFAULT_BOARD and (
        not kb.board_exists(slug) or kb.read_board_metadata(slug).get("archived")
    ):
        raise HTTPException(status_code=404, detail=f"board {slug!r} does not exist")
    return slug


@contextmanager
def _board_conn(board: str) -> Iterator[sqlite3.Connection]:
    try:
        kb.init_db(board=board)
    except (sqlite3.Error, OSError) as exc:  # a fresh board self-heals on first write
        log.warning("mission-control: init_db(%s) failed: %s", board, exc)
    with closing(kbc.connect(board=board)) as conn:
        yield conn


def _live_boards() -> list[dict[str, Any]]:
    out = []
    for meta in kb.list_boards(include_archived=False):
        out.append(
            {
                "slug": meta.get("slug"),
                "name": meta.get("name") or meta.get("slug"),
                "icon": meta.get("icon") or "",
                "color": meta.get("color") or "",
            }
        )
    return out


def _nudge_dispatch(board: str) -> None:
    """Skip the dispatcher's 60 s tick when a team has a card ready to run (throttled per board).
    Same call as the Kanban plugin's ``POST /dispatch``; the board's dispatch lock arbitrates."""
    now = time.monotonic()
    with _nudge_lock:
        if now - _last_nudge.get(board, 0.0) < _DISPATCH_NUDGE_SECONDS:
            return
        _last_nudge[board] = now
    try:
        from hermes_cli import kanban_db_dispatch as kbd

        with _board_conn(board) as conn:
            kbd.dispatch_once(conn, max_spawn=8, board=board)
    except (sqlite3.Error, OSError, RuntimeError, ValueError) as exc:
        log.info("mission-control: dispatch nudge on %s failed: %s", board, exc)


# --- team (swarm) model --------------------------------------------------------


def _topologies(
    conn: sqlite3.Connection, limit: int = TEAM_LIMIT
) -> list[tuple[str, dict[str, Any]]]:
    """``[(root_id, topology)]`` newest first, read from the roots' ``topology`` blackboard posts."""
    rows = conn.execute(
        "SELECT task_id, body FROM task_comments WHERE body LIKE ? ORDER BY id DESC",
        (TOPOLOGY_PREFIX + "%",),
    ).fetchall()
    seen: set[str] = set()
    out: list[tuple[str, dict[str, Any]]] = []
    for row in rows:
        root_id = row["task_id"]
        if root_id in seen:
            continue
        try:
            payload = json.loads(row["body"][len(ks.BLACKBOARD_PREFIX) :])
        except (ValueError, TypeError):
            continue
        topo = payload.get("value") if isinstance(payload, dict) else None
        if not isinstance(topo, dict) or not topo.get("worker_ids"):
            continue
        seen.add(root_id)
        out.append((root_id, topo))
        if len(out) >= limit:
            break
    return out


def _strip_protocol(body: str | None) -> str:
    text = body or ""
    cut = text.find(PROTOCOL_MARKER)
    return (text[:cut] if cut != -1 else text).strip()


def _node_ids(topo: dict[str, Any]) -> list[tuple[str, str]]:
    ids = [(str(t), "worker") for t in topo.get("worker_ids") or [] if t]
    if topo.get("verifier_id"):
        ids.append((str(topo["verifier_id"]), "verifier"))
    if topo.get("synthesizer_id"):
        ids.append((str(topo["synthesizer_id"]), "synthesizer"))
    return ids


def _team_state(root: kb.Task, nodes: list[dict[str, Any]]) -> tuple[str, str]:
    """``(state, phase)``: state drives colour (done/blocked/running/queued/archived), phase is the label."""
    if root.status == "archived":
        return "archived", "Archived"
    by_role: dict[str, list[dict[str, Any]]] = {}
    for n in nodes:
        by_role.setdefault(n["role"], []).append(n)
    workers = by_role.get("worker", [])
    verifier = (by_role.get("verifier") or [None])[0]
    synth = (by_role.get("synthesizer") or [None])[0]
    statuses = [n["status"] for n in nodes]
    if synth and synth["status"] == "done":
        return "done", "Delivered"
    if "blocked" in statuses:
        return "blocked", "Needs attention"
    done_workers = sum(1 for w in workers if w["status"] == "done")
    if done_workers < len(workers):
        phase = f"Workers {done_workers}/{len(workers)}"
    elif verifier and verifier["status"] != "done":
        phase = "Verifying"
    else:
        phase = "Synthesizing"
    if any(s in ACTIVE_STATUSES for s in statuses) or any(
        s == "done" for s in statuses
    ):
        return "running", phase
    return "queued", "Queued"


def _node_dict(
    task: kb.Task, role: str, summary: str | None, run_started: int | None
) -> dict[str, Any]:
    return {
        "id": task.id,
        "role": role,
        "title": task.title,
        "assignee": task.assignee,
        "status": task.status,
        "created_at": task.created_at,
        "started_at": task.started_at,
        "completed_at": task.completed_at,
        "run_started_at": run_started,
        "summary": summary,
        "last_error": task.last_failure_error,
        "skills": task.skills or [],
    }


def _team(
    conn: sqlite3.Connection, root_id: str, topo: dict[str, Any], board: str
) -> dict[str, Any] | None:
    root = kb.get_task(conn, root_id)
    if root is None:
        return None
    pairs = _node_ids(topo)
    ids = [tid for tid, _ in pairs]
    summaries = kb.latest_summaries(conn, ids)
    started = kb.current_run_started_ats(conn, ids)
    nodes = []
    for tid, role in pairs:
        task = kb.get_task(conn, tid)
        if task is not None:
            nodes.append(_node_dict(task, role, summaries.get(tid), started.get(tid)))
    state, phase = _team_state(root, nodes)
    goal = str(
        topo.get("goal") or _strip_protocol(root.body).split("Goal:", 1)[-1]
    ).strip()
    done = sum(1 for n in nodes if n["status"] == "done")
    last_activity = conn.execute(
        f"SELECT MAX(created_at) AS t FROM task_events WHERE task_id IN ({','.join('?' * (len(ids) + 1))})",
        [root_id, *ids],
    ).fetchone()["t"]
    synth = next((n for n in nodes if n["role"] == "synthesizer"), None)
    comment_count = conn.execute(
        "SELECT COUNT(*) AS n FROM task_comments WHERE task_id = ?", (root_id,)
    ).fetchone()["n"]
    return {
        "id": root_id,
        "board": board,
        "title": root.title.removeprefix("Swarm: ").strip(),
        "goal": goal,
        "created_at": root.created_at,
        "created_by": root.created_by,
        "state": state,
        "phase": phase,
        "progress": {"done": done, "total": len(nodes)},
        "nodes": nodes,
        "last_activity_at": last_activity or root.created_at,
        "result_preview": (synth or {}).get("summary") if state == "done" else None,
        "message_count": max(0, int(comment_count) - 1),
    }


def _thread(
    conn: sqlite3.Connection, root_id: str, node_ids: list[str]
) -> list[dict[str, Any]]:
    """The team's shared thread: root-card comments (blackboard + human), oldest first. Direct
    messages to a single card ride along, tagged with their target."""
    entries = []
    targets = [root_id, *node_ids]
    rows = conn.execute(
        f"SELECT id, task_id, author, body, created_at FROM task_comments WHERE task_id IN "
        f"({','.join('?' * len(targets))}) ORDER BY created_at ASC, id ASC",
        targets,
    ).fetchall()
    for row in rows:
        body = row["body"] or ""
        entry: dict[str, Any] = {
            "id": row["id"],
            "author": row["author"],
            "created_at": row["created_at"],
            "task_id": row["task_id"],
            "to": None if row["task_id"] == root_id else row["task_id"],
            "kind": "message",
            "body": body,
        }
        if body.startswith(ks.BLACKBOARD_PREFIX):
            try:
                payload = json.loads(body[len(ks.BLACKBOARD_PREFIX) :])
            except ValueError:
                payload = None
            if isinstance(payload, dict) and isinstance(payload.get("key"), str):
                entry.update(
                    kind="blackboard",
                    key=payload["key"],
                    value=payload.get("value"),
                    source=payload.get("from"),
                    body="",
                )
        entries.append(entry)
    return entries


def _artifacts(conn: sqlite3.Connection, task_id: str) -> list[dict[str, Any]]:
    out = []
    for att in kb.list_attachments(conn, task_id):
        item: dict[str, Any] = {
            "id": att.id,
            "filename": att.filename,
            "size": att.size,
            "content_type": att.content_type,
            "content": None,
        }
        path = Path(att.stored_path)
        if (
            att.filename.lower().endswith(TEXT_ARTIFACT_SUFFIXES)
            and att.size <= ARTIFACT_INLINE_BYTES
        ):
            try:
                item["content"] = path.read_text(encoding="utf-8", errors="replace")
            except OSError:
                pass
        out.append(item)
    return out


# --- workers (profiles) ------------------------------------------------------


def _profiles_root() -> Path:
    from hermes_constants import get_default_hermes_root

    return get_default_hermes_root()


def _load_yaml(path: Path) -> dict[str, Any]:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8-sig")) or {}
    except (OSError, ValueError, yaml.YAMLError):
        return {}
    return data if isinstance(data, dict) else {}


def _portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    return _load_yaml(_profiles_root() / "portal.yaml")


def _reply_language_line() -> str:
    """'' for English; an instruction line when display.language is Chinese."""
    display = _load_yaml(_profiles_root() / "config.yaml").get("display")
    lang = str(display.get("language") or "") if isinstance(display, dict) else ""
    lang = lang.strip().lower().replace("_", "-")
    if not lang.startswith("zh"):
        return ""
    traditional = any(tag in lang for tag in ("hant", "-tw", "-hk", "-mo"))
    name = (
        "Traditional Chinese (繁體中文)"
        if traditional
        else "Simplified Chinese (简体中文)"
    )
    return (
        f"\n\nWrite your reply in {name}. Keep code, commands, file paths, ids, "
        "links and JSON keys exactly as they are."
    )


def _skill_dirs(profile_dir: Path, cfg: dict[str, Any]) -> list[Path]:
    skills = cfg.get("skills") if isinstance(cfg.get("skills"), dict) else {}
    dirs = [profile_dir / "skills"]
    for raw in skills.get("external_dirs") or []:
        if isinstance(raw, str) and raw.strip():
            dirs.append(Path(os.path.expandvars(os.path.expanduser(raw.strip()))))
    return dirs


def _skill_name(skill_md: Path) -> str:
    """The frontmatter ``name`` (what the skill loads as), else the directory name."""
    try:
        with skill_md.open(encoding="utf-8", errors="replace") as fh:
            head = [next(fh, "") for _ in range(12)]
    except OSError:
        return skill_md.parent.name
    if head and head[0].strip() == "---":
        for line in head[1:]:
            if line.strip() == "---":
                break
            key, _, value = line.partition(":")
            if key.strip() == "name" and value.strip():
                return value.strip().strip("'\"")
    return skill_md.parent.name


def _skill_count(profile_dir: Path, cfg: dict[str, Any]) -> int:
    """Distinct skill names across the profile's own skills and its external dirs, minus disabled.
    Cached per profile on the config mtime; the per-skill list comes from core ``/api/skills``."""
    key = str(profile_dir)
    try:
        mtime = (profile_dir / "config.yaml").stat().st_mtime
    except OSError:
        mtime = 0.0
    hit = _skill_cache.get(key)
    now = time.monotonic()
    if hit and hit[1] == mtime and now - hit[0] < _SKILL_CACHE_SECONDS:
        return hit[2]
    names: set[str] = set()
    for root in _skill_dirs(profile_dir, cfg):
        if not root.is_dir():
            continue
        for skill_md in root.rglob("SKILL.md"):
            if any(part.startswith(".") for part in skill_md.relative_to(root).parts):
                continue
            names.add(_skill_name(skill_md))
    skills = cfg.get("skills") if isinstance(cfg.get("skills"), dict) else {}
    disabled = {str(s) for s in skills.get("disabled") or []}
    count = len(names - disabled)
    _skill_cache[key] = (now, mtime, count)
    return count


def _worker_dict(name: str, profile_dir: Path, *, is_default: bool) -> dict[str, Any]:
    cfg = _load_yaml(profile_dir / "config.yaml")
    meta = _load_yaml(profile_dir / "profile.yaml")
    model = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    skills = cfg.get("skills") if isinstance(cfg.get("skills"), dict) else {}
    ui_meta = meta.get("ui_meta") if isinstance(meta.get("ui_meta"), dict) else {}
    mc_meta = (
        ui_meta.get(PLUGIN_ID) if isinstance(ui_meta.get(PLUGIN_ID), dict) else None
    )
    links = {n: (profile_dir / n).is_symlink() for n in SHARED_LINK_NAMES}
    return {
        "name": name,
        "display_name": str(meta.get("display_name") or "").strip(),
        "description": str(meta.get("description") or "").strip(),
        "model": str(model.get("default") or "") or None,
        "provider": str(model.get("provider") or "") or None,
        "provider_choice": _provider_choice(model),
        "is_default": is_default,
        "skill_count": _skill_count(profile_dir, cfg),
        "auto_load": [str(s) for s in skills.get("auto_load") or [] if str(s).strip()],
        "external_dirs": [str(s) for s in skills.get("external_dirs") or []],
        "shared_memory": links["memories"],
        "google_linked": links["google_token.json"],
        "onboarded": mc_meta,
    }


TEMPLATE_PREFIX = "template-"


def _is_template(name: str) -> bool:
    return name.startswith(TEMPLATE_PREFIX)


def _roster(
    include_default: bool = False, include_templates: bool = False
) -> list[dict[str, Any]]:
    """Profiles that can join teams. ``template-*`` profiles are onboarding blueprints, not crew."""
    root = _profiles_root()
    out = []
    if include_default:
        out.append(_worker_dict(ORCHESTRATOR, root, is_default=True))
    profiles_dir = root / "profiles"
    if profiles_dir.is_dir():
        for entry in sorted(profiles_dir.iterdir(), key=lambda p: p.name):
            if entry.is_dir() and (entry / "config.yaml").is_file():
                if _is_template(entry.name) and not include_templates:
                    continue
                out.append(_worker_dict(entry.name, entry, is_default=False))
    return out


def _templates() -> list[dict[str, Any]]:
    """Onboarding blueprints: ``template-*`` profiles first, then any wired worker."""
    wired = [w for w in _roster(include_templates=True) if w["external_dirs"]]
    wired.sort(
        key=lambda w: (
            not _is_template(w["name"]),
            bool(re.search(r"review|verif", w["name"])),
            w["name"],
        )
    )
    return [
        {
            "name": w["name"],
            "description": w.get("description", ""),
            "auto_load": w.get("auto_load", []),
        }
        for w in wired
    ]


def _worker_activity(names: list[str]) -> dict[str, dict[str, Any]]:
    """Per worker: the card it holds right now (any board) and the last one it finished."""
    activity: dict[str, dict[str, Any]] = {
        n: {"current": None, "last": None, "done": 0} for n in names
    }
    if not names:
        return activity
    marks = ",".join("?" * len(names))
    for meta in _live_boards():
        slug = meta["slug"]
        try:
            with _board_conn(slug) as conn:
                rows = conn.execute(
                    f"SELECT id, title, status, assignee, started_at, created_at FROM tasks "
                    f"WHERE assignee IN ({marks}) AND status IN ('running','review','blocked') "
                    f"ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'review' THEN 1 ELSE 2 END, started_at DESC",
                    names,
                ).fetchall()
                for r in rows:
                    slot = activity[r["assignee"]]
                    if slot["current"] is None:
                        slot["current"] = {
                            "task_id": r["id"],
                            "title": r["title"],
                            "status": r["status"],
                            "board": slug,
                            "started_at": r["started_at"] or r["created_at"],
                        }
                done_rows = conn.execute(
                    f"SELECT assignee, id, title, completed_at, COUNT(*) OVER (PARTITION BY assignee) AS n "
                    f"FROM tasks WHERE assignee IN ({marks}) AND status = 'done' ORDER BY completed_at DESC",
                    names,
                ).fetchall()
                for r in done_rows:
                    slot = activity[r["assignee"]]
                    if not slot.get("_counted_" + slug):
                        slot["done"] += int(r["n"])
                        slot["_counted_" + slug] = True
                    last = slot["last"]
                    if last is None or (r["completed_at"] or 0) > (
                        last["completed_at"] or 0
                    ):
                        slot["last"] = {
                            "task_id": r["id"],
                            "title": r["title"],
                            "board": slug,
                            "completed_at": r["completed_at"],
                        }
        except (sqlite3.Error, OSError, HTTPException) as exc:
            log.info("mission-control: activity scan on %s failed: %s", slug, exc)
    for slot in activity.values():
        for key in [k for k in slot if k.startswith("_counted_")]:
            slot.pop(key)
    return activity


def _profile_exists(name: str) -> bool:
    return (
        name == ORCHESTRATOR
        or (_profiles_root() / "profiles" / name / "config.yaml").is_file()
    )


def _require_profiles(names: list[str]) -> None:
    missing = sorted({n for n in names if not _profile_exists(n)})
    if missing:
        raise HTTPException(
            status_code=400, detail=f"unknown worker profile(s): {', '.join(missing)}"
        )


# --- routes: overview / teams --------------------------------------------------


@router.get("/overview")
def overview(board: str | None = Query(None)) -> dict[str, Any]:
    slug = _resolve_board(board)
    with _board_conn(slug) as conn:
        kb.recompute_ready(conn)
        teams = [
            t
            for t in (_team(conn, rid, topo, slug) for rid, topo in _topologies(conn))
            if t
        ]
    teams = [t for t in teams if t["state"] != "archived"]
    if any(n["status"] == "ready" for t in teams for n in t["nodes"]):
        _nudge_dispatch(slug)
    roster = _roster()
    activity = _worker_activity([w["name"] for w in roster])
    for w in roster:
        w.update(activity.get(w["name"], {}))
    day_ago = time.time() - 86400
    return {
        "board": slug,
        "boards": _live_boards(),
        "workspaces": (spaces := _workspaces()),
        "workspace": next((w for w in spaces if w["slug"] == slug), None),
        "human": HUMAN_AUTHOR,
        "teams": teams,
        "workers": roster,
        "templates": _templates(),
        "stats": {
            "running": sum(1 for t in teams if t["state"] == "running"),
            "queued": sum(1 for t in teams if t["state"] == "queued"),
            "blocked": sum(1 for t in teams if t["state"] == "blocked"),
            "delivered_24h": sum(
                1
                for t in teams
                if t["state"] == "done"
                and max((n["completed_at"] or 0) for n in t["nodes"]) >= day_ago
            ),
            "active_workers": sum(
                1
                for w in roster
                if (w.get("current") or {}).get("status") in ACTIVE_STATUSES
            ),
            "workers": len(roster),
        },
        "generated_at": int(time.time()),
    }


@router.get("/teams/{root_id}")
def team_detail(root_id: str, board: str | None = Query(None)) -> dict[str, Any]:
    slug = _resolve_board(board)
    with _board_conn(slug) as conn:
        topo = ks.latest_blackboard(conn, root_id).get("topology")
        if not isinstance(topo, dict):
            raise HTTPException(
                status_code=404, detail=f"team {root_id} not found on board {slug!r}"
            )
        team = _team(conn, root_id, topo, slug)
        if team is None:
            raise HTTPException(status_code=404, detail=f"team {root_id} not found")
        node_ids = [n["id"] for n in team["nodes"]]
        for node in team["nodes"]:
            task = kb.get_task(conn, node["id"])
            node["brief"] = _strip_protocol(task.body if task else "")
            run = kb.latest_run(conn, node["id"])
            node["run"] = (
                None
                if run is None
                else {
                    "id": run.id,
                    "status": run.status,
                    "outcome": run.outcome,
                    "started_at": run.started_at,
                    "ended_at": run.ended_at,
                    "error": run.error,
                    "profile": run.profile,
                    "metadata": run.metadata
                    if isinstance(run.metadata, dict)
                    else None,
                }
            )
            node["artifacts"] = [
                {k: v for k, v in a.items() if k != "content"}
                for a in _artifacts(conn, node["id"])
            ]
        synth = next((n for n in team["nodes"] if n["role"] == "synthesizer"), None)
        team["final"] = (
            None
            if not synth or synth["status"] != "done"
            else {
                "summary": synth.get("summary"),
                "artifacts": _artifacts(conn, synth["id"]),
            }
        )
        team["thread"] = _thread(conn, root_id, node_ids)
    if any(n["status"] == "ready" for n in team["nodes"]):
        _nudge_dispatch(slug)
    team["human"] = HUMAN_AUTHOR
    return team


@router.get("/tasks/{task_id}/log")
def task_log(task_id: str, board: str | None = Query(None)) -> dict[str, Any]:
    slug = _resolve_board(board)
    with _board_conn(slug) as conn:
        if kb.get_task(conn, task_id) is None:
            raise HTTPException(status_code=404, detail=f"task {task_id} not found")
    content = kb.read_worker_log(task_id, tail_bytes=LOG_TAIL_BYTES, board=slug)
    return {"task_id": task_id, "exists": content is not None, "content": content or ""}


# --- worker sessions: the real Hermes session a card ran in --------------------------
#
# Kanban workers run as ordinary Hermes sessions (source "kanban") in the assignee's profile
# state.db; the first user message is the card brief, "# Kanban task <id>: …". Read-only.

SESSION_TEXT_CAP = 20_000


def _profile_home(name: str) -> Path:
    root = _profiles_root()
    return root if name in ("", "default", ORCHESTRATOR) else root / "profiles" / name


@contextmanager
def _state_ro(profile: str) -> Iterator[sqlite3.Connection]:
    db = _profile_home(profile) / "state.db"
    if not db.is_file():
        raise HTTPException(status_code=404, detail=f"{profile} has no sessions yet")
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=5)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
    finally:
        conn.close()


def _clip(text: str | None, cap: int = SESSION_TEXT_CAP) -> str:
    text = text or ""
    return text if len(text) <= cap else text[:cap] + f"\n… ({len(text) - cap} more characters)"


def _card_sessions(conn: sqlite3.Connection, task_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT s.id, s.started_at, s.ended_at, s.end_reason, s.model, s.message_count, "
        "s.tool_call_count, s.input_tokens, s.output_tokens, s.reasoning_tokens, "
        "s.cache_read_tokens, s.cache_write_tokens FROM sessions s WHERE s.source = 'kanban' "
        "AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND m.role = 'user' "
        "AND m.content LIKE ?) ORDER BY s.started_at ASC",
        (f"# Kanban task {task_id}:%",),
    ).fetchall()
    return [dict(r) for r in rows]


def _session_steps(conn: sqlite3.Connection, session_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT id, role, content, tool_calls, tool_name, tool_call_id, timestamp, token_count, "
        "finish_reason, reasoning, reasoning_content FROM messages WHERE session_id = ? "
        "AND active = 1 ORDER BY id ASC",
        (session_id,),
    ).fetchall()
    steps = []
    for r in rows:
        calls = []
        if r["tool_calls"]:
            try:
                for c in json.loads(r["tool_calls"]) or []:
                    fn = c.get("function") or {}
                    calls.append(
                        {
                            "id": c.get("id") or c.get("call_id"),
                            "name": fn.get("name") or "tool",
                            "arguments": _clip(fn.get("arguments"), 8000),
                        }
                    )
            except (ValueError, AttributeError, TypeError):
                pass
        steps.append(
            {
                "id": r["id"],
                "role": r["role"],
                "content": _clip(r["content"]),
                "reasoning": _clip(r["reasoning"] or r["reasoning_content"]),
                "tool_calls": calls,
                "tool_name": r["tool_name"],
                "tool_call_id": r["tool_call_id"],
                "ts": r["timestamp"],
                "tokens": r["token_count"],
                "finish": r["finish_reason"],
            }
        )
    return steps


@router.get("/tasks/{task_id}/session")
def task_session(
    task_id: str,
    board: str | None = Query(None),
    session: str | None = Query(None),
) -> dict[str, Any]:
    slug = _resolve_board(board)
    with _board_conn(slug) as conn:
        task = kb.get_task(conn, task_id)
        if task is None:
            raise HTTPException(status_code=404, detail=f"task {task_id} not found")
    profile = task.assignee or ""
    if not re.fullmatch(r"[A-Za-z0-9_.-]*", profile):
        raise HTTPException(status_code=400, detail="bad assignee")
    try:
        with _state_ro(profile) as conn:
            runs = _card_sessions(conn, task_id)
            pick = next((r for r in runs if r["id"] == session), None) or (runs[-1] if runs else None)
            steps = _session_steps(conn, pick["id"]) if pick else []
    except sqlite3.Error as exc:
        raise HTTPException(status_code=503, detail=f"session store busy: {exc}") from exc
    return {
        "task_id": task_id,
        "profile": profile,
        "status": task.status,
        "sessions": runs,
        "session": pick,
        "steps": steps,
    }


class MessageBody(BaseModel):
    body: str
    to: str | None = None


@router.post("/teams/{root_id}/messages")
def post_message(
    root_id: str, payload: MessageBody, board: str | None = Query(None)
) -> dict[str, Any]:
    text = payload.body.strip()
    if not text:
        raise HTTPException(status_code=400, detail="message is empty")
    slug = _resolve_board(board)
    with _board_conn(slug) as conn:
        topo = ks.latest_blackboard(conn, root_id).get("topology")
        if not isinstance(topo, dict):
            raise HTTPException(status_code=404, detail=f"team {root_id} not found")
        target = root_id
        if payload.to:
            if payload.to not in {tid for tid, _ in _node_ids(topo)}:
                raise HTTPException(
                    status_code=400, detail="that card is not part of this team"
                )
            target = payload.to
        comment_id = kb.add_comment(conn, target, author=HUMAN_AUTHOR, body=text)
    return {"ok": True, "id": comment_id, "task_id": target}


class WorkerSpec(BaseModel):
    profile: str
    title: str = ""
    body: str = ""


class TeamCreate(BaseModel):
    goal: str
    workers: list[WorkerSpec] = Field(min_length=1, max_length=32)
    verifier: str
    synthesizer: str
    skills: list[str] = Field(default_factory=list)
    idempotency_key: str | None = None


class PlanRequest(BaseModel):
    goal: str
    workers: list[str] = Field(min_length=1, max_length=32)


_PLAN_SYSTEM = """You are the planner for a Hermes agent team (a Kanban Swarm).
The team works in parallel: each named worker gets ONE sub-goal, then a verifier checks
everything and a synthesizer writes the final deliverable. Your job is to split the user's goal
into non-overlapping, parallel sub-goals, one per worker, in the order given.

Use each worker's description to give it work that fits. Sub-goals must be concrete and
independently doable; do not ask a worker to wait on another worker. Keep the overall scope
proportional to the goal: a small goal gets small sub-goals.

Reply with ONE JSON object and nothing else:
{"subgoals": [{"profile": "<worker name>", "title": "<imperative, <= 80 chars>",
  "body": "<2-5 sentences: what to produce, scope limits, and what to hand off>"}]}"""


def _plan(goal: str, workers: list[str]) -> list[dict[str, str]]:
    from hermes_cli.kanban_specify import _call_aux, _extract_json_blob

    roster = {w["name"]: w["description"] for w in _roster(include_default=True)}
    lines = [f"- {name}: {roster.get(name) or 'general worker'}" for name in workers]
    user = (
        f"Goal:\n{goal.strip()}\n\nWorkers (one sub-goal each, in this order):\n"
        + "\n".join(lines)
        + _reply_language_line()
    )
    reply, reason = _call_aux(
        "decompose",
        "mission-control-plan",
        aux_task="kanban_decomposer",
        system=_PLAN_SYSTEM,
        user=user,
        max_tokens=2000,
        timeout=PLAN_TIMEOUT_SECONDS,
        log=log,
    )
    parsed = _extract_json_blob(reply or "")
    items = parsed.get("subgoals") if isinstance(parsed, dict) else None
    if not isinstance(items, list) or not items:
        raise HTTPException(
            status_code=502,
            detail=f"Hermes couldn't plan this goal ({reason or 'no usable reply'}). "
            "Write the sub-goals yourself or try again.",
        )
    plan: list[dict[str, str]] = []
    for i, name in enumerate(workers):
        item = items[i] if i < len(items) and isinstance(items[i], dict) else {}
        match = next(
            (it for it in items if isinstance(it, dict) and it.get("profile") == name),
            None,
        )
        item = match or item
        title = str(item.get("title") or "").strip()[:120]
        body = str(item.get("body") or "").strip()
        if not title:
            raise HTTPException(
                status_code=502, detail="Hermes returned an incomplete plan. Try again."
            )
        plan.append({"profile": name, "title": title, "body": body or title})
    return plan


@router.post("/plan")
def plan_team(payload: PlanRequest) -> dict[str, Any]:
    goal = payload.goal.strip()
    if not goal:
        raise HTTPException(status_code=400, detail="goal is required")
    _require_profiles(payload.workers)
    return {"subgoals": _plan(goal, payload.workers)}


@router.post("/teams")
def create_team(payload: TeamCreate, board: str | None = Query(None)) -> dict[str, Any]:
    goal = payload.goal.strip()
    if not goal:
        raise HTTPException(status_code=400, detail="goal is required")
    names = [w.profile.strip() for w in payload.workers]
    _require_profiles([*names, payload.verifier, payload.synthesizer])
    specs = list(payload.workers)
    if any(not w.title.strip() for w in specs):
        planned = {p["profile"]: p for p in _plan(goal, names)}
        specs = [
            w if w.title.strip() else WorkerSpec(**planned[w.profile.strip()])
            for w in specs
        ]
    skills = [s.strip() for s in payload.skills if s and s.strip()]
    workers = [
        ks.SwarmWorkerSpec(
            profile=w.profile.strip(),
            title=w.title.strip()[:200],
            body=(w.body.strip() or w.title.strip()),
            skills=skills,
        )
        for w in specs
    ]
    slug = _resolve_board(board)
    try:
        with kb.scoped_current_board(slug), _board_conn(slug) as conn:
            created = ks.create_swarm(
                conn,
                goal=goal,
                workers=workers,
                verifier_assignee=payload.verifier.strip(),
                synthesizer_assignee=payload.synthesizer.strip(),
                created_by=ORCHESTRATOR,
                idempotency_key=payload.idempotency_key or None,
            )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    _last_nudge.pop(slug, None)
    _nudge_dispatch(slug)
    return {"ok": True, "board": slug, **created.as_dict()}


# --- routes: workers --------------------------------------------------------


@router.get("/workers")
def workers() -> dict[str, Any]:
    roster = _roster()
    activity = _worker_activity([w["name"] for w in roster])
    for w in roster:
        w.update(activity.get(w["name"], {}))
    return {"workers": roster, "templates": _templates(), "human": HUMAN_AUTHOR}


class WorkerCreate(BaseModel):
    name: str
    description: str
    instructions: str = ""
    auto_load: list[str] = Field(default_factory=list)
    template: str | None = None


_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")


def _default_template() -> str | None:
    wired = [t["name"] for t in _templates()]
    return wired[0] if wired else None


def _mirror_shared_links(template_dir: Path, profile_dir: Path) -> list[str]:
    """Recreate the template's top-level symlinks (shared memories, Google token files) in the new
    profile so it reads the same live data instead of a frozen copy. Returns the linked names."""
    linked = []
    for src in sorted(template_dir.iterdir(), key=lambda p: p.name):
        if (
            src.name.startswith("google_")
            and src.name.endswith(".json")
            and src.is_file()
            and not src.is_symlink()
        ):
            # Credential files are hard links (Hermes rejects symlinked credential files).
            dest = profile_dir / src.name
            if dest.exists() or dest.is_symlink():
                dest.unlink()
            os.link(src.resolve(), dest)
            linked.append(src.name)
            continue
        if not src.is_symlink() or src.name in PRIVATE_PROFILE_FILES:
            continue
        target = os.readlink(src)
        dest = profile_dir / src.name
        if dest.is_symlink():
            if os.readlink(dest) == target:
                linked.append(src.name)
                continue
            dest.unlink()
        elif dest.is_dir():
            shutil.rmtree(dest)
        elif dest.exists():
            dest.unlink()
        dest.symlink_to(target)
        linked.append(src.name)
    return linked


def _write_profile_yaml_meta(profile_dir: Path, mc_meta: dict[str, Any]) -> None:
    from utils import atomic_yaml_write

    path = profile_dir / "profile.yaml"
    data = _load_yaml(path)
    ui_meta = data.get("ui_meta") if isinstance(data.get("ui_meta"), dict) else {}
    ui_meta[PLUGIN_ID] = mc_meta
    data["ui_meta"] = ui_meta
    atomic_yaml_write(path, data, sort_keys=False)


def _set_auto_load(
    profile_dir: Path,
    names: list[str],
    external_dirs: list[str] | None = None,
    model: dict[str, Any] | None = None,
) -> list[str]:
    from utils import atomic_yaml_write

    path = profile_dir / "config.yaml"
    cfg = _load_yaml(path)
    skills = cfg.get("skills") if isinstance(cfg.get("skills"), dict) else {}
    cleaned = list(dict.fromkeys(n.strip() for n in names if n and n.strip()))
    if cleaned:
        skills["auto_load"] = cleaned
    else:
        skills.pop("auto_load", None)
    if external_dirs is not None:
        skills["external_dirs"] = list(external_dirs)
    cfg["skills"] = skills
    if model:
        cfg["model"] = dict(model)
    atomic_yaml_write(path, cfg, sort_keys=False)
    return cleaned


@router.post("/workers")
def onboard_worker(payload: WorkerCreate) -> dict[str, Any]:
    from hermes_cli import profiles as profiles_mod

    name = payload.name.strip().lower()
    if not _NAME_RE.match(name) or name == ORCHESTRATOR:
        raise HTTPException(
            status_code=400,
            detail="Name must be lowercase letters, digits, '-' or '_' (e.g. inbox-worker).",
        )
    description = payload.description.strip()
    if not description:
        raise HTTPException(
            status_code=400, detail="Give the worker a one-line role description."
        )
    if _profile_exists(name):
        raise HTTPException(
            status_code=409, detail=f"A profile named {name!r} already exists."
        )
    # No template-* or wired worker yet (a fresh install): clone Hermes's built-in default profile.
    template = (
        (payload.template or "").strip() or _default_template() or ORCHESTRATOR
    )
    if not _profile_exists(template):
        raise HTTPException(
            status_code=400, detail="No worker profile to clone the setup from."
        )
    template_dir = (
        _profiles_root()
        if template == ORCHESTRATOR
        else _profiles_root() / "profiles" / template
    )
    template_cfg = _load_yaml(template_dir / "config.yaml")

    soul = (
        (template_dir / "SOUL.md").read_text(encoding="utf-8")
        if (template_dir / "SOUL.md").is_file()
        else ""
    )
    soul = soul.rstrip() + f"\n\n## Role\n{description}\n"
    if payload.instructions.strip():
        soul += f"\n## Standing instructions\n{payload.instructions.strip()}\n"

    try:
        path = profiles_mod.create_profile(
            name=name,
            clone_from=template,
            clone_config=True,
            description=description,
            soul=soul,
        )
    except (ValueError, FileExistsError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    try:
        if not profiles_mod.check_alias_collision(name):
            profiles_mod.create_wrapper_script(name)
    except (OSError, ValueError) as exc:
        log.info("mission-control: wrapper for %s skipped: %s", name, exc)

    template_skills = (
        template_cfg.get("skills")
        if isinstance(template_cfg.get("skills"), dict)
        else {}
    )
    linked = _mirror_shared_links(template_dir, Path(path))
    auto_load = _set_auto_load(
        Path(path),
        payload.auto_load,
        external_dirs=list(template_skills.get("external_dirs") or []),
        model=template_cfg.get("model")
        if isinstance(template_cfg.get("model"), dict)
        else None,
    )
    _write_profile_yaml_meta(
        Path(path),
        {
            "onboarded_at": int(time.time()),
            "template": template,
            "onboarded_by": HUMAN_AUTHOR,
        },
    )
    worker = _worker_dict(name, Path(path), is_default=False)
    return {
        "ok": True,
        "worker": worker,
        "linked": linked,
        "auto_load": auto_load,
        "template": template,
    }


class PreloadBody(BaseModel):
    auto_load: list[str] = Field(default_factory=list)


@router.put("/workers/{name}/preload")
def set_preload(name: str, payload: PreloadBody) -> dict[str, Any]:
    if name == ORCHESTRATOR or not _profile_exists(name):
        raise HTTPException(status_code=404, detail=f"worker {name!r} not found")
    profile_dir = _profiles_root() / "profiles" / name
    auto_load = _set_auto_load(profile_dir, payload.auto_load)
    return {"ok": True, "auto_load": auto_load}


# --- model provider toggle ---------------------------------------------------------
#
# Three routes a bot can run on, all existing providers: the LiteLLM auto-router OpenAI-first
# ("auto") or Claude-API-first ("auto-claude"), or the owner's Claude Max subscription through the
# official Claude Code CLI (no per-token cost; subscription rate limits apply).

PROVIDER_CHOICES: dict[str, dict[str, str]] = {
    "openai": {"provider": "custom:autoroute", "default": "auto", "label": "OpenAI first (auto)"},
    "claude-api": {"provider": "custom:autoroute", "default": "auto-claude", "label": "Claude API first (auto)"},
    "claude-max": {"provider": "claude-subscription-directsdk-experimental", "default": "claude-sonnet-5-5", "label": "Claude Max subscription"},
}


def _provider_choice(model: dict[str, Any]) -> str | None:
    for key, spec in PROVIDER_CHOICES.items():
        if model.get("provider") == spec["provider"] and (
            spec["provider"] != "custom:autoroute" or model.get("default") == spec["default"]
        ):
            return key
    return None


class ProviderBody(BaseModel):
    choice: str


@router.put("/workers/{name}/provider")
def set_provider(name: str, payload: ProviderBody) -> dict[str, Any]:
    from utils import atomic_yaml_write

    spec = PROVIDER_CHOICES.get(payload.choice)
    if spec is None:
        raise HTTPException(status_code=400, detail=f"choice must be one of {sorted(PROVIDER_CHOICES)}")
    if name != ORCHESTRATOR and not _profile_exists(name):
        raise HTTPException(status_code=404, detail=f"worker {name!r} not found")
    path = (_profiles_root() if name == ORCHESTRATOR else _profiles_root() / "profiles" / name) / "config.yaml"
    cfg = _load_yaml(path)
    model = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    model.update({"provider": spec["provider"], "default": spec["default"]})
    cfg["model"] = model
    atomic_yaml_write(path, cfg, sort_keys=False)
    return {"ok": True, "choice": payload.choice, "model": model}


@router.get("/providers")
def providers() -> dict[str, Any]:
    return {"choices": [{"id": k, "label": v["label"]} for k, v in PROVIDER_CHOICES.items()]}


# --- workspaces ----------------------------------------------------------------
#
# A workspace is a Kanban board plus Projects' memory of how it is used: its mode,
# default crew and the skills preloaded onto every card. Coding workspaces also bind a Hermes
# project (``hermes project create … --board``) so team cards run as git worktrees on their own
# ``<project>/<task>`` branches.

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = PLUGIN_ROOT / "data"
WORKSPACES_FILE = DATA_DIR / "workspaces.json"
CODE_ROOT = Path.home() / "code"
MODES = ("work", "coding")
WORK_SKILLS = (
    "gmail-email-management",
    "email-inbox-triage",
    "google-workspace",
    "google-doc-editing",
    "paper-notebook",
    "docx",
    "pptx",
    "pdf",
)
CODING_SKILLS = (
    "code-review",
    "implement",
    "execute-plan",
    "pr-babysit",
    "build-with-ai",
    "github",
    "systematic-debugging",
)
GIT_TIMEOUT = 30
CLONE_TIMEOUT = 600
FILE_VIEW_BYTES = 512 * 1024
DIFF_BYTES = 1024 * 1024
TREE_LIMIT = 6000
_ws_lock = threading.Lock()
_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/+-]{0,250}$")
_REPO_NAME_RE = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
_GH_URL_RE = re.compile(
    r"github\.com[:/](?P<owner>[\w.-]+)/(?P<name>[\w.-]+?)(?:\.git)?/?$"
)
_repo_cache: dict[str, tuple[float, Any]] = {}


def _load_workspaces() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(WORKSPACES_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save_workspace(slug: str, record: dict[str, Any]) -> None:
    with _ws_lock:
        data = _load_workspaces()
        data[slug] = record
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = WORKSPACES_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(WORKSPACES_FILE)


def _workspace(slug: str) -> dict[str, Any] | None:
    rec = _load_workspaces().get(slug)
    return dict(rec) if isinstance(rec, dict) else None


def _run(
    args: list[str], *, cwd: Path | None = None, timeout: int = GIT_TIMEOUT
) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"}
    env["PATH"] = os.pathsep.join(
        [
            env.get("PATH", ""),
            "/opt/homebrew/bin",
            "/usr/local/bin",
            str(Path.home() / ".local/bin"),
        ]
    )
    try:
        return subprocess.run(
            args,
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
            check=False,
            errors="replace",
        )
    except FileNotFoundError:
        raise HTTPException(
            status_code=500, detail=f"{args[0]} is not installed"
        ) from None
    except subprocess.TimeoutExpired:
        raise HTTPException(status_code=504, detail=f"{args[0]} timed out") from None


def _ok(args: list[str], **kw: Any) -> str:
    proc = _run(args, **kw)
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip().splitlines()[-3:]
        raise HTTPException(
            status_code=502, detail=f"`{' '.join(args[:3])}` failed: {' '.join(tail)}"
        )
    return proc.stdout


def _hermes() -> str:
    for cand in (shutil.which("hermes"), str(Path.home() / ".local/bin/hermes")):
        if cand and Path(cand).exists():
            return cand
    raise HTTPException(status_code=500, detail="hermes CLI not found")


def _git(repo: Path, *args: str, timeout: int = GIT_TIMEOUT, check: bool = True) -> str:
    cmd = ["git", "-C", str(repo), *args]
    if check:
        return _ok(cmd, timeout=timeout)
    return _run(cmd, timeout=timeout).stdout


def _is_repo(path: Path) -> bool:
    return (
        path.is_dir()
        and _run(["git", "-C", str(path), "rev-parse", "--git-dir"]).returncode == 0
    )


def _slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:48].strip("-")
    return slug or "workspace"


def _existing_skill_names(names: Iterable[str]) -> list[str]:
    available = {s["name"] for s in _skill_library()}
    return [n for n in names if n in available]


def _base_branch(repo: Path) -> str:
    head = _git(repo, "symbolic-ref", "--quiet", "--short", "HEAD", check=False).strip()
    if head:
        return head
    for cand in ("main", "master"):
        if (
            _run(
                ["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", cand]
            ).returncode
            == 0
        ):
            return cand
    return "HEAD"


def _remote_url(repo: Path) -> str | None:
    url = _git(repo, "remote", "get-url", "origin", check=False).strip()
    return url or None


def _workspace_summary(
    meta: dict[str, Any], rec: dict[str, Any] | None
) -> dict[str, Any]:
    rec = rec or {}
    return {
        **meta,
        "mode": rec.get("mode") if rec.get("mode") in MODES else None,
        "skills": list(rec.get("skills") or []),
        "crew": rec.get("crew") or None,
        "repo_path": rec.get("repo_path"),
        "project_slug": rec.get("project_slug"),
        "remote_url": rec.get("remote_url"),
        "folder": rec.get("folder"),
        "manager": rec.get("manager"),
        "chat_id": rec.get("chat_id"),
    }


def _workspaces() -> list[dict[str, Any]]:
    records = _load_workspaces()
    return [
        _workspace_summary(meta, records.get(meta["slug"])) for meta in _live_boards()
    ]


def _clone_or_locate(repo: str) -> tuple[Path, str]:
    """``(local path, display name)`` for a pasted path, GitHub URL, ``owner/name`` or bare name.
    Remote repos are cloned into ``~/code/<name>`` unless already there."""
    raw = repo.strip()
    if not raw:
        raise HTTPException(
            status_code=400, detail="Pick a repository or paste a URL / path."
        )
    local = Path(os.path.expanduser(raw))
    if raw.startswith(("/", "~", ".")):
        local = local.resolve()
        if not _is_repo(local):
            raise HTTPException(
                status_code=400, detail=f"{local} is not a git repository."
            )
        top = Path(_git(local, "rev-parse", "--show-toplevel").strip())
        return top, top.name
    match = _GH_URL_RE.search(raw)
    if match:
        owner, name = match["owner"], match["name"]
    elif re.fullmatch(r"[\w.-]+/[\w.-]+", raw):
        owner, name = raw.split("/", 1)
    elif _REPO_NAME_RE.fullmatch(raw):
        owner, name = _gh_owner(), raw
    else:
        raise HTTPException(
            status_code=400, detail="Unrecognised repository reference."
        )
    if not _REPO_NAME_RE.fullmatch(name) or name in (".", ".."):
        raise HTTPException(status_code=400, detail="Bad repository name.")
    dest = CODE_ROOT / name
    if _is_repo(dest):
        return dest, name
    if dest.exists():
        raise HTTPException(
            status_code=409, detail=f"{dest} exists and is not a git repo."
        )
    CODE_ROOT.mkdir(parents=True, exist_ok=True)
    _ok(["gh", "repo", "clone", f"{owner}/{name}", str(dest)], timeout=CLONE_TIMEOUT)
    return dest, name


def _gh_owner() -> str:
    hit = _repo_cache.get("owner")
    if hit and time.monotonic() - hit[0] < 3600:
        return str(hit[1])
    owner = _ok(["gh", "api", "user", "--jq", ".login"]).strip()
    _repo_cache["owner"] = (time.monotonic(), owner)
    return owner


def _ensure_project(
    name: str, slug: str, repo: Path, *, worktrees: bool = True
) -> tuple[str, str]:
    """``(project slug, project id)`` bound to board ``slug``: reuse a project already rooted at
    ``repo``, else ``hermes project create``. The board's ``project_id`` is set so every card
    created on it (swarm cards included) inherits the project's worktree convention."""
    from hermes_cli import projects_db as pdb

    with pdb.connect_closing() as pconn:
        proj = pdb.find_by_primary_path(pconn, str(repo))
    if proj is None:
        _ok(
            [
                _hermes(),
                "project",
                "create",
                name,
                str(repo),
                "--slug",
                slug,
                "--board",
                slug,
            ]
        )
        with pdb.connect_closing() as pconn:
            proj = pdb.find_by_primary_path(pconn, str(repo))
        if proj is None:
            raise HTTPException(
                status_code=502,
                detail="hermes project create did not register the repo",
            )
    elif proj.board_slug != slug:
        _ok([_hermes(), "project", "bind-board", proj.slug, slug])
    if worktrees:
        kb.write_board_metadata(slug, project_id=proj.id, default_workdir=str(repo))
    return proj.slug, proj.id


class CrewSpec(BaseModel):
    workers: list[str] = Field(default_factory=list)
    verifier: str | None = None
    synthesizer: str | None = None


class WorkspaceCreate(BaseModel):
    mode: str
    name: str
    repo: str | None = None
    folder: str | None = None
    manager: str | None = None
    skills: list[str] | None = None
    crew: CrewSpec | None = None


class WorkspaceUpdate(BaseModel):
    mode: str | None = None
    skills: list[str] | None = None
    crew: CrewSpec | None = None


@router.get("/workspaces")
def list_workspaces() -> dict[str, Any]:
    return {"workspaces": _workspaces(), "current": kb.get_current_board()}


@router.post("/workspaces")
def create_workspace(payload: WorkspaceCreate) -> dict[str, Any]:
    mode = payload.mode.strip().lower()
    if mode not in MODES:
        raise HTTPException(status_code=400, detail="mode must be 'work' or 'coding'")
    name = payload.name.strip()
    repo_path: Path | None = None
    if mode == "coding":
        repo_path, repo_name = _clone_or_locate(payload.repo or "")
        name = name or repo_name
    if not name:
        raise HTTPException(status_code=400, detail="Give the workspace a name.")
    from hermes_cli import projects_db as pdb

    existing = None
    if repo_path is not None:
        with pdb.connect_closing() as pconn:
            existing = pdb.find_by_primary_path(pconn, str(repo_path))
    slug = existing.board_slug if existing and existing.board_slug else _slugify(name)
    if not kb.board_exists(slug):
        _ok([_hermes(), "kanban", "boards", "create", slug, "--name", name])
    record: dict[str, Any] = {
        "mode": mode,
        "name": name,
        "created_at": int(time.time()),
    }
    folder = (
        _project_folder(payload.folder) if mode == "work" and payload.folder else None
    )
    if folder is not None:
        project_slug, project_id = _ensure_project(name, slug, folder, worktrees=False)
        record.update(
            folder=str(folder), project_slug=project_slug, project_id=project_id
        )
    manager = (payload.manager or "").strip() or _default_manager()
    if manager:
        _require_profiles([manager])
        record["manager"] = manager
    if repo_path is not None:
        project_slug, project_id = _ensure_project(name, slug, repo_path)
        record.update(
            repo_path=str(repo_path),
            project_slug=project_slug,
            project_id=project_id,
            remote_url=_remote_url(repo_path),
        )
    defaults = WORK_SKILLS if mode == "work" else CODING_SKILLS
    wanted = payload.skills if payload.skills is not None else list(defaults)
    record["skills"] = _existing_skill_names(wanted)
    if payload.crew:
        names = [
            *payload.crew.workers,
            payload.crew.verifier or "",
            payload.crew.synthesizer or "",
        ]
        _require_profiles([n for n in names if n])
        record["crew"] = payload.crew.model_dump()
    _save_workspace(slug, record)
    if record.get("manager"):
        record["chat_id"] = _project_chat(slug)["id"]
    meta = next(
        (b for b in _live_boards() if b["slug"] == slug), {"slug": slug, "name": name}
    )
    return {"ok": True, "workspace": _workspace_summary(meta, record)}


@router.put("/workspaces/{slug}")
def update_workspace(slug: str, payload: WorkspaceUpdate) -> dict[str, Any]:
    slug = _resolve_board(slug)
    record = _workspace(slug) or {"mode": "work", "created_at": int(time.time())}
    if payload.mode is not None:
        if payload.mode not in MODES:
            raise HTTPException(
                status_code=400, detail="mode must be 'work' or 'coding'"
            )
        if payload.mode == "coding" and not record.get("repo_path"):
            raise HTTPException(
                status_code=400, detail="Create a coding workspace from a repo instead."
            )
        record["mode"] = payload.mode
    if payload.skills is not None:
        record["skills"] = _existing_skill_names(
            dict.fromkeys(s.strip() for s in payload.skills if s.strip())
        )
    if payload.crew is not None:
        names = [
            *payload.crew.workers,
            payload.crew.verifier or "",
            payload.crew.synthesizer or "",
        ]
        _require_profiles([n for n in names if n])
        record["crew"] = payload.crew.model_dump()
    _save_workspace(slug, record)
    meta = next(
        (b for b in _live_boards() if b["slug"] == slug), {"slug": slug, "name": slug}
    )
    return {"ok": True, "workspace": _workspace_summary(meta, record)}


@router.get("/repos")
def list_repos() -> dict[str, Any]:
    hit = _repo_cache.get("repos")
    if hit and time.monotonic() - hit[0] < 300:
        return hit[1]
    owner = _gh_owner()
    out = _ok(
        [
            "gh",
            "repo",
            "list",
            owner,
            "--json",
            "name,url,updatedAt,description,isPrivate",
            "--limit",
            "50",
        ]
    )
    repos = json.loads(out or "[]")
    for r in repos:
        r["local_path"] = (
            str(CODE_ROOT / r["name"]) if _is_repo(CODE_ROOT / r["name"]) else None
        )
    result = {"owner": owner, "repos": repos, "code_root": str(CODE_ROOT)}
    _repo_cache["repos"] = (time.monotonic(), result)
    return result


# --- code page -----------------------------------------------------------------


def _code_repo(slug: str) -> tuple[Path, dict[str, Any]]:
    slug = _resolve_board(slug)
    rec = _workspace(slug)
    if not rec or rec.get("mode") != "coding" or not rec.get("repo_path"):
        raise HTTPException(status_code=404, detail="Not a coding workspace.")
    repo = Path(rec["repo_path"])
    if not _is_repo(repo):
        raise HTTPException(
            status_code=404, detail=f"{repo} is missing or not a git repo."
        )
    return repo, rec


def _local_branches(repo: Path) -> set[str]:
    out = _git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short)")
    return {line.strip() for line in out.splitlines() if line.strip()}


def _check_ref(repo: Path, ref: str | None) -> str:
    ref = (ref or "").strip() or _base_branch(repo)
    if ref == "HEAD":
        return ref
    if not _REF_RE.match(ref) or ".." in ref or ref not in _local_branches(repo):
        raise HTTPException(status_code=400, detail=f"unknown branch {ref!r}")
    return ref


def _check_path(rel: str) -> str:
    rel = rel.strip()
    rel = rel.removeprefix("./")
    parts = Path(rel).parts
    if not rel or rel.startswith(("/", "-")) or ".." in parts or "\x00" in rel:
        raise HTTPException(status_code=400, detail="bad path")
    return rel


@router.get("/code/{slug}/tree")
def code_tree(slug: str, ref: str | None = Query(None)) -> dict[str, Any]:
    repo, _rec = _code_repo(slug)
    ref = _check_ref(repo, ref)
    out = _git(repo, "ls-tree", "-r", "-z", "--name-only", ref)
    files = [f for f in out.split("\0") if f and not f.startswith(".worktrees/")]
    return {
        "ref": ref,
        "base": _base_branch(repo),
        "repo_path": str(repo),
        "files": files[:TREE_LIMIT],
        "truncated": len(files) > TREE_LIMIT,
    }


@router.get("/code/{slug}/file")
def code_file(
    slug: str, path: str = Query(...), ref: str | None = Query(None)
) -> dict[str, Any]:
    repo, _ = _code_repo(slug)
    ref = _check_ref(repo, ref)
    rel = _check_path(path)
    size_out = _git(repo, "cat-file", "-s", f"{ref}:{rel}", check=False).strip()
    if not size_out.isdigit():
        raise HTTPException(status_code=404, detail=f"{rel} not found at {ref}")
    size = int(size_out)
    if size > FILE_VIEW_BYTES:
        return {
            "path": rel,
            "ref": ref,
            "size": size,
            "binary": False,
            "too_large": True,
            "content": "",
        }
    proc = subprocess.run(
        ["git", "-C", str(repo), "show", f"{ref}:{rel}"],
        capture_output=True,
        timeout=GIT_TIMEOUT,
        check=False,
    )
    data = proc.stdout
    binary = b"\0" in data[:8000]
    return {
        "path": rel,
        "ref": ref,
        "size": size,
        "binary": binary,
        "too_large": False,
        "content": "" if binary else data.decode("utf-8", errors="replace"),
    }


def _worktrees(repo: Path) -> dict[str, str]:
    out = _git(repo, "worktree", "list", "--porcelain", check=False)
    mapping: dict[str, str] = {}
    path = None
    for line in out.splitlines():
        if line.startswith("worktree "):
            path = line[len("worktree ") :]
        elif line.startswith("branch refs/heads/") and path:
            mapping[line[len("branch refs/heads/") :]] = path
    return mapping


def _gh_prs(repo: Path, remote: str | None) -> dict[str, Any]:
    if not remote:
        return {
            "available": False,
            "reason": "This repo has no `origin` remote, so there is nowhere to open a PR.",
        }
    if "github.com" not in remote:
        return {"available": False, "reason": f"origin is not on GitHub ({remote})."}
    proc = _run(
        [
            "gh",
            "pr",
            "list",
            "--state",
            "all",
            "--limit",
            "40",
            "--json",
            "number,title,headRefName,state,url,isDraft,reviewDecision,updatedAt,author",
        ],
        cwd=repo,
    )
    if proc.returncode != 0:
        return {
            "available": False,
            "reason": (proc.stderr or "gh pr list failed").strip()[:300],
        }
    try:
        prs = json.loads(proc.stdout or "[]")
    except ValueError:
        prs = []
    return {"available": True, "prs": prs, "remote": remote}


@router.get("/code/{slug}/branches")
def code_branches(slug: str) -> dict[str, Any]:
    repo, rec = _code_repo(slug)
    base = _base_branch(repo)
    worktrees = _worktrees(repo)
    fmt = "%(refname:short)%09%(objectname:short)%09%(committerdate:unix)%09%(subject)"
    rows = _git(
        repo, "for-each-ref", "refs/heads", f"--format={fmt}", "--sort=-committerdate"
    )
    tasks: dict[str, dict[str, Any]] = {}
    board = _resolve_board(slug)
    with _board_conn(board) as conn:
        for r in conn.execute(
            "SELECT id, title, status, assignee, branch_name FROM tasks WHERE branch_name IS NOT NULL"
        ).fetchall():
            tasks[r["branch_name"]] = dict(r)
    prs = _gh_prs(repo, rec.get("remote_url") or _remote_url(repo))
    pr_by_head = (
        {p["headRefName"]: p for p in prs.get("prs", [])}
        if prs.get("available")
        else {}
    )
    branches = []
    for line in rows.splitlines():
        parts = line.split("\t", 3)
        if len(parts) < 4 or parts[0] == base:
            continue
        name, sha, when, subject = parts
        counts = _git(
            repo, "rev-list", "--left-right", "--count", f"{base}...{name}", check=False
        ).split()
        behind, ahead = (int(counts[0]), int(counts[1])) if len(counts) == 2 else (0, 0)
        wt = worktrees.get(name)
        dirty = 0
        if wt and Path(wt).is_dir():
            dirty = len(
                [
                    x
                    for x in _git(
                        Path(wt), "status", "--porcelain", check=False
                    ).splitlines()
                    if x.strip()
                ]
            )
        branches.append(
            {
                "name": name,
                "sha": sha,
                "committed_at": int(when) if when.isdigit() else None,
                "subject": subject,
                "ahead": ahead,
                "behind": behind,
                "worktree": wt,
                "dirty": dirty,
                "task": tasks.get(name),
                "pr": pr_by_head.get(name),
            }
        )
    return {
        "base": base,
        "repo_path": str(repo),
        "remote": rec.get("remote_url") or _remote_url(repo),
        "prs": prs,
        "branches": branches,
    }


@router.get("/code/{slug}/diff")
def code_diff(slug: str, branch: str = Query(...)) -> dict[str, Any]:
    repo, _ = _code_repo(slug)
    base = _base_branch(repo)
    branch = _check_ref(repo, branch)
    rng = f"{base}...{branch}"
    numstat = _git(repo, "diff", "--numstat", rng)
    files = []
    for line in numstat.splitlines():
        a, d, path = (line.split("\t", 2) + ["", "", ""])[:3]
        files.append(
            {
                "path": path,
                "added": int(a) if a.isdigit() else None,
                "removed": int(d) if d.isdigit() else None,
            }
        )
    patch = _git(repo, "diff", "--no-color", "--no-ext-diff", rng)
    uncommitted = ""
    wt = _worktrees(repo).get(branch)
    if wt and Path(wt).is_dir():
        uncommitted = _git(Path(wt), "diff", "--no-color", "HEAD", check=False)
    log = _git(
        repo,
        "log",
        "--format=%h%x09%an%x09%ct%x09%s",
        f"{base}..{branch}",
        "-n",
        "50",
        check=False,
    )
    commits = []
    for line in log.splitlines():
        p = line.split("\t", 3)
        if len(p) == 4:
            commits.append(
                {
                    "sha": p[0],
                    "author": p[1],
                    "at": int(p[2]) if p[2].isdigit() else None,
                    "subject": p[3],
                }
            )
    return {
        "base": base,
        "branch": branch,
        "files": files,
        "commits": commits,
        "patch": patch[:DIFF_BYTES],
        "truncated": len(patch) > DIFF_BYTES,
        "uncommitted": uncommitted[:DIFF_BYTES],
    }


class PrCreate(BaseModel):
    branch: str
    draft: bool = False


@router.post("/code/{slug}/pr")
def open_pr(slug: str, payload: PrCreate) -> dict[str, Any]:
    repo, _rec = _code_repo(slug)
    branch = _check_ref(repo, payload.branch)
    base = _base_branch(repo)
    if branch == base:
        raise HTTPException(
            status_code=400, detail="Pick a worker branch, not the base branch."
        )
    remote = _remote_url(repo)
    if not remote or "github.com" not in remote:
        raise HTTPException(
            status_code=400,
            detail="This repo has no GitHub remote to open a PR against.",
        )
    _ok(["git", "-C", str(repo), "push", "-u", "origin", branch], timeout=120)
    args = ["gh", "pr", "create", "--head", branch, "--base", base, "--fill"]
    if payload.draft:
        args.append("--draft")
    url = _ok(args, cwd=repo, timeout=120).strip().splitlines()[-1:]
    return {"ok": True, "url": url[0] if url else None}


# --- skill library ---------------------------------------------------------------


def _library_dirs() -> list[tuple[Path, str]]:
    template = _default_template()
    cfg_dir = _profiles_root() / "profiles" / template if template else _profiles_root()
    cfg = _load_yaml(cfg_dir / "config.yaml")
    dirs = [(cfg_dir / "skills", "Hermes built-in")]
    labels = {
        str(_profiles_root() / "skills"): "Hermes library",
        str(Path.home() / ".grok/skills"): "Grok",
        str(Path.home() / ".grok/bundled/skills"): "Grok bundled",
    }
    for d in _skill_dirs(cfg_dir, cfg)[1:]:
        dirs.append((d, labels.get(str(d), d.name)))
    return dirs


def _frontmatter(skill_md: Path) -> dict[str, str]:
    """``name``/``description``/``category`` from SKILL.md frontmatter, via the YAML parser so
    folded (``>``) and literal (``|``) descriptions come out as text."""
    try:
        text = skill_md.read_text(encoding="utf-8", errors="replace")[:16384]
    except OSError:
        return {}
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    try:
        data = yaml.safe_load(text[3:end] if end != -1 else "") or {}
    except (ValueError, yaml.YAMLError):
        return {}
    if not isinstance(data, dict):
        return {}
    out = {}
    for key in ("name", "description", "category"):
        value = data.get(key)
        if isinstance(value, str) and value.strip():
            out[key] = " ".join(value.split())
    return out


def _skill_library() -> list[dict[str, Any]]:
    hit = _repo_cache.get("library")
    if hit and time.monotonic() - hit[0] < _SKILL_CACHE_SECONDS:
        return hit[1]
    seen: dict[str, dict[str, Any]] = {}
    for root, label in _library_dirs():
        if not root.is_dir():
            continue
        for skill_md in sorted(root.rglob("SKILL.md")):
            rel = skill_md.relative_to(root)
            if any(p.startswith(".") for p in rel.parts):
                continue
            fm = _frontmatter(skill_md)
            name = fm.get("name") or skill_md.parent.name
            if name in seen:
                continue
            category = fm.get("category") or (
                rel.parts[0] if len(rel.parts) > 2 else ""
            )
            seen[name] = {
                "name": name,
                "description": fm.get("description", ""),
                "category": category,
                "source": label,
            }
    library = sorted(
        seen.values(), key=lambda s: (s["source"], s["category"], s["name"])
    )
    _repo_cache["library"] = (time.monotonic(), library)
    return library


@router.get("/skills/library")
def skill_library() -> dict[str, Any]:
    packs = {
        "work": _existing_skill_names(WORK_SKILLS),
        "coding": _existing_skill_names(CODING_SKILLS),
    }
    return {
        "skills": _skill_library(),
        "packs": packs,
        "sources": [label for _, label in _library_dirs()],
    }


# --- always-on machines ----------------------------------------------------------

_SERVER_CACHE_SECONDS = 20.0


def _configured_machines() -> list[dict[str, Any]]:
    """``machines`` in portal.yaml: the always-on computers the home page lists and probes. Each
    has ``id``, ``label``, ``host`` (its Tailscale machine name), ``provider`` and ``board`` (the
    URL of its Webapp); ``ip`` is shown until Tailscale reports one, and ``platform`` (e.g. Linux)
    tells a machine without Tailscale which entry it is."""
    machines = _portal_settings().get("machines")
    return [
        dict(m)
        for m in (machines if isinstance(machines, list) else [])
        if isinstance(m, dict) and m.get("id") and m.get("host") and m.get("board")
    ]


def _tailscale_status() -> dict[str, Any] | None:
    for cand in (
        shutil.which("tailscale"),
        "/usr/local/bin/tailscale",
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    ):
        if not cand or not Path(cand).exists():
            continue
        try:
            proc = subprocess.run(
                [cand, "status", "--json"],
                capture_output=True,
                text=True,
                timeout=6,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            continue
        if proc.returncode == 0:
            try:
                return json.loads(proc.stdout)
            except ValueError:
                return None
    return None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _probe(url: str) -> tuple[int | None, int | None, str | None]:
    """``(status, latency_ms, error)`` for one GET; a redirect counts as an answer."""
    opener = urllib.request.build_opener(_NoRedirect)
    started = time.monotonic()
    try:
        with opener.open(urllib.request.Request(url, method="GET"), timeout=6) as resp:
            status = resp.status
    except urllib.error.HTTPError as exc:
        status = exc.code
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        return None, None, str(getattr(exc, "reason", exc))[:120]
    return status, int((time.monotonic() - started) * 1000), None


def _host_label(dns: str) -> str:
    return dns.split(".", 1)[0].lower() if dns else ""


@router.get("/servers")
def servers() -> dict[str, Any]:
    hit = _repo_cache.get("servers")
    if hit and time.monotonic() - hit[0] < _SERVER_CACHE_SECONDS:
        return hit[1]
    import platform
    import socket

    status = _tailscale_status()
    peers: dict[str, dict[str, Any]] = {}
    self_host = ""
    if status:
        self_host = _host_label((status.get("Self") or {}).get("DNSName", ""))
        for peer in (status.get("Peer") or {}).values():
            peers[_host_label(peer.get("DNSName", ""))] = peer
    hostname = socket.gethostname()
    configured = _configured_machines()
    if not self_host:
        low = hostname.lower()
        self_host = next((m["host"] for m in configured if m["host"] in low), "")
        if not self_host:
            self_host = next(
                (
                    m["host"]
                    for m in configured
                    if m.get("platform") == platform.system()
                ),
                "",
            )
    if not configured:  # no list: only this machine, which needs no probe
        short = hostname.split(".", 1)[0]
        self_host = self_host or short.lower()
        system = platform.system()
        configured = [
            {
                "id": "self",
                "label": short,
                "host": self_host,
                "provider": "Mac" if system == "Darwin" else system,
                "board": "",
            }
        ]
    machines = []
    for m in configured:
        m = {k: v for k, v in m.items() if k != "platform"}
        entry: dict[str, Any] = {**m, "is_self": m["host"] == self_host}
        peer = peers.get(m["host"])
        if peer:
            entry["ip"] = (peer.get("TailscaleIPs") or [entry.get("ip")])[0]
        if entry["is_self"] and status:
            self_ips = (status.get("Self") or {}).get("TailscaleIPs") or []
            entry["ip"] = self_ips[0] if self_ips else entry.get("ip")
        if entry["is_self"]:
            entry.update(online=True, http=None, latency_ms=None, error=None)
        else:
            code, latency, error = _probe(str(m["board"]).rstrip("/") + "/")
            entry.update(
                tailnet_online=bool(peer.get("Online")) if peer else None,
                http=code,
                latency_ms=latency,
                error=error,
                online=code in (200, 301, 302, 303, 307, 308, 401),
            )
        machines.append(entry)
    result = {
        "self": {"host": self_host or None, "hostname": hostname},
        "tailscale": status is not None,
        "machines": machines,
        "checked_at": int(time.time()),
    }
    _repo_cache["servers"] = (time.monotonic(), result)
    return result


# --- group chats -----------------------------------------------------------------
#
# A group chat is a real Hermes session under the manager profile, driven turn by turn with
# ``hermes -p <manager> chat --query-file - --format stream-json [--resume <session>]``. The
# manager delegates by creating Kanban cards for the crew on the chat's board, tagged with the
# chat's tenant; a watcher hands the finished cards back to the manager to summarise. Mission
# Control only stores the chat's metadata and a display transcript.

CHATS_FILE = DATA_DIR / "chats.json"
CHAT_LOG_DIR = DATA_DIR / "chats"
CHAT_TURN_BUDGET = 900
CHAT_MAX_TURNS = 60
WATCH_INTERVAL = 10.0
_chat_lock = threading.RLock()
_chat_live: dict[str, dict[str, Any]] = {}
_chat_queues: dict[str, list[dict[str, Any]]] = {}
_watcher_started = False
_CHAT_ID_RE = re.compile(r"^c_[0-9a-f]{8}$")


def _load_chats() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(CHATS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save_chat(chat: dict[str, Any]) -> None:
    with _chat_lock:
        data = _load_chats()
        data[chat["id"]] = chat
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = CHATS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
        tmp.replace(CHATS_FILE)


def _get_chat(chat_id: str) -> dict[str, Any]:
    if not _CHAT_ID_RE.match(chat_id):
        raise HTTPException(status_code=404, detail="chat not found")
    chat = _load_chats().get(chat_id)
    if not isinstance(chat, dict):
        raise HTTPException(status_code=404, detail="chat not found")
    return chat


def _log_path(chat_id: str) -> Path:
    return CHAT_LOG_DIR / f"{chat_id}.jsonl"


def _append_entry(chat_id: str, entry: dict[str, Any]) -> None:
    CHAT_LOG_DIR.mkdir(parents=True, exist_ok=True)
    entry = {"ts": int(time.time()), **entry}
    with _chat_lock, _log_path(chat_id).open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


def _entries(chat_id: str) -> list[dict[str, Any]]:
    try:
        lines = _log_path(chat_id).read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out


def _tenant(chat: dict[str, Any]) -> str:
    return f"chat-{chat['id']}"


def _member_line(name: str) -> str:
    w = _worker_dict(name, _profiles_root() / "profiles" / name, is_default=False)
    skills = ", ".join(w["auto_load"]) or "none preloaded (all skills on demand)"
    return f"- `{name}` — {w['description'] or 'general worker'} Preloaded skills: {skills}."


def _manager_brief(chat: dict[str, Any]) -> str:
    board, tag, me = chat["board"], _tenant(chat), chat["manager"]
    crew = "\n".join(_member_line(n) for n in chat["crew"])
    reviewer = chat.get("reviewer")
    ws = _workspace(board) or {}
    repo = (
        f"\nThis is a coding workspace: cards run in git worktrees of {ws['repo_path']} on their "
        "own branches; ask workers to commit their work."
        if ws.get("mode") == "coding" and ws.get("repo_path")
        else ""
    )
    review = (
        f"\nReviewer: {_member_line(reviewer)[2:]}\nFor work worth checking, add a reviewer card "
        f"that depends on the worker cards: `--assignee {reviewer} --parent <id> --parent <id>`."
        if reviewer
        else ""
    )
    return f"""[Hermes Projects · project chat "{chat["name"]}"]
You are `{me}`, the manager of this group chat. {HUMAN_AUTHOR.title()} talks only to you; your crew does the work.

Crew:
{crew}{review}

Kanban board: `{board}` · this chat's tag (tenant): `{tag}`.{repo}{_project_context(chat)}

How to delegate (terminal tool):
  hermes kanban --board {board} create "<concrete sub-goal>" --assignee <worker> --tenant {tag} --created-by {me} --body "<brief>" --json
The worker sees only the card, so the body is a full brief: Goal · Context (folder, brief path, files, ids from `hub`) · Inputs (exact URLs/paths) · Deliverable (format, where) · Done when · Hand back (verified links/paths, short summary, blockers).
Create one card per worker that has a part to play, in parallel; if one needs another's output, add `--parent <id>` so it starts after and receives that handoff. Then reply briefly: who is doing what, with card ids.
The Team thread tab shows comments on these cards ({HUMAN_AUTHOR.title()}'s notes, workers' replies); each worker's tab shows its full session. Use the `hub` tool (global memory: all sessions, email, paper, schedule, artifacts) for context outside this chat.
Do not wait or poll for results — Hermes sends you the finished cards' handoffs automatically. When it does, write the answer for {HUMAN_AUTHOR.title()}: lead with the result, credit the workers, and flag anything blocked or missing.
Check status if asked: `hermes kanban --board {board} list --tenant {tag}` and `hermes kanban --board {board} show <id>`.
Answer quick questions yourself without delegating. Never claim a result before its card is done, and copy links/ids from handoffs exactly.
---
"""


def _clean_env() -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("HERMES_") or k in ("HERMES_HOME", "HERMES_BIN")
    }
    env.pop("HERMES_HOME", None)  # ``-p`` picks the manager's home
    env["PATH"] = os.pathsep.join(
        [
            env.get("PATH", ""),
            "/opt/homebrew/bin",
            "/usr/local/bin",
            str(Path.home() / ".local/bin"),
        ]
    )
    return env


def _run_turn(chat_id: str, prompt: str, kind: str, image: str | None = None) -> None:
    """Drive one manager turn; stream events into the live buffer, then the transcript."""
    chat = _get_chat(chat_id)
    live = {"text": "", "tools": [], "started": int(time.time()), "kind": kind}
    with _chat_lock:
        _chat_live[chat_id] = live
    args = [
        _hermes(),
        "-p",
        chat["manager"],
        "chat",
        "--query-file",
        "-",
        "--format",
        "stream-json",
    ]
    args += ["--max-turns", str(CHAT_MAX_TURNS)]
    if chat.get("session_id"):
        args += ["--resume", chat["session_id"]]
    ws = _workspace(chat["board"]) or {}
    cwd = ws.get("repo_path") if ws.get("mode") == "coding" else ws.get("folder")
    result: dict[str, Any] = {}
    try:
        proc = subprocess.Popen(
            args,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            cwd=cwd or str(Path.home()),
            env=_clean_env(),
            errors="replace",
        )
        assert proc.stdin and proc.stdout
        proc.stdin.write(prompt)
        proc.stdin.close()
        deadline = time.monotonic() + CHAT_TURN_BUDGET
        for line in proc.stdout:
            try:
                ev = json.loads(line)
            except ValueError:
                continue
            kind_ = ev.get("type")
            if kind_ == "text":
                live["text"] += ev.get("text", "")
            elif kind_ == "tool_use":
                tool = {
                    "id": ev.get("tool_call_id"),
                    "name": ev.get("name"),
                    "input": ev.get("input"),
                }
                live["tools"].append(tool)
                _append_entry(chat_id, {"kind": "tool", **tool, "output": None})
            elif kind_ == "tool_result":
                for t in live["tools"]:
                    if t["id"] == ev.get("tool_call_id"):
                        t["output"] = str(ev.get("output", ""))[:4000]
                        t["is_error"] = bool(ev.get("is_error"))
                _append_entry(
                    chat_id,
                    {
                        "kind": "tool_result",
                        "id": ev.get("tool_call_id"),
                        "name": ev.get("name"),
                        "output": str(ev.get("output", ""))[:4000],
                        "is_error": bool(ev.get("is_error")),
                    },
                )
            elif kind_ == "result":
                result = ev
            if time.monotonic() > deadline:
                proc.kill()
                result = {
                    "error": "turn exceeded its time budget",
                    "text": live["text"],
                }
                break
        proc.wait(timeout=30)
        if not result and proc.returncode:
            result = {
                "error": (proc.stderr.read() if proc.stderr else "")[-400:]
                or "manager exited"
            }
    except (OSError, subprocess.SubprocessError, HTTPException) as exc:
        result = {"error": str(exc)}
    text = (result.get("text") or live["text"]).strip()
    if result.get("session_id"):
        chat = _get_chat(chat_id)
        chat["session_id"] = result["session_id"]
        _save_chat(chat)
    if text:
        _append_entry(
            chat_id, {"kind": "assistant", "author": chat["manager"], "text": text}
        )
    if result.get("error"):
        _append_entry(chat_id, {"kind": "error", "text": str(result["error"])[:600]})
    with _chat_lock:
        _chat_live.pop(chat_id, None)
    _nudge_dispatch(chat["board"])


def _drain(chat_id: str) -> None:
    while True:
        with _chat_lock:
            queue = _chat_queues.get(chat_id) or []
            if not queue:
                _chat_queues.pop(chat_id, None)
                return
            job = queue.pop(0)
        try:
            _run_turn(chat_id, job["prompt"], job["kind"], job.get("image"))
        except Exception:
            log.exception("mission-control: chat turn failed")
            with _chat_lock:
                _chat_live.pop(chat_id, None)


def _enqueue(chat_id: str, prompt: str, kind: str, image: str | None = None) -> None:
    _ensure_watcher()
    with _chat_lock:
        queue = _chat_queues.setdefault(chat_id, [])
        queue.append({"prompt": prompt, "kind": kind, "image": image})
        running = chat_id in _chat_live or len(queue) > 1
    if not running:
        threading.Thread(
            target=_drain, args=(chat_id,), daemon=True, name=f"mc-chat-{chat_id}"
        ).start()


def _chat_tasks(chat: dict[str, Any]) -> list[dict[str, Any]]:
    try:
        with _board_conn(chat["board"]) as conn:
            rows = conn.execute(
                "SELECT id, title, status, assignee, created_at, started_at, completed_at, "
                "last_failure_error, branch_name FROM tasks WHERE tenant IN (?, ?) "
                "AND status != 'archived' ORDER BY created_at ASC",
                # Models sometimes retype the tag with an underscore; accept both spellings.
                (_tenant(chat), _tenant(chat).replace("-", "_")),
            ).fetchall()
            tasks = [dict(r) for r in rows]
            ids = [t["id"] for t in tasks]
            summaries = kb.latest_summaries(conn, ids)
            started = kb.current_run_started_ats(conn, ids)
    except (sqlite3.Error, OSError, HTTPException):
        return []
    for t in tasks:
        t["summary"] = summaries.get(t["id"])
        t["run_started_at"] = started.get(t["id"])
    return tasks


def _report_prompt(tasks: list[dict[str, Any]]) -> str:
    parts = ["[Hermes Projects] Your crew finished these cards:"]
    for t in tasks:
        body = t.get("summary") or t.get("last_failure_error") or "(no handoff)"
        parts.append(
            f"\n## {t['id']} · {t['assignee']} · {t['status']}\n{t['title']}\n{body}"
        )
    parts.append(
        f"\nWrite the answer for {HUMAN_AUTHOR.title()} now: lead with the result, credit who did what, "
        "and flag anything blocked or missing (and whether you are re-delegating it). Copy links, "
        "document ids and file paths character for character from the handoffs above."
        + _reply_language_line()
    )
    return "\n".join(parts)


def _watch_once() -> None:
    for chat in _load_chats().values():
        if chat.get("archived") or not chat.get("session_id"):
            continue
        with _chat_lock:
            busy = chat["id"] in _chat_live or bool(_chat_queues.get(chat["id"]))
        if busy:
            continue
        tasks = _chat_tasks(chat)
        reported = set(chat.get("reported") or [])
        pending = [t for t in tasks if t["id"] not in reported]
        if not pending:
            continue
        if any(t["status"] == "ready" for t in pending):
            _nudge_dispatch(chat["board"])
        if all(t["status"] in ("done", "blocked") for t in pending):
            chat["reported"] = sorted(reported | {t["id"] for t in pending})
            _save_chat(chat)
            names = ", ".join(sorted({t["assignee"] or "?" for t in pending}))
            _append_entry(
                chat["id"],
                {
                    "kind": "event",
                    "text": f"{len(pending)} card(s) finished ({names}) — handing back to {chat['manager']}.",
                },
            )
            _enqueue(
                chat["id"], _report_prompt(pending) + _cards_context(chat), "report"
            )


def _watch_loop() -> None:
    while True:
        try:
            _watch_once()
        except Exception:
            log.exception("mission-control: chat watcher pass failed")
        time.sleep(WATCH_INTERVAL)


def _ensure_watcher() -> None:
    global _watcher_started
    with _chat_lock:
        if _watcher_started:
            return
        _watcher_started = True
    threading.Thread(target=_watch_loop, daemon=True, name="mc-chat-watcher").start()


def _chat_summary(chat: dict[str, Any]) -> dict[str, Any]:
    entries = _entries(chat["id"])
    last = next(
        (e for e in reversed(entries) if e.get("kind") in ("assistant", "user")), None
    )
    with _chat_lock:
        busy = chat["id"] in _chat_live or bool(_chat_queues.get(chat["id"]))
    return {
        **{
            k: chat.get(k)
            for k in (
                "id",
                "name",
                "board",
                "manager",
                "crew",
                "reviewer",
                "created_at",
                "archived",
                "session_id",
            )
        },
        "busy": busy,
        "last": last,
        "message_count": sum(
            1 for e in entries if e.get("kind") in ("assistant", "user")
        ),
        "updated_at": (entries[-1]["ts"] if entries else chat.get("created_at")),
    }


class ChatCreate(BaseModel):
    name: str = ""
    board: str | None = None
    manager: str
    crew: list[str] = Field(min_length=1, max_length=32)
    reviewer: str | None = None


class ChatUpdate(BaseModel):
    name: str | None = None
    archived: bool | None = None


class ChatMessage(BaseModel):
    body: str
    attachments: list[str] = Field(default_factory=list)


class WorkerMessage(BaseModel):
    task_id: str
    body: str


@router.get("/chats")
def list_chats(include_archived: bool = Query(False)) -> dict[str, Any]:
    _ensure_watcher()
    chats = [
        _chat_summary(c)
        for c in _load_chats().values()
        if include_archived or not c.get("archived")
    ]
    chats.sort(key=lambda c: c["updated_at"] or 0, reverse=True)
    return {"chats": chats}


@router.post("/chats")
def create_chat(payload: ChatCreate) -> dict[str, Any]:
    crew = list(dict.fromkeys(n.strip() for n in payload.crew if n.strip()))
    reviewer = (payload.reviewer or "").strip() or None
    manager = payload.manager.strip()
    _require_profiles([manager, *crew, *([reviewer] if reviewer else [])])
    if manager == ORCHESTRATOR or manager in crew:
        raise HTTPException(
            status_code=400,
            detail="The manager must be its own profile, not in the crew.",
        )
    board = _resolve_board(payload.board)
    chat_id = "c_" + os.urandom(4).hex()
    chat = {
        "id": chat_id,
        "name": payload.name.strip() or f"{manager} + {len(crew)}",
        "board": board,
        "manager": manager,
        "crew": crew,
        "reviewer": reviewer,
        "created_at": int(time.time()),
        "archived": False,
        "session_id": None,
        "reported": [],
    }
    _save_chat(chat)
    _append_entry(
        chat_id,
        {
            "kind": "event",
            "text": f"Group chat created on {board}: {manager} manages {', '.join(crew)}.",
        },
    )
    _ensure_watcher()
    return {"ok": True, "chat": _chat_summary(chat)}


@router.get("/chats/{chat_id}")
def chat_detail(chat_id: str) -> dict[str, Any]:
    chat = _get_chat(chat_id)
    tasks = _chat_tasks(chat)
    thread: list[dict[str, Any]] = []
    if tasks:
        with _board_conn(chat["board"]) as conn:
            ids = [t["id"] for t in tasks]
            rows = conn.execute(
                f"SELECT id, task_id, author, body, created_at FROM task_comments WHERE task_id IN "
                f"({','.join('?' * len(ids))}) ORDER BY created_at ASC, id ASC",
                ids,
            ).fetchall()
            thread = [{**dict(r), "kind": "message", "to": r["task_id"]} for r in rows]
    with _chat_lock:
        live = dict(_chat_live.get(chat_id) or {}) or None
        queued = len(_chat_queues.get(chat_id) or [])
    if live:
        live["tools"] = list(live.get("tools") or [])
    return {
        **_chat_summary(chat),
        "entries": _entries(chat_id),
        "live": live,
        "queued": max(0, queued - (1 if live else 0)),
        "tasks": tasks,
        "thread": thread,
        "tenant": _tenant(chat),
        "human": HUMAN_AUTHOR,
    }


@router.post("/chats/{chat_id}/messages")
def chat_send(chat_id: str, payload: ChatMessage) -> dict[str, Any]:
    chat = _get_chat(chat_id)
    text = payload.body.strip()
    files = [_upload_record(chat, a) for a in payload.attachments[:10]]
    if not text and not files:
        raise HTTPException(status_code=400, detail="message is empty")
    if chat.get("archived"):
        raise HTTPException(status_code=400, detail="This chat is archived.")
    entry: dict[str, Any] = {"kind": "user", "author": HUMAN_AUTHOR, "text": text}
    if files:
        entry["attachments"] = [{k: f[k] for k in ("id", "name", "path", "type", "size")} for f in files]
    _append_entry(chat_id, entry)
    body = text or "(see attached files)"
    image = next((f["path"] for f in files if f["type"].startswith("image/")), None)
    if files:
        lines = [
            f"- {f['name']} ({f['type'] or 'file'}, {f['size'] // 1024 or 1} KB): {f['path']}"
            for f in files
        ]
        body += (
            f"\n\n[{HUMAN_AUTHOR.title()} attached {len(files)} file(s), saved in the project]\n"
            + "\n".join(lines)
            + "\nOpen them yourself (vision tool for images, file tools for documents) before answering; pass these exact paths in card bodies when a worker needs them."
        )
    prompt = body if chat.get("session_id") else _manager_brief(chat) + body
    _enqueue(chat_id, prompt + _cards_context(chat), "user", image)
    return {"ok": True}


# --- uploads: files dropped into a chat become project artifacts ---------------------

UPLOADS_FILE = DATA_DIR / "uploads.json"
UPLOAD_MAX_BYTES = 25 * 1024 * 1024
_upload_lock = threading.Lock()


def _load_uploads() -> dict[str, dict[str, Any]]:
    try:
        data = json.loads(UPLOADS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _upload_dir(chat: dict[str, Any]) -> Path:
    folder = (_workspace(chat["board"]) or {}).get("folder")
    base = Path(folder) / "_hermes" / "uploads" if folder else DATA_DIR / "uploads" / chat["board"]
    return base / time.strftime("%Y-%m-%d")


def _upload_record(chat: dict[str, Any], upload_id: str) -> dict[str, Any]:
    rec = _load_uploads().get(upload_id)
    if not rec or rec.get("chat_id") != chat["id"] or not Path(rec["path"]).is_file():
        raise HTTPException(status_code=400, detail=f"attachment {upload_id} not found")
    return rec


class UploadBody(BaseModel):
    name: str
    type: str = ""
    data: str  # base64


@router.post("/chats/{chat_id}/uploads")
def chat_upload(chat_id: str, payload: UploadBody) -> dict[str, Any]:
    import base64
    import secrets

    chat = _get_chat(chat_id)
    try:
        raw = base64.b64decode(payload.data.split(",", 1)[-1], validate=False)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="bad file data") from exc
    if not raw:
        raise HTTPException(status_code=400, detail="empty file")
    if len(raw) > UPLOAD_MAX_BYTES:
        raise HTTPException(status_code=413, detail="file is over 25 MB")
    name = re.sub(r"[^\w.\- ]+", "_", Path(payload.name or "file").name).strip(" .") or "file"
    if payload.type.startswith("image/") and "." not in name:
        name += "." + payload.type.split("/")[1].split("+")[0]
    target_dir = _upload_dir(chat)
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / name
    stem, suffix = target.stem, target.suffix
    n = 1
    while target.exists():
        n += 1
        target = target_dir / f"{stem}-{n}{suffix}"
    target.write_bytes(raw)
    rec = {
        "id": "u_" + secrets.token_hex(6),
        "chat_id": chat_id,
        "board": chat["board"],
        "name": target.name,
        "path": str(target),
        "type": payload.type or "",
        "size": len(raw),
        "ts": int(time.time()),
    }
    with _upload_lock:
        data = _load_uploads()
        data[rec["id"]] = rec
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = UPLOADS_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, indent=1), encoding="utf-8")
        tmp.replace(UPLOADS_FILE)
    return {"ok": True, "upload": rec}


@router.get("/uploads/{upload_id}")
def upload_file(upload_id: str) -> Any:
    from fastapi.responses import FileResponse

    rec = _load_uploads().get(upload_id)
    if not rec or not Path(rec["path"]).is_file():
        raise HTTPException(status_code=404, detail="upload not found")
    return FileResponse(rec["path"], filename=rec["name"], media_type=rec.get("type") or None, content_disposition_type="inline")


@router.patch("/chats/{chat_id}")
def chat_update(chat_id: str, payload: ChatUpdate) -> dict[str, Any]:
    chat = _get_chat(chat_id)
    if payload.name is not None and payload.name.strip():
        chat["name"] = payload.name.strip()[:80]
    if payload.archived is not None:
        chat["archived"] = bool(payload.archived)
    _save_chat(chat)
    return {"ok": True, "chat": _chat_summary(chat)}


@router.post("/chats/{chat_id}/worker-message")
def chat_worker_message(chat_id: str, payload: WorkerMessage) -> dict[str, Any]:
    chat = _get_chat(chat_id)
    text = payload.body.strip()
    if not text:
        raise HTTPException(status_code=400, detail="message is empty")
    if payload.task_id not in {t["id"] for t in _chat_tasks(chat)}:
        raise HTTPException(
            status_code=400, detail="That card is not part of this chat."
        )
    with _board_conn(chat["board"]) as conn:
        comment_id = kb.add_comment(
            conn, payload.task_id, author=HUMAN_AUTHOR, body=text
        )
    return {"ok": True, "id": comment_id}


# --- projects: a workspace whose home is the manager's group chat ------------------

DEFAULT_MANAGER = "manager"


def _default_manager() -> str | None:
    names = [w["name"] for w in _roster()]
    if DEFAULT_MANAGER in names:
        return DEFAULT_MANAGER
    return next((n for n in names if re.search(r"manager|lead", n)), None)


def _project_folder(raw: str) -> Path:
    folder = Path(os.path.expanduser(raw.strip())).resolve()
    if not folder.is_dir():
        raise HTTPException(status_code=400, detail=f"{folder} is not a folder.")
    try:
        folder.relative_to(Path.home())
    except ValueError:
        raise HTTPException(
            status_code=400, detail="Project folders must live under your home folder."
        ) from None
    return folder


def _project_chat(slug: str) -> dict[str, Any]:
    """The project's manager chat, created on first use from the workspace's crew."""
    rec = _workspace(slug)
    if rec is None:
        raise HTTPException(status_code=404, detail="Not a project.")
    chats = _load_chats()
    existing = chats.get(rec.get("chat_id") or "")
    if isinstance(existing, dict):
        # The workspace's crew is the source of truth; pick up workers added after the chat began.
        crew = [n for n in ((rec.get("crew") or {}).get("workers") or []) if n != existing.get("manager")]
        if crew and crew != existing.get("crew") and all(_profile_exists(n) for n in crew):
            existing["crew"] = crew
            _save_chat(existing)
        return existing
    manager = rec.get("manager") or _default_manager()
    if not manager:
        raise HTTPException(status_code=400, detail="Onboard a manager first.")
    crew = [n for n in ((rec.get("crew") or {}).get("workers") or []) if n != manager]
    if not crew:
        raise HTTPException(status_code=400, detail="Give the project a crew first.")
    meta = next((b for b in _live_boards() if b["slug"] == slug), {"name": slug})
    created = create_chat(
        ChatCreate(
            name=meta.get("name") or slug, board=slug, manager=manager, crew=crew
        )
    )["chat"]
    chat = _get_chat(created["id"])
    chat["project"] = slug
    _save_chat(chat)
    rec["chat_id"] = chat["id"]
    rec["manager"] = manager
    _save_workspace(slug, rec)
    return chat


def _project_context(chat: dict[str, Any]) -> str:
    rec = _workspace(chat["board"]) or {}
    folder = rec.get("folder")
    if not folder:
        return ""
    hermes_dir = Path(folder) / "_hermes"
    lines = [f"\nProject folder: {folder} (your working directory)."]
    brief = hermes_dir / "project-brief.md"
    if brief.is_file():
        lines.append(f"Start by reading the project brief: {brief}")
    notes = [n for n in ("README.md", "index.md") if (Path(folder) / n).is_file()]
    if notes:
        lines.append(
            "Course/project notes: "
            + ", ".join(str(Path(folder) / n) for n in notes)
            + "."
        )
    history = hermes_dir / "discord-history.md"
    if history.is_file():
        size = history.stat().st_size // 1024
        lines.append(
            f"Discord history ({size} KB): {history} — far too large to read whole; search it "
            "(rg/grep, tail, or a short python script) for what you need."
        )
    lines.append(
        "Put the relevant folder paths in every card body so workers can read the same files."
    )
    return "\n".join(lines)


BRIEF_PROMPT = """Set up this project: write `{brief}` (markdown, about one page).
Build it from the notes in {folder} (README.md / index.md and the files they point to).{history_note}
Sections: Goal · People · Timeline and upcoming deadlines (dated, soonest first; mark anything past
as done) · What has been done so far · Open tasks for {human} · Where things live (paths).
Do this yourself — no crew cards. Then reply with a 5-line summary of the brief."""
BRIEF_HISTORY_NOTE = """
There is also a chat history export at {history}. It is large: do not read it whole — search it
(rg/grep for "due", "deadline", "todo", "decided", "blocked"; look at the most recent part with
tail) and read only matches."""


def _brief_prompt(brief: Path, folder: str) -> str:
    """The project-brief request. ``project_brief_prompt`` in portal.yaml replaces the generic one
    (same fields: {brief} {folder} {history} {human})."""
    history = Path(folder) / "_hermes" / "discord-history.md"
    human = HUMAN_AUTHOR.title()
    own = _portal_settings().get("project_brief_prompt")
    if isinstance(own, str) and own.strip():
        try:
            return own.format(brief=brief, folder=folder, history=history, human=human)
        except (KeyError, IndexError, ValueError):
            log.warning(
                "mission-control: project_brief_prompt in portal.yaml has an unknown field"
            )
    note = BRIEF_HISTORY_NOTE.format(history=history) if history.is_file() else ""
    return BRIEF_PROMPT.format(
        brief=brief, folder=folder, history_note=note, human=human
    )


@router.get("/projects")
def list_projects() -> dict[str, Any]:
    _ensure_watcher()
    chats = _load_chats()
    out = []
    for ws in _workspaces():
        if not ws.get("mode"):
            continue
        chat = chats.get(ws.get("chat_id") or "")
        summary = _chat_summary(chat) if isinstance(chat, dict) else None
        tasks = _chat_tasks(chat) if isinstance(chat, dict) else []
        folder = ws.get("folder")
        brief = bool(
            folder and (Path(folder) / "_hermes" / "project-brief.md").is_file()
        )
        out.append(
            {
                **ws,
                "chat": summary,
                "cards_open": sum(
                    1 for t in tasks if t["status"] not in ("done", "blocked")
                ),
                "cards_done": sum(1 for t in tasks if t["status"] == "done"),
                "has_brief": brief,
                "updated_at": (summary or {}).get("updated_at") or ws.get("created_at"),
            }
        )
    out.sort(key=lambda p: p.get("updated_at") or 0, reverse=True)
    return {
        "projects": out,
        "default_manager": _default_manager(),
        "human": HUMAN_AUTHOR,
    }


@router.get("/projects/{slug}/chat")
def project_chat(slug: str) -> dict[str, Any]:
    slug = _resolve_board(slug)
    return {"chat_id": _project_chat(slug)["id"]}


@router.post("/projects/{slug}/brief")
def project_brief(slug: str, force: bool = Query(False)) -> dict[str, Any]:
    slug = _resolve_board(slug)
    rec = _workspace(slug) or {}
    folder = rec.get("folder")
    if not folder:
        raise HTTPException(status_code=400, detail="This project has no folder.")
    brief = Path(folder) / "_hermes" / "project-brief.md"
    if brief.is_file() and not force:
        return {"ok": True, "exists": True, "path": str(brief)}
    chat = _project_chat(slug)
    text = _brief_prompt(brief, folder)
    _append_entry(chat["id"], {"kind": "user", "author": HUMAN_AUTHOR, "text": text})
    prompt = text if chat.get("session_id") else _manager_brief(chat) + text
    _enqueue(chat["id"], prompt + _reply_language_line(), "user")
    return {"ok": True, "exists": False, "path": str(brief), "chat_id": chat["id"]}


_URL_RE = re.compile(r"https?://[^\s)\]>\"'`]+")


def _cards_context(chat: dict[str, Any]) -> str:
    """Ground truth for the manager on every turn: this chat's cards and the links their workers
    reported, read fresh from Kanban so a link mistyped in an earlier reply cannot propagate."""
    tasks = _chat_tasks(chat)
    crew = "\n".join(_member_line(n) for n in chat["crew"])
    if chat.get("reviewer"):
        crew += "\n" + _member_line(chat["reviewer"]) + " (reviewer)"
    reminder = (
        f"\n\n---\n[Hermes Projects] You are `{chat['manager']}`, manager of \"{chat['name']}\". Your crew:\n{crew}\n"
        f"Delegate crew work only as Kanban cards: `hermes kanban --board {chat['board']} create \"<sub-goal>\" "
        f"--assignee <worker> --tenant {_tenant(chat)} --created-by {chat['manager']} --body \"<Goal / Context / Inputs / "
        f"Deliverable / Done when / Hand back>\" [--parent <card id>] --json` — never subagents, so "
        f"{HUMAN_AUTHOR.title()} can follow each worker's tab. Use the `hub` tool for anything outside this chat."
    )
    if not tasks:
        return reminder
    lines = [
        reminder,
        "[Hermes Projects] Cards in this chat (source of truth; copy links verbatim):",
    ]
    try:
        with _board_conn(chat["board"]) as conn:
            for t in tasks[-12:]:
                run = kb.latest_run(conn, t["id"])
                meta = json.dumps(run.metadata) if run and run.metadata else ""
                blob = " ".join(filter(None, [t.get("summary"), meta]))
                links = list(
                    dict.fromkeys(u.rstrip(".,;") for u in _URL_RE.findall(blob))
                )
                line = f"- {t['id']} · {t['assignee']} · {t['status']} · {t['title']}"
                if links:
                    line += " · links: " + " ".join(links[:6])
                lines.append(line)
    except (sqlite3.Error, OSError, HTTPException):
        return ""
    return "\n".join(lines)


# --- artifacts: everything the crew and chats produced, grouped by project ------------
#
# One index over the places output already lives: project manager chats, the cards' handoffs
# and attachments, Chat conversations and recent Hermes sessions. Links are classified (Google
# Slides/Docs/Sheets/Drive, GitHub, web) and local files are kept only if they still exist.

ARTIFACT_FILE_EXT = (
    "pdf png jpg jpeg gif webp svg md txt csv json html docx doc pptx ppt xlsx xls zip "
    "ipynb py mp3 mp4 wav mov"
).split()
_PATH_RE = re.compile(
    r"(?<![\w/])((?:~|/Users|/home|/tmp)/[^\s`'\"<>()\[\]]+?\.(?:"
    + "|".join(ARTIFACT_FILE_EXT)
    + r"))(?![\w])",
    re.IGNORECASE,
)
_MD_LINK_RE = re.compile(r"\[([^\]\n]{1,120})\]\((https?://[^\s)]+)\)")
_SECRET_RE = re.compile(r"(\.env|token|secret|credential|\.ssh|\.secrets|password)", re.I)
_ARTIFACT_SESSIONS = 60
_indexed_files: set[str] = set()

_GOOGLE_KINDS = (
    ("docs.google.com/presentation", "slides", "Google Slides"),
    ("docs.google.com/document", "doc", "Google Doc"),
    ("docs.google.com/spreadsheets", "sheet", "Google Sheet"),
    ("docs.google.com/forms", "form", "Google Form"),
    ("drive.google.com", "drive", "Google Drive"),
)


def _classify_url(url: str) -> tuple[str, str]:
    for needle, kind, label in _GOOGLE_KINDS:
        if needle in url:
            return kind, label
    if "github.com/" in url:
        return "github", "GitHub"
    return "link", re.sub(r"^https?://(www\.)?", "", url).split("/")[0]


def _clean_url(url: str) -> str:
    url = url.rstrip(".,;:!?*_`'\"")
    while url.endswith(")") and url.count("(") < url.count(")"):
        url = url[:-1]
    return url


def _skip_url(url: str) -> bool:
    host = re.sub(r"^https?://", "", url).split("/")[0]
    return (
        host.startswith(("localhost", "127.", "0.0.0.0", "[::1]"))
        or host.endswith((".ts.net", ".local"))
        or "accounts.google.com" in host
        or "googleapis.com" in host
        or host in ("go", "example.com")
    )


_STUDIO_RE = re.compile(r"(?:https?://[^/\s)\]]+)?/api/plugins/studio/a/([A-Za-z0-9_-]+)")
STUDIO_DATA = PLUGIN_ROOT.parent / "studio" / "data" / "artifacts"


def _studio_items(text: str) -> list[dict[str, Any]]:
    """StudyHelper/Studio links (interactive pages, narrated videos) as same-origin links, so the
    Studio overlay opens them in place on whichever machine is serving the page."""
    out = []
    for sid in dict.fromkeys(_STUDIO_RE.findall(text)):
        meta_path = STUDIO_DATA / sid / "meta.json"
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        video = meta.get("kind") in ("video", "mp4")
        out.append({
            "kind": "studio",
            "url": f"/api/plugins/studio/a/{sid}",
            "title": meta.get("title") or sid,
            "type_label": "Narrated video" if video else "Interactive page",
        })
    return out


def _extract(text: str) -> list[dict[str, Any]]:
    if not text:
        return []
    out: list[dict[str, Any]] = _studio_items(text)
    text = _STUDIO_RE.sub(" ", text)
    titles = {_clean_url(u): t.strip() for t, u in _MD_LINK_RE.findall(text)}
    for raw in _URL_RE.findall(text):
        url = _clean_url(raw)
        if len(url) < 12 or _skip_url(url):
            continue
        kind, label = _classify_url(url)
        out.append({"kind": kind, "url": url, "title": titles.get(url) or "", "type_label": label})
    for raw in _PATH_RE.findall(text):
        path = os.path.expanduser(raw.rstrip(".,;:"))
        if (
            _SECRET_RE.search(path)
            or path.endswith("discord-history.md")
            or ("/.hermes/" in path and "/kanban/" not in path)
        ):
            continue
        if os.path.isfile(path):
            ext = path.rsplit(".", 1)[-1].lower()
            kind = "image" if ext in ("png", "jpg", "jpeg", "gif", "webp", "svg") else "file"
            out.append({"kind": kind, "path": path, "title": os.path.basename(path), "type_label": ext.upper()})
    return out


class _Index:
    def __init__(self) -> None:
        self.items: dict[tuple[str, str], dict[str, Any]] = {}

    def add(self, text: str | None, ts: float | int | None, group: dict[str, str], source: dict[str, Any]) -> None:
        for a in _extract(text or ""):
            key = (group["id"], a.get("url") or a.get("path"))
            cur = self.items.get(key)
            ts_val = float(ts or 0)
            if cur is None:
                self.items[key] = {
                    **a,
                    "group": group,
                    "ts": ts_val,
                    "first_ts": ts_val,
                    "sources": [source],
                }
                continue
            cur["mentions"] = cur.get("mentions", 1) + 1
            if not cur["title"] and a["title"]:
                cur["title"] = a["title"]
            if ts_val >= cur["ts"]:
                cur["ts"] = ts_val
            cur["first_ts"] = min(cur["first_ts"], ts_val) if ts_val else cur["first_ts"]
            if all(s["key"] != source["key"] for s in cur["sources"]):
                cur["sources"].append(source)

    def attachment(self, att: Any, ts: float | int | None, group: dict[str, str], source: dict[str, Any]) -> None:
        path = str(att.stored_path)
        key = (group["id"], path)
        if key in self.items or not os.path.isfile(path):
            return
        ext = att.filename.rsplit(".", 1)[-1].lower() if "." in att.filename else "file"
        self.items[key] = {
            "kind": "image" if ext in ("png", "jpg", "jpeg", "gif", "webp", "svg") else "file",
            "path": path,
            "title": att.filename,
            "type_label": ext.upper(),
            "group": group,
            "ts": float(ts or 0),
            "first_ts": float(ts or 0),
            "sources": [source],
        }


def _index_projects(idx: _Index) -> None:
    chats = _load_chats()
    for ws in _workspaces():
        if not ws.get("mode"):
            continue
        group = {"id": f"project:{ws['slug']}", "type": "project", "slug": ws["slug"], "name": ws.get("name") or ws["slug"]}
        chat = chats.get(ws.get("chat_id") or "")
        if not isinstance(chat, dict):
            continue
        src = {"key": f"chat:{chat['id']}", "type": "project-chat", "project": ws["slug"], "title": f"{chat['manager']} · project chat"}
        for up in _load_uploads().values():
            if up.get("board") == ws["slug"] and Path(up["path"]).is_file():
                ext = up["name"].rsplit(".", 1)[-1].lower() if "." in up["name"] else "file"
                idx.items[(group["id"], up["path"])] = {
                    "kind": "image" if (up.get("type") or "").startswith("image/") else "file",
                    "path": up["path"],
                    "upload_id": up["id"],
                    "title": up["name"],
                    "type_label": f"{ext.upper()} · uploaded",
                    "group": group,
                    "ts": float(up["ts"]),
                    "first_ts": float(up["ts"]),
                    "sources": [{"key": f"upload:{up['id']}", "type": "project-chat", "project": ws["slug"], "title": "you · uploaded in project chat"}],
                }
        for e in _entries(chat["id"]):
            if e.get("kind") == "assistant":
                idx.add(e.get("text"), e.get("ts"), group, src)
        try:
            with _board_conn(chat["board"]) as conn:
                for t in _chat_tasks(chat):
                    card = {
                        "key": f"card:{t['id']}",
                        "type": "card",
                        "project": ws["slug"],
                        "task_id": t["id"],
                        "worker": t["assignee"],
                        "title": t["title"],
                    }
                    ts = t.get("completed_at") or t.get("started_at") or t.get("created_at")
                    idx.add(t.get("summary"), ts, group, card)
                    run = kb.latest_run(conn, t["id"])
                    if run and run.metadata:
                        idx.add(json.dumps(run.metadata), ts, group, card)
                    for att in kb.list_attachments(conn, t["id"]):
                        idx.attachment(att, ts, group, card)
        except (sqlite3.Error, OSError, HTTPException):
            log.exception("mission-control: artifact index skipped board %s", chat.get("board"))


def _index_chat_plugin(idx: _Index) -> None:
    conv_dir = PLUGIN_ROOT.parent / "chat" / "data" / "conversations"
    group = {"id": "chat", "type": "chat", "name": "Chat"}
    for f in sorted(conv_dir.glob("*.json")) if conv_dir.is_dir() else []:
        try:
            conv = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        src = {"key": f"conv:{conv.get('id')}", "type": "conversation", "conv_id": conv.get("id"), "title": conv.get("title") or "Untitled chat"}
        for m in conv.get("messages") or []:
            ts = _iso_ts(m.get("created_at"))
            idx.add(m.get("content"), ts, group, src)


def _iso_ts(value: str | None) -> float:
    if not value:
        return 0.0
    try:
        from datetime import datetime

        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _index_sessions(idx: _Index) -> None:
    group = {"id": "sessions", "type": "sessions", "name": "Other Hermes sessions"}
    try:
        with _state_ro("default") as conn:
            sessions = conn.execute(
                "SELECT id, title, started_at, source FROM sessions WHERE source != 'kanban' "
                "ORDER BY started_at DESC LIMIT ?",
                (_ARTIFACT_SESSIONS,),
            ).fetchall()
            for s in sessions:
                src = {"key": f"session:{s['id']}", "type": "session", "session_id": s["id"], "title": s["title"] or s["source"] or "session"}
                for m in conn.execute(
                    "SELECT content, timestamp FROM messages WHERE session_id = ? AND role = 'assistant' AND active = 1",
                    (s["id"],),
                ):
                    idx.add(m["content"], m["timestamp"], group, src)
    except (sqlite3.Error, HTTPException):
        log.exception("mission-control: artifact index skipped Hermes sessions")


_GDRIVE_ID_RE = re.compile(r"(?:/d/|[?&]id=|/folders/)([A-Za-z0-9_-]{20,})")
GTITLES_FILE = DATA_DIR / "google_titles.json"
_gtitle_lock = threading.Lock()
_gtitle_running = False


def _load_gtitles() -> dict[str, Any]:
    try:
        data = json.loads(GTITLES_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _resolve_gtitles(ids: list[str]) -> None:
    """Look up Drive file names with the Google sign-in the workers already share."""
    global _gtitle_running
    try:
        from google.auth.transport.requests import Request
        from google.oauth2.credentials import Credentials
        from googleapiclient.discovery import build
        from googleapiclient.errors import HttpError

        creds = Credentials.from_authorized_user_file(str(_profiles_root() / "google_token.json"))
        if not creds.valid:
            creds.refresh(Request())
        drive = build("drive", "v3", credentials=creds, cache_discovery=False)
        found: dict[str, Any] = {}
        for fid in ids:
            try:
                meta = drive.files().get(
                    fileId=fid, fields="name,modifiedTime,trashed", supportsAllDrives=True
                ).execute()
                found[fid] = {"name": meta.get("name"), "modified": meta.get("modifiedTime"), "trashed": bool(meta.get("trashed")), "ok": True}
            except HttpError as exc:
                found[fid] = {"ok": False, "status": exc.resp.status}
        with _gtitle_lock:
            data = _load_gtitles()
            data.update(found)
            GTITLES_FILE.write_text(json.dumps(data, indent=1), encoding="utf-8")
    except Exception:
        log.exception("mission-control: Google title lookup failed")
    finally:
        _gtitle_running = False


def _apply_google_titles(items: list[dict[str, Any]]) -> None:
    global _gtitle_running
    cache = _load_gtitles()
    missing = []
    for a in items:
        if a["kind"] not in ("slides", "doc", "sheet", "form", "drive"):
            continue
        m = _GDRIVE_ID_RE.search(a["url"])
        if not m:
            continue
        hit = cache.get(m.group(1))
        if hit is None:
            missing.append(m.group(1))
        elif hit.get("ok"):
            a["title"] = hit.get("name") or a["title"]
            a["trashed"] = hit.get("trashed")
        else:
            a["broken"] = True
    missing = list(dict.fromkeys(missing))
    if missing and not _gtitle_running:
        _gtitle_running = True
        threading.Thread(target=_resolve_gtitles, args=(missing,), daemon=True).start()


@router.get("/artifacts")
def artifacts() -> dict[str, Any]:
    idx = _Index()
    _index_projects(idx)
    _index_chat_plugin(idx)
    _index_sessions(idx)
    items = sorted(idx.items.values(), key=lambda a: a["ts"], reverse=True)
    _apply_google_titles(items)
    _indexed_files.clear()
    _indexed_files.update(a["path"] for a in items if a.get("path"))
    groups: dict[str, dict[str, Any]] = {}
    for a in items:
        g = groups.setdefault(a["group"]["id"], {**a["group"], "count": 0, "updated_at": a["ts"]})
        g["count"] += 1
    return {"items": items, "groups": sorted(groups.values(), key=lambda g: g["updated_at"], reverse=True)}


@router.get("/artifacts/file")
def artifact_file(path: str = Query(...)) -> Any:
    from fastapi.responses import FileResponse

    if path not in _indexed_files or not os.path.isfile(path):
        raise HTTPException(status_code=404, detail="not an indexed artifact")
    return FileResponse(path, filename=os.path.basename(path))
