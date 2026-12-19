# Overnight memory-system log (2026-12-03)
(times PST; early entries reconstructed from file/journal timestamps)

- 00:21 Start. Read hub plugin (hub_core.py, hub_index.py, __init__.py, sync_soul.py, soul_block.md).
- 00:25 Hermes survey: memory providers = one external provider per profile (ABC agent/memory_provider.py);
  bundled RetainDB (cloud $20/mo), ByteRover (brv CLI); catalog: Honcho, Mem0, Hindsight, OpenViking,
  Holographic, Supermemory. All are per-profile isolated. Core has session_search (FTS5, per-profile, no LLM)
  and MEMORY.md/USER.md. Plugin hooks include on_session_end (per turn), on_session_finalize, post_compaction.
- 00:27 Data: ~490 sessions Mac; 370 cron (13 MB u/a text), 19 discord (1.3 MB), few cli/oneshot/kanban.
  Web research delegated to a background agent.
- 00:28 Research agent done (Letta/Mem0/Zep/LangMem/A-MEM/Anthropic memory tool/RAPTOR/LongMemEval/hybrid RRF).
  Key lesson: summaries alone lose info (LongMemEval: summary keys R@5 .57 vs raw .71); fact-augmented keys
  and hybrid BM25+vector with RRF help; time filters first-class; background extraction.
- 00:29 Found: compaction in Hermes is IN PLACE (messages get active=0, compacted=1). Existing keyword hub
  indexes active=1 only, so compacted history is invisible to it. Memory layer will include compacted=1.
- 00:29 Server: no numpy/sqlite-vec/yaml in Hermes python (Mac lacks numpy too) -> pure-stdlib vectors.
  Tailnet port 4830 on 100.79.225.119 reachable from Mac (tested with throwaway http.server).
- 00:30 Server LiteLLM: backed up config.yaml.bak.<epoch>, added text-embedding-3-small (mode embedding),
  restarted, verified 512-dim embedding + gpt-6-luna chat; LiteLLM returns x-litellm-response-cost header
  (used for cost accounting). Mac LiteLLM left untouched (Mac never embeds; server does).
- 00:33 Built memory_store.py / memory_llm.py / memory_server.py / memory_ship.py; server unit hermes-memory (127.0.0.1+tailnet :4830, TZ LA, daily cap $3 for backfill). Test segment summaries good (~$0.001/segment). Started full Mac backfill ship.
- 00:37 Mac backfill shipped: 454 episodes (74 sessions, 370 cron, 8 project chats, 2 Chat), 733 segments.
  Server shipped its own 17. Summariser running (4 parallel, gpt-6-luna, ~$0.001/segment).
- 00:40 hub tool: new action=recall, read memory=<id>; fallback to local keyword search if server down.
  Hooks on_session_finalize + post_compaction spawn a background `memory_ship.py --session`.
  CLI: hub recall / read memory / memory-stats / ship. SKILL.md 1.1.0. SOUL block rewritten (~960 chars
  memory part) and synced on all profiles both machines (refresh-prompts run by sync_soul).
- 00:41 Scheduling: Mac Hermes cron 9a25d231861b "Memory ingest (hub → hermes-cloud)" every 10m,
  --no-agent script ~/.hermes/scripts/hub_memory_ship.py, deliver local. Server: systemd
  hermes-memory-ship.timer every 10 min (did NOT touch the paused server Hermes crons).
- 00:42 Verified `tools list` shows hub enabled on all 19 Mac profiles and 18 server profiles
  (paper-worker does not exist on the server).
- 00:43 E2E #1 (Mac, manager, via gateway): "CS 161 Project 1 DUE threshold?" → tool_search → hub recall
  (since/until Oct) → correct "60/70, ~15 min (30-min slot), CS 161 Exam Prep Oct 13". 211k input tokens over
  5 API calls (167k cache-read); hub result ~5k chars.
- 00:45 Found stream-json display caps tool output at 5000 chars (display only). Trimmed read output anyway
  (no summary/facts when a query is given → ~4.2k chars).
- 00:46 E2E #2 (Mac manager): Page Mill commute → recall + read memory → "Redwood City, 20–35 min, Oct 20". 
- 00:47–00:55 New-session ingestion: chat --query-file runs inside the Mac gateway (platform=local); its
  plugin scopes loaded hub before the hooks existed, so on_session_finalize never fired for one-shots.
  Added debounced on_session_end hook (fires every turn) + hook.log audit. Profiles whose scope loaded later
  (builder-worker) show hook ships in hook.log; a gateway restart (denied to me by the permission
  classifier) activates hooks everywhere. Periodic cron (10 min) shipped the test sessions regardless
  (e.g. the 00:47 session was in ship_state by 00:53).
- 00:50 Backfill complete: 764/765 segments done, total spend $0.39 (summaries $0.337, embeddings $0.044,
  roll-ups $0.009). Lowered daily cap to $1.
- 00:51 Cloud E2E: default profile on hermes-cloud recalled a fact from a Mac session made 3 min earlier
  (58.6k input tokens, 3 calls).
- 00:52 Recall miss on "when and where do I meet my hackathon teammate" (exact memory ranked 5th): giant
  Discord sessions dominate RRF at k=60. Switched RRF k to 10 → ranked 2nd; eval unchanged at 100% R@5.
- 00:53 Eval (tests/memory_eval.py, 16 paraphrased questions): memory recall@5 16/16, hit@3 16/16,
  hit@1 10/16, MRR 0.81; keyword hub (sessions) 9/16.
- 00:55 Fallback test: memory.json pointed at a dead port → recall returned local keyword hits with a note.
- 00:56 Added memory_exclude.txt ("forget"): purged my test sessions with fictional facts (Project Lanternfish)
  and the E2E recall sessions from the store (sessions themselves remain in state.db).
- 00:58 Cloud E2E (manager on hermes-cloud): Page Mill commute → correct answer, 253k input tokens / 6 calls.
- 00:59 Coordinator asked for a "Local computer" line in the SOUL block → added + synced both machines.
- 01:00 Spec written: specs/memory-system.md. Mac + server plugin files md5-identical.
