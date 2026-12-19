# Overnight self-evolve log (2026-12-03)

## 00:30 research
- Webapp loads disk plugins from ~/.hermes/desktop-plugins/<folder>/plugin.js via /api/desktop-plugins/* (hermes_cli/web_routers/desktop_plugins.py). Linked FOLDERS are followed; linked plugin.js FILES are refused.
- Browser bridge has no fs-watch: the runtime loader polls every ~5 s (visible tab) for new/removed folders -> a NEW feature folder appears without reload; a removed folder retires the plugin. EDITS to an already-loaded plugin.js need ⌘K "Reload desktop plugins" or a page reload in the webapp.
- Folder name need not equal id (loader tolerates), but duplicate ids in one scan fail; keep 1 folder per id.
- Backend: /api/plugins/<id> routers mount at startup AND hot-mount on first request (web_server_dashboard._PluginApiHotMount) if the plugin is in plugins.enabled. A mounted plugin_api.py is never re-imported -> editing it needs a gateway restart. => feature backends must NOT be new routers; run them through one generic workshop router, out of process.
- Prior art: Open WebUI Tools/Functions (arbitrary Python in-process, admin-only by policy, several CVEs where the gate was bypassed); Letta source-defined tools run in E2B sandboxes, not the API server; Hermes's own docs: the disk-plugin loader is error isolation only, not a sandbox.

## 00:40 built core
- ~/.hermes/plugins/workshop: workshop_core.py (repo/validate/publish/revert), runner.py (out-of-process actions), cli.py + bin/workshop (-> ~/.local/bin/workshop), validator/ (playwright-core 1.49.1 + bundled React 19.3 + SDK stub; smoke.mjs), template/, dashboard/plugin_api.py (fixed router: features, call, build jobs), webapp/plugin.js (Workshop page + window.hermesWorkshop bridge).
- Unit-tested in a temp WORKSHOP_HOME: scaffold/check/enable/update/revert/disable/reenable all OK; check rejects JSX, foreign imports, fetch, secrets, rmtree, unlisted hosts, render-time ReferenceError.
- `hermes plugins enable workshop` (config.yaml backed up) -> backend HOT-MOUNTED on first request, NO gateway restart. desktop-plugins/workshop symlink -> Workshop page appeared in the live webapp, no errors.
- Skill: ~/.hermes/skills/software-development/webapp-feature-builder/SKILL.md
- Profile builder-worker onboarded via mission-control onboard_worker() (template-worker clone, auto_load webapp-feature-builder). Called the function in-process; did not edit mission-control files (coordinator owns them for the next hour).

## 00:45 E2E feature 1 PASSED
- Workshop page → typed "Add a sidebar page that shows my next 3 scheduled jobs" → Build it. builder-worker took ~105 s: read template, ran `hub schedule`, wrote backend.py + plugin.js, `workshop call`, `workshop check`, inspected smoke.png with vision, `workshop enable`. Commit 763cbc6.
- "Next jobs" row appeared in the open page's sidebar with NO reload; clicked it in a fresh session → 3 real jobs (Memory ingest 00:49, Reminders upkeep 00:56, Costco 01:05) matching `hub schedule`. Screens: scratchpad webapp-e2e/ws/f1-3-done.png, f1use-c-clicked.png.
- Gateway was restarted by the coordinator (00:39) while my first POST /build was in flight; that request was lost (no job), retry worked. Jobs file + _recover() handles interrupted ones.
- Chat plugin edited (backup plugin.js.bak.1796287135): composer "Build" button + `/build ` prefix → window.hermesWorkshop.build → navigate /workshop; sidebar order adds workshop:nav after Artifacts.

## 00:55 more E2E
- Feature 2 from the CHAT page: typed request in Chat composer → clicked new "Build" button → landed on /workshop, job ran 135 s → "Copy digest" status-bar button appeared (no reload). Clicked it in a fresh session: clipboard == digest.json summary exactly; toast "Today's email digest summary copied." Screens ws/f2-*.png, ws/f2use-c-clicked.png.
- Update via a plain DEFAULT-profile session (`hermes chat`, no workshop prompt): agent loaded the skill on its own, edited next-jobs to 5 jobs + countdown, enable → v2 (1a13a43). NOTE: v2 had a real bug (every countdown "in <1 min"); the smoke gate can't judge semantics. That is exactly what roll back is for:
- REVERT demo in the webapp: Workshop → Next jobs → History (2 versions) → Roll back → confirm → page reloads → Next jobs shows the v1 (3 jobs, no countdown). Commit 0ac9fd6. Screens ws/r1-v2.png, r2-history.png, r3-confirm.png, r4-v1-again.png.
- Kill switch: toggled Copy digest off → button gone from status bar in 5.0 s without reload; on → back in 5.0 s. Delete with confirm on a throwaway feature → gone (commit a12e907, recoverable from git).
- PROJECTS path: Kanban card on board `default` assigned to builder-worker (what the manager does) → dispatcher ran it 79 s → "Email to-dos" sidebar page live; renders "No urgent / No needs-reply items" which is correct (today's digest is 43 low + 13 fyi).
- Harness note: someone replaced Playwright's chromium-1234 with 1228 mid-night; validator auto-discovers browsers so it kept working; patched scratchpad login.mjs to pick any installed chromium (backup kept).

## 01:20 cloud + polish
- Update banner verified: Workshop page open, feature republished from CLI → "A feature was updated since this page loaded. Reload to apply" after 4 s → click → new version rendered.
- hermes-cloud: rsynced plugins/workshop (+node_modules) and plugins/chat (server copy was identical to my pre-edit backup), skill; ~/.local/bin/workshop; desktop-plugins/workshop link; `hermes plugins enable workshop` (config backed up) → hot-mounted on first request, NO restart. builder-worker onboarded there too.
- Cloud Chromium (tools/chromium-1254) lacked 21 system libs and there is no sudo: `apt-get download` + `dpkg -x` into ~/.hermes/tools/chromium-libs/root; workshop_core sets LD_LIBRARY_PATH for the smoke run. Smoke now passes on the server. If a host has no runnable browser, the smoke step degrades to a warning and the static gate still applies.
- Cloud E2E: hermes-cloud board → Workshop → Build it "Add a sidebar page called Cloud jobs…" → builder-worker built + enabled it (~90 s) → "Cloud jobs" in the cloud sidebar shows the server's 1 active job (crons are paused there, as intended). Screens ws/c-workshop.png, ws/c-cloudjobs.png.
- Quirk (cloud v0.23.6 only): a cold deep link to #/workshop sometimes opens a "New session" view (core treats the path as a session id before the disk scan registers the route; 404s on /api/sessions/workshop). Clicking the sidebar row always works.
- ruff check + format clean for workshop Python. Regression pass on Mac: Chat, Projects, Email, Reminders, Artifacts, Workshop and all ws-* pages render, no page errors.
- Not restarted: Mac gateway still has the pre-ruff (behaviourally identical) workshop plugin_api loaded; only the cosmetic `updated_by` field needs a restart to show. Coordinator restarts will pick it up.
