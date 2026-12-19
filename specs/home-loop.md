# Hermes Home build loop (started 2026-12-02 ~18:05, ~1 h, one item per 10-min tick)

Goal (Haoming): go/hermes is the main page — a Grok Bot-style home on the Hermes Webapp.
Borrow Grok Bot's *ideas* (always-on computer, spawn teams, workers, modes), not its infra.
Everything runs on Hermes built-ins: Kanban swarm/boards, profiles, projects + worktree
workspaces, skills (`skills.external_dirs`), memory, cron. Plugins live in `~/.hermes/plugins/`.

## Facts
- Webapp https://macbook-pro-2.tail9e1b2b.ts.net (login haoming / `~/hermes-portal/.secrets/webapp-password.txt`).
  Playwright login script: scratchpad `webapp-e2e/tslink.mjs`. No-login remote mode is impossible (Hermes removed it).
- golink: `curl -H 'Sec-Golink: 1' --data-urlencode short=X --data-urlencode long=URL http://go/`.
  Live: go/paper, go/hermes. TODO go/email once the inbox tab path is known.
- Workers team-worker-1/2/3, team-reviewer: model custom:autoroute, external_dirs
  [~/.hermes/skills, ~/.grok/skills, ~/.grok/bundled/skills], memories → ~/.hermes/memories, Google token symlinks.
- Coding mode plumbing VERIFIED: `hermes kanban boards create X` + `hermes project create NAME PATH --slug X --board X` + `hermes kanban --board X create GOAL --assignee W --project X --workspace worktree` → worker commits on branch `X/<task>` in `<repo>/.worktrees/<task>` (demo: ~/hermes-portal/var/coding-demo, task t_d85c9c84). UI only needs to call these + git/gh for diffs.
- gh logged in as haoming-chen2006. Kanban tasks support `--workspace worktree --branch` and `--project`.
- DigitalOcean droplet `hermes-cloud` (sfo3, 2vCPU/4GB, $24/mo, SSH key macbook-hermes, startup script
  installs Tailscale) is filled in and waits for Haoming's card. Once it exists: find its IP in the DO tab,
  `ssh root@IP`, `tailscale up --ssh` (Haoming approves link), then migrate Hermes with `hermes profile export/import`.

## Backlog (top = next). Mark [x] with a one-line result.
- [x] Home agent done: Mission Control at #/mission-control (plugin ~/.hermes/plugins/mission-control, desktop/plugin.js + dashboard/plugin_api.py, symlinked into ~/.hermes/desktop-plugins). Spawn/thread/onboard verified; screenshots scratchpad webapp-e2e/mc/. Inbox agent still running.
- [x] Inbox agent done: Email at /#/email (plugin ~/.hermes/plugins/inbox, cron 963fec90d4ae 7:30). go/email → https://macbook-pro-2.tail9e1b2b.ts.net/#/email verified. Test draft to noreply@github.com left for Haoming to discard; old triage cron bf6a7f9dbe05 overlaps.
- [x] (MC agent, 18:5x) Workspaces Work/Coding + Code page (branches, diff vs main, files, PR) + Skills tab (84 skills, drag→auto_load) all verified w/ screenshots. Modes on Home: "New workspace" → **Work mode** (preloads email/calendar/google-docs/paper skills,
      work board) or **Coding mode** (pick/clone a GitHub repo via gh, `hermes project` + board,
      worker tasks on `--workspace worktree` branches).
- [x] Coding page: repo file tree + file viewer, per-worker branch diff vs main, PR status via gh,
      "open PR" button. Read-only code viewing first.
- [x] Skills panel: browse Hermes + Grok skills, toggle/drag skills onto a worker (writes that profile's
      skills config), search.
- [x] Server setup DONE (18:3x): Hermes v0.23.6 + 5 profiles + LiteLLM (systemd user units hermes-gateway, hermes-litellm, linger) on hermes-cloud; crons PAUSED; Discord OFF; board https://hermes-cloud.tail9e1b2b.ts.net (go/cloud) verified login+chat; ufw tailnet-only; Mission Control synced. Remaining: Discord/cron cutover needs Haoming's OK; sync inbox plugin when done. Old notes: droplet hermes-cloud LIVE at 143.198.144.45 (ssh root@ works with Mac key). `tailscale up --ssh --hostname hermes-cloud` APPROVED — server is hermes-cloud on the tailnet (100.79.225.119); after setup, firewall public SSH (ufw allow in on tailscale0, deny 22 public). Next: install Hermes (official installer, see local docs), `hermes profile export` default + workers on Mac → import there, copy ~/hermes-portal/litellm (+.env), ~/.hermes/plugins, google token, skills, ~/.grok skills; systemd units for gateway + litellm; tailscale serve 9120 there; then repoint go/hermes.
      Bundle READY: ~/hermes-portal/var/migrate/{default,team-*}.tar.gz (no secrets). Copy separately: ~/.hermes/.env, google_token.json, google_client_secret.json, ~/hermes-portal/litellm (.env), ~/.hermes/plugins, ~/.grok/{skills,bundled/skills}, ~/.config/paperd/token (paper skill calls 127.0.0.1:4791 → needs the Mac; on server keep it Mac-only or tunnel).
      CUTOVER RULES: import cron jobs PAUSED on server; never run two gateways with the same Discord token — server gateway starts with Discord disabled until the Mac gateway is stopped (ask Haoming before stopping the Mac one).
- [x] (MC agent) Always-on card: /servers endpoint, tailscale+HTTPS check, cross-links. Always-on server status card (droplet reachable? Hermes running there?).
- [x] (MC agent) 390px no h-scroll on all views, empty states, dark mode, Grok skill descriptions fixed. Polish: mobile layout, dark mode, empty states; full e2e screenshot pass.

## Log
- 18:10 tick 1: agents still running; verified coding-mode plumbing via CLI (project+board+worktree task → worker committed subtract()+tests on its own branch). DO droplet not created yet (awaiting card).
- 18:2x: droplet created by Haoming (payment added). SSH works; Tailscale login link sent. Haoming keeps password sign-in.
- 18:13 tick 2: agents still running; exported 5 profiles to ~/hermes-portal/var/migrate; server cloning Hermes v0.23.6; Tailscale approval pending.
- 18:15: hermes-cloud joined tailnet; Hermes installer running.
- 18:3x: server fully up (see backlog). Google token symlinks → hard links on Mac+server (Hermes rejected symlinked credential files). go/cloud added.
- 18:31: Email reviewed (screenshot good), go/email live; modes/code/skills delegated to the MC agent.
- 18:3x tick: Email plugin synced to hermes-cloud (API mounted, 401 w/o auth = OK; digest stays Mac-side until cutover since server cron paused). MC agent working on modes/code/skills.
- 18:4x tick: server healthy; memory notes updated; MC agent still on modes/code/skills.
- 18:50 tick: hold — MC agent actively editing plugin.js (18:44); remaining items all in its files.
- 19:0x: MC extensions reviewed (code branch diff + skills drag screenshots good); synced to hermes-cloud.
- 19:00: last two items (server card, polish) delegated to MC agent.
- 19:00 tick: hold, MC agent on server card + polish.
- 19:1x: backlog complete; synced to hermes-cloud; loop stopped.
- 20:3x: Chat + Projects (class projects) + Reminders done; sessions archived; synced to hermes-cloud (fixed stale desktop-plugins/mission-control dir there).
- 23:3x: global hub (hub tool/CLI/skill, all profiles + server), manager SOUL rewrite + per-turn crew roster, worker Session view, Artifacts page (#/library), copyable boards, persistent drafts, Work project + paper-worker. Verified via Playwright + live manager turns.
