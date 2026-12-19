---
name: hermes-hub
description: "Global memory for this Hermes setup: keyword search and read over every agent's past sessions, Chat conversations, project chats + Kanban cards, all scheduled jobs/reminders and their reports, and artifacts — plus `recall` by meaning where a memory server is configured — via the `hub` tool or `hub` CLI."
version: 1.1.0
author: hermes-portal
metadata:
  hermes:
    tags: [Memory, Search, Sessions, Schedule, Reminders, Artifacts]
    related_skills: [this-computer]
---

# hermes-hub — the global memory (keyword-search database)

Each Hermes profile (default, manager, every worker) only remembers its own sessions and cron
jobs. The hub indexes **all of them plus every plugin store** into one SQLite FTS5 database
(`~/.hermes/hub/index.db`, refreshed incrementally on every search, ~20 ms). Read-only.

**Cost rule: search, then read one chunk.** A search returns ≤8 ranked snippets (~3k chars).
`read chunk=<hit.chunk>` returns that passage and its neighbours (~1–3k chars). Only open a whole
item (`read source=… id=…`, capped at the latest ~6k chars) when the passage isn't enough.

## `recall` — by meaning, when a memory server exists
`recall` asks a long-term memory server (summaries + embeddings of every conversation) configured
in `~/.hermes/hub/memory.json` + `memory.token`. A fresh install has none: `recall` then returns
keyword hits from the local hub and says so in its `note`. That is expected, not an error — open
the hits with `read chunk=…`, or use `search` directly.

```
hub action="recall" query="what did we decide about the launch date" since="60d"
hub action="read" chunk="<chunk from a hit>"
```
Filters: `since`/`until` (`7d`, `3w`, `2m`, `YYYY-MM-DD`), `profile`, `project` (slug), `source`
(sessions | projects | chat | schedule).

## Tool (preferred) — `hub`
| action | use for | key args |
|---|---|---|
| `overview` | what exists right now (profiles, counts, latest activity) | — |
| `search` | keyword search, ranked (or `sort=recent`) | `query`, optional `source`, `profile`, `limit` |
| `recent` | latest activity, optionally one source | `source`, `limit` |
| `read` | open a hit: `chunk` = just that passage (preferred); `source`+`id` = whole item, capped | `chunk` or `source`+`id` |
| `recall` | past conversations by meaning (see above) | `query`, `since`, `until`, `profile`, `project` |
| `schedule` | every cron job / reminder / watch on **every** profile, next run, last status, latest report | — |
| `projects` | projects, managers, crews, open/done cards | — |
| `artifacts` | files, links and Studio pages produced, newest first | `project` |
| `email` | latest email digest — only where the Email plugin is signed in to Google; empty otherwise | `query` filter |
| `paper` | paper-notebook notes — only where a paper notebook is installed; empty otherwise | `query` |

Sources: `sessions` (all profiles: CLI, cron, workers' Kanban runs, manager chats), `chat` (Chat
page), `projects` (manager group chats), `cards` (Kanban cards + handoffs), `reports`
(cron/reminder outputs), and `email` / `paper` where those exist.

Every hit carries `chunk` (cheap read) plus `source`/`id` (whole item).

## CLI (same thing, from the terminal)
```bash
hub overview
hub search "quarterly report draft" --limit 10
hub search invoice --source sessions --profile manager
hub read cards t_f70ab10d          # whole card
hub read chunk "<chunk from a hit>"  # one passage
hub read sessions <id> --profile team-worker-1
hub schedule
hub artifacts
```
(`hub` is `~/.local/bin/hub` → `~/.hermes/plugins/hub/bin/hub`.)

## Rules
- Read-only. To change things use the owning tool: `hermes [-p PROFILE] cron pause|resume|remove ID`
  (the `manage` field in `schedule` gives the exact command — confirm with the owner before pausing
  or removing their jobs), Kanban for crew work.
- Copy links and ids exactly from hub output; never retype them.
- An empty `email` or `paper` listing means that store is not set up on this machine; say so
  instead of guessing.
