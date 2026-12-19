# Self-evolving Webapp: the Workshop

Haoming asks an agent for a feature ("add a button that shows my next 3 scheduled jobs") and the
agent builds it into the live Hermes Webapp. Within seconds he can click it. Every agent-built
feature can be turned off, rolled back or deleted from one page.

## Design in one paragraph

The Webapp already has a supported extension mechanism: **disk plugins**. These are plain ESM files
in `~/.hermes/desktop-plugins/<folder>/plugin.js`. The runtime loader polls that folder about every
5 s and mounts new plugins, with error isolation per plugin. The Workshop reuses that loader. It does
not build a new one. Agent features live in their own git repo (`~/.hermes/workshop`), separate from
core plugins. Each feature is a disk plugin with id `ws-<slug>`. A feature is published by linking
`desktop-plugins/ws-<slug>` to a **validated snapshot** (`workshop/live/<slug>`), so the source an
agent edits never goes live until it passes the gate. Feature backends must not add routes, because
new routes would need a gateway restart. Instead they declare `ACTIONS` in `backend.py`, and one
fixed router (`/api/plugins/workshop/call/<slug>/<action>`) runs them **out of process**. Each call
gets a 30 s cap and an environment with no secrets.

## Why this shape (what the research found)

- **What reloads without a restart.** In the browser Webapp:
  - New plugin folders appear on the loader's poll (about 5 s) with no restart and no page reload.
  - Removed folders are retired.
  - Edits to an already-loaded `plugin.js` are *not* hot-reloaded in the browser, because it has
    no fs-watch. Electron has one. Those edits need a page reload or ⌘K "Reload desktop plugins".
  - Backend `/api/plugins/<id>` routers mount at startup, or hot-mount on first request if the
    plugin is in `plugins.enabled` (`web_server_dashboard._PluginApiHotMount`). That is how the
    Workshop itself went live with no restart.
  - A mounted `plugin_api.py` is never re-imported. So per-feature routers would need restarts,
    each of which drops the Discord bot. The generic action runner avoids that entirely.
- **Linked folders vs linked files.** `hermes_cli/web_routers/desktop_plugins.py` follows a linked
  plugin *folder* but refuses a linked `plugin.js` file. So the link is folder-level
  (`ws-<slug> -> live/<slug>`).
- **Prior art.**
  - Open WebUI Tools/Functions run arbitrary Python in-process. Their policy is "admin only", and
    several CVEs bypassed that gate. Lesson: keep agent code out of the server process and gate it.
  - Letta runs source-defined tools in E2B sandboxes, not the API server. Lesson: run agent code
    out of process.
  - Hermes's own docs say the disk-plugin loader gives error isolation only, not a sandbox.
  - Taken together: a separate extensions directory, versioning, a validation gate, a one-click
    kill switch, out-of-process backends, and an honest statement that this is a tripwire, not a
    sandbox.

## Pieces

| Piece | Path |
|---|---|
| Core logic (repo, checks, publish, revert, actions) | `~/.hermes/plugins/workshop/workshop_core.py` |
| CLI agents use | `workshop` → `~/.hermes/plugins/workshop/bin/workshop` (linked in `~/.local/bin`) |
| Out-of-process action runner | `~/.hermes/plugins/workshop/runner.py` |
| Smoke validator (Playwright + bundled React + SDK stub) | `~/.hermes/plugins/workshop/validator/` |
| Templates | `~/.hermes/plugins/workshop/template/` |
| Backend (features, call, build jobs) | `~/.hermes/plugins/workshop/dashboard/plugin_api.py` → `/api/plugins/workshop/` |
| Workshop page + `window.hermesWorkshop` bridge | `~/.hermes/plugins/workshop/webapp/plugin.js` (linked as `desktop-plugins/workshop`) |
| Skill | `~/.hermes/skills/software-development/webapp-feature-builder/SKILL.md` |
| Builder agent | profile `builder-worker` (template-worker clone, auto-loads the skill) |
| Features (git, local only) | `~/.hermes/workshop/features/<slug>/` (live copies in `live/`, reports in `.validation/`) |

## The validation gate (`workshop check`, also run by `workshop enable`)

1. **Static checks.**
   - Imports are limited to `@hermes/plugin-sdk`, `react` and `react/jsx-runtime`.
   - `node --check` parses the file, which also catches JSX.
   - The id must be `ws-<slug>`.
   - These are refused: `fetch`, XHR, WebSocket, `window.hermesDesktop`, `eval`, `new Function`
     and `document.cookie`.
   - In `backend.py`:
     - It must parse, and it must define `ACTIONS`.
     - These are refused: file deletion, `rm -`, cron changes, reads of secrets files,
       `os.environ`, mail clients, and send-message calls.
     - Network libraries are allowed only with hosts listed in `feature.json`.
   - Anything that looks like a secret is refused.
2. **Headless smoke render.** Chromium imports the plugin against a stub SDK with the real React
   19.3. It then:
   - runs `register(ctx)`
   - renders every contribution inside an error boundary
   - clicks up to 6 buttons
   - runs palette commands
   - calls the feature's **real backend actions**

   It fails on any uncaught error, render error, unhandled rejection or backend failure. It also
   fails if nothing visible is registered, or if a sidebar row has no matching route. It records
   the rendered text and a screenshot.

## Flows

- **Workshop page** (sidebar → Workshop): type a request and press **Build it**. This queues a
  `builder-worker` turn (`hermes -p builder-worker chat --query-file -`). Jobs run one at a time,
  with a 20 min budget and live progress (tool steps, then the agent's reply). Below that is the list
  of built features, each with on/off, Open, Roll back, History (restore any version), Last check
  (screenshot) and Delete (with a confirm).
- **Chat page**: the composer has a **Build** button, and a message starting with `/build `
  does the same. Either one hands the text to the Workshop builder and opens the Workshop page.
  Chat itself has no tools.
- **Projects**: add `builder-worker` to a project's crew. The manager delegates a Kanban card to
  it, and the worker follows the skill.
- **Any Hermes session** (default profile or any worker): the skill is in `~/.hermes/skills`, so
  "add a button that…" works anywhere the agent has a terminal.

## Safety limits (be honest)

- A loaded feature runs in the renderer with full app authority. Hermes's loader is error
  isolation, not a sandbox. The static checks are tripwires against mistakes, not against a
  determined adversary. The protections are: only local agents write here, every change is
  versioned, and there is a one-click off switch.
- Backends run as Haoming's user, out of the gateway process, with no secrets in the environment
  and a 30 s timeout. They are not containerized.
- A gateway restart kills an in-flight build job. It is then marked "interrupted".

## Verified overnight (2026-12-03), details in overnight-selfevolve-log.md

| Path | Request | Result |
|---|---|---|
| Workshop page → Build it | "Add a sidebar page that shows my next 3 scheduled jobs" | `next-jobs` live in 105 s, sidebar row appeared without a reload, shows real `hub schedule` data |
| Chat → Build button | "Add a button to the status bar … copies today's email digest summary" | `copy-digest` live in 135 s, clicking it put the exact digest summary on the clipboard |
| Default-profile `hermes chat` (no Workshop prompt) | "change Next jobs to 5 jobs + countdown" | Agent loaded the skill on its own and shipped v2. v2 had a countdown bug, so I rolled it back from the Workshop page; v1 was restored |
| Kanban card → builder-worker (what a Projects manager does) | "sidebar page of urgent / needs-reply digest items" | `email-todos` live in 79 s |
| hermes-cloud board → Build it | "Cloud jobs" page | Live on the server with the server's own schedule |

Also verified:
- Turning a feature off removes it from the open page in about 5 s; turning it back on restores it in about 5 s.
- Delete asks for confirmation, then removes the feature (it stays in git history).
- The "updated, reload" banner appears when a loaded feature changes.

## Suggested prompt line (for soul_block.md, owned by the hub agent)

> **Building into the Webapp:** when Haoming asks to add or change a button, page or panel in his
> Hermes Webapp, load the `webapp-feature-builder` skill and use the `workshop` CLI. The feature
> appears live and he can turn it off or roll it back on the Workshop page. Never edit core
> plugins for this.
