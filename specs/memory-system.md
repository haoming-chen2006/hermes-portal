# Hermes long-term memory: design spec

Status: **built and live on 2026-12-03** (overnight build; log in `overnight-memory-log.md`).
Owner: the hub plugin (`~/.hermes/plugins/hub`), mirrored on hermes-cloud.

## 1. Goal

Haoming's request: agents should be able to query a memory backend that's built into the system,
and every prompt should remind them how to query it. The corpus is all text and can get big, so it
should live on the rented cloud server (hermes-cloud). Conversations should be stored automatically
when they get large, with short summaries, so search runs over the small summary space before
drilling into full text. Cost matters: agents make targeted queries and never load everything.

## 2. Research summary (what others do, and what we took from it)

| System | Core idea | What we took / rejected |
|---|---|---|
| **MemGPT / Letta** | Tiers: core blocks always in context, *recall* (full message log, searchable), *archival* (vector store), plus sleep-time agents that consolidate in the background. Letta's own test: a grep/file-tools agent over raw history scored 74% on LoCoMo, beating Mem0's reported 68.5%. | **Took:** keep the raw log as the source of truth, consolidate in the background, and let the agent drill down by tool. The curated `MEMORY.md` stays the "core" tier. |
| **Mem0** | Per-message LLM fact extraction with ADD/UPDATE/DELETE against similar memories. LoCoMo: 66.9 (graph variant 68.4) vs 72.9 for full context, at about 1.8k tokens per answer. | **Rejected as the main store.** An LLM call per message is costly, and the facts lose information (full context still beat it). We keep a light version: each segment summary carries a list of atomic facts. |
| **Zep / Graphiti** | Temporal knowledge graph (episodes → entities/facts with validity intervals), hybrid BM25 + vector + graph search with rerankers. LongMemEval 71.2 vs 60.2 for full context, but assistant-said questions dropped from 94.6 to 80.4 because extraction loses detail. | **Rejected:** a graph database is heavy to run at this scale. **Took:** keep episodes losslessly, use hybrid search, and treat time as first-class (since/until filters, dates in every summary and fact). |
| **LangMem** | Semantic, episodic and procedural memory with a background memory manager. p95 search latency of 60 s in the Mem0 paper. | **Took:** extraction stays off the hot path. |
| **A-MEM** | Zettelkasten-style notes with LLM-made links that evolve over time. | Rejected: too much LLM churn for the benefit. |
| **Anthropic memory tool / Claude Code / ChatGPT** | A client-side `/memories` file tool plus context editing. Claude Code dropped vector RAG for agentic grep. ChatGPT keeps saved facts plus a summary of recent chats. | **Took:** a small tool surface (`recall` → `read`) that the agent drives, plus a short always-on prompt reminder. |
| **RAPTOR / LongMemEval** | Summary trees; LongMemEval found that **summaries alone make worse retrieval keys** (session-summary keys R@5 0.57 vs raw 0.71), while **fact-augmented keys** help (+9% recall) and so does time-aware filtering. | **Shaped the design:** summaries are a navigation layer, *not* the only key. We also index raw passages (BM25 + vectors) and fuse the two. We use a 2-level tree (segments → episode). |
| **Hybrid retrieval in SQLite** | FTS5 BM25 + vectors fused with Reciprocal Rank Fusion. | **Took as is.** No sqlite-vec or numpy in Hermes's Python, so vectors are pure-stdlib float32 blobs scored by dot product (fine at our scale). |

**What Hermes already ships** (checked in `~/.hermes/hermes-agent`):
- The built-in `MEMORY.md`/`USER.md` (curated, about 2.2k chars, nearly full; one test turn tonight
  tried to save a fact there and failed with "memory limit full").
- `session_search`: FTS5 over **one** profile's `state.db`, with no LLM and no semantic search.
- One external **memory provider** per profile (`agent/memory_provider.py`). Bundled: RetainDB
  (cloud SaaS, $20/mo) and ByteRover (the `brv` CLI). Catalog: Honcho, Mem0, Hindsight, OpenViking,
  Holographic, Supermemory, Memori.
- Plugin hooks: `on_session_end` (fires after every turn), `on_session_finalize`, `post_compaction`.
- `ctx.llm` for in-process plugin LLM calls.

Why not adopt a provider:
- Every provider is **profile-isolated by contract**, but we need one memory across 19+ profiles
  and two machines.
- Most are SaaS (data leaves the setup) or need a heavy self-hosted stack (Postgres/Docker: Hindsight
  local, Mem0 OSS, Honcho self-hosted, OpenViking) on a 4 GB VM.
- Only one provider can be active per profile, and each adds its own competing tools. Haoming
  explicitly wanted one backend, and agents already use the `hub` tool.

So the design borrows the platform's real infrastructure instead: Hermes's plugin, hook and cron
systems, the LiteLLM router (models and embeddings), systemd on the server, Hermes's own secret
redactor, and `state.db` as the source of truth. On top of that it adds one small store.

Important finding: **Hermes compaction is in place.** Compacted messages stay in `state.db` with
`active=0, compacted=1`. The keyword hub indexes only `active=1`, so compacted history was
invisible to it. The memory layer ships `active=1 OR compacted=1` (minus the compaction summary
row), so "store the whole content when the context fills up" is satisfied by construction: nothing
is lost, and compaction is also a re-summarise trigger.

## 3. Design

```
 Mac (all profiles)                         hermes-cloud
 state.db ×19, project chats, Chat page     state.db ×18 ...
        │  memory_ship.py                          │ memory_ship.py
        │  (cron 10 min + session hooks)           │ (systemd timer 10 min + hooks)
        └──── POST /v1/ingest (tailnet, bearer) ───┤
                                                   ▼
                              memory_server.py  (hermes-memory.service, :4830)
                              ~/.hermes/hub/memory.db  (SQLite WAL)
                              background summariser → LiteLLM :4820
                                 gpt-6-luna (summaries) · text-embedding-3-small (512-d)
        ┌──── POST /v1/recall · /v1/read ──────────┤
 hub tool (action=recall / read memory=)    hub tool (same)
 fallback: local keyword hub if unreachable
```

### Storage location
The single store lives on **hermes-cloud**, at `~/.hermes/hub/memory.db` (about 52 MB after the
backfill). It keeps working when the Mac sleeps. Mac agents query it over the tailnet
(`http://100.79.225.119:4830`) with a bearer token (`~/.hermes/hub/memory.token`, mode 600, on
both machines). When the server is unreachable, `recall` degrades to the Mac's local keyword index
and says so.

### Data model (memory.db)
- `episodes`: one conversation, with id `<machine>:<profile>:<kind>:<ref>` and short id
  `m<8 hex>` (what agents see).
  - Fields: machine, profile, kind (session | cron | project | chat), source (discord, cli,
    oneshot, kanban, subagent, project-chat, chat-page …), ref (session id …), title, project,
    started/ended, episode summary + keywords, embedding, finalized.
- `segments`: deterministic slices of an episode, ≤ 24k chars (about 6k tokens), with a new slice
  after an 8 h gap.
  - Each carries its **full text**, plus an LLM `title`, `summary` (3–6 sentences), `facts`
    (dated atomic facts), `keywords`, an embedding, and a status (pending/done).
  - The cut is stable on any prefix: appending messages never changes earlier segments, so only
    the open tail gets re-summarised.
- `chunks`: about 1200-char passages of segment text. FTS5 (`chunk_fts`) indexes all of them; they
  are embedded except for cron runs.
- `sums` + `sum_fts`: one searchable document per segment (and per multi-part episode) holding
  title + summary + facts + keywords (fact-augmented key).
- `usage`: every LLM and embedding call with tokens and LiteLLM's `x-litellm-response-cost`.

### Ingestion triggers
1. **Per turn, debounced**: the `on_session_end` hook (fires after every turn on CLI, one-shot and
   gateway) spawns a detached `memory_ship.py --trigger turn --session ID`, at most once every
   2 minutes per session.
2. **Session end / compaction**: `on_session_finalize` and `post_compaction` spawn a ship with
   `finalized` set, so it is summarised immediately.
3. **Periodic safety net**: every 10 minutes the shipper scans all stores on its machine.
   - Mac: Hermes cron job `9a25d231861b`, `--no-agent`, script `~/.hermes/scripts/hub_memory_ship.py`.
   - Server: `hermes-memory-ship.timer`.
   - Only changed episodes (by message-count/max-id signature) are sent.
4. **Summary gating (the "context threshold")**: a full segment (about 6k tokens) is closed and
   summarised.
   - The open tail is summarised once the conversation has been idle for 20 minutes, or is
     finalized or compacted.
   - It is re-summarised only after growing 25% or more.
   - One-shot, cron, kanban and subagent sessions count as finalized.
   - Multi-segment episodes then get an episode-level roll-up summary.

What gets shipped:
- All profiles' sessions except `tool` integrations, and sessions with under 200 chars of
  user+assistant text.
- Cron runs: the prompt is cut to 1500 chars (it's the same every run) and tool results to
  200 chars. Their summary is extracted from the run's own final output, with no LLM call.
- Project-manager chats come from Mission Control's jsonl (which replaces the backing manager
  session), and Chat-page conversations are included too.
- Tool results are capped at 400 chars.
- Text passes through Hermes's `agent.redact.redact_for_egress` before leaving the machine.

Forgetting: put a session id or episode id in `~/.hermes/hub/memory_exclude.txt` on the machine
that owns the session. It is never shipped, and it is deleted from the server on the next ship.

### Retrieval
`recall(query, since, until, profile, project, source, limit≤10, default 5)`:
1. Embed the query (one call, about $0).
2. Build four ranked lists over the allowed segments (after filters):
   - vector over segment and episode summaries
   - BM25 over summary docs
   - vector over chunks, rolled up to segments
   - BM25 over chunks, rolled up to segments
3. Fuse them with **Reciprocal Rank Fusion, k=10**. A small k lets a #1 in one list beat being
   mid-pack in all four; huge Discord sessions with 90 segments otherwise crowd out small, exact
   memories. k=60 failed a real test query; k=10 fixed it without losing anything on the eval.
4. Keep at most 2 segments per episode. Return per hit: `memory` id, title, when, where, summary
   (≤600 chars), best matching snippet, and part n of N.

The full response is about 5k chars (about 1.3k tokens).

`read(memory, query?, limit≤6, chunk?)` returns the best 3 passages of that memory's full text
(BM25 + vector RRF within the episode/segment), or one passage by number. With no query it returns
the summary, facts and the first and last passages. The response is ≤4.2k chars (about 1k tokens).
It never returns a whole transcript.

### Query API (what agents call)
```
hub action="recall" query="<what you want to remember, in words>" [since="30d"|"2026-11-01"] [until=…] [profile=…] [project=cs-161]
hub action="read"   memory="m3c1c33ba#41" query="<the detail you need>"
hub action="read"   memory="m3c1c33ba#41" chunk=1240
```
CLI: `hub recall …`, `hub read memory <id> [detail words]`, `hub memory-stats`, `hub ship`.
HTTP: `POST /v1/recall`, `POST /v1/read`, `POST /v1/ingest`, `POST /v1/kick`, `GET /v1/stats`,
`GET /health`.

### Prompt reminder (managed SOUL block, synced to every profile on both machines)
```
## Global memory — the `hub` tool
You are one of several Hermes agents (profiles) working for Haoming; each only remembers its own
sessions. The **`hub` tool** is the shared memory of all of them (Mac + cloud). Use it before
saying you don't know something from the past, and never load whole transcripts:
- **Recall past conversations** (what was discussed/decided/done, by any agent, incl. compacted
  context): `hub action="recall" query="<what you want, in words>"` (+ optional `since="30d"` or
  `"2026-11-01"`, `until=`, `profile=`, `project=`) → ≤5 ranked memories with summaries. Then
  `hub action="read" memory="<id>" query="<the detail>"` → just the best passages of that one.
- **Exact keywords / other stores** (Kanban cards, email digest, paper notes, schedule, reports):
  `hub action="search" query="<2-5 keywords>"` → `hub action="read" chunk="<chunk>"`.
Listings: … If `hub` is not in your tool list it is behind tool search: call it directly with
`tool_call(calls=[{"name": "hub", "arguments": {...}}])` …
```
That is about 250 tokens per call, about 80 more than the previous hub paragraph.

## 4. Cost

| Item | Measured |
|---|---|
| Backfill: 393 segment summaries (gpt-6-luna) | 1.88M in / 0.22M out tokens, **$0.337** |
| Episode roll-ups (27) | $0.009 |
| Embeddings (summaries + about 6.2k chunks, 2.2M tokens) | $0.044 |
| **Backfill total** | **≈ $0.39** (cap was $3) |
| Per new segment | about $0.001 |
| Per recall query | 1 embedding (about $0.0000004) + about 1.3k tokens in the agent's context |
| Per read | about 1k tokens in the agent's context |
| Daily safety cap | `HUB_MEMORY_DAILY_USD=1.0` (in the systemd unit); the summariser stops at the cap |

Expected steady state is a few cents a day. In agent turns, the base prompt (about 42k tokens per
call, mostly cache reads) dominates, not memory.

## 5. Rollout (done)
1. Added `text-embedding-3-small` to the **server** LiteLLM config (backup `config.yaml.bak.<epoch>`).
   Mac LiteLLM is untouched: the Mac never embeds.
2. Deployed `memory_server.py` as `hermes-memory.service` (127.0.0.1 + tailnet IP, :4830,
   TZ=America/Los_Angeles).
3. Backfilled the Mac (454 episodes) and the server (17).
4. Extended the `hub` tool and CLI, added the hooks, the periodic ship (Mac cron + server timer),
   the SOUL block, and SKILL.md 1.1.0.
5. Verified with real agent turns on both machines (see the log).

## 6. Known gaps / next steps
- The gateway caches plugin code per profile scope. Profiles that loaded `hub` before tonight's
  edits get the new **hooks** only after the next gateway restart; until then the 10-minute periodic
  ship covers them. The recall action itself was live in the gateway from 00:39.
- `hub` is a plugin tool, so Hermes tool search **always defers** it (no eager override exists for
  plugin tools). Agents spend 1–2 extra calls on `tool_search`/`tool_describe` before the first
  `hub` call, despite the SOUL hint.
- Eval is small: 16 hand-written paraphrased questions; episode-level recall@5 16/16, hit@1 10/16,
  MRR 0.81, versus 9/16 for the keyword hub. Extend `tests/memory_eval.py` as real misses show up.
- No fact supersession (Graphiti-style validity intervals). Summaries are dated, and recall returns
  dates so the agent can prefer newer memories.
- The store holds only conversations. Cards, email, paper notes and reports stay in the keyword hub
  (`action=search`).
- No server backup of memory.db yet. It is rebuildable from the source `state.db` files: delete
  `ship_state.json` and re-ship, for about $0.4.
- A UI page (Memory browser: stats, search, forget button) would belong in mission-control. It is
  not built, since another agent owns the UI.
