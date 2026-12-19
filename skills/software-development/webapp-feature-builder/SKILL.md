---
name: webapp-feature-builder
description: Build a small feature into the owner's live Hermes Webapp when they ask for one — "add a button that…", "make a page/panel that shows…", "put X in my sidebar/status bar". Scaffold it with the `workshop` CLI, write a plain-ESM plugin (plus an optional Python backend), pass the validation gate, switch it on, and tell them where it is. Use for any request to change or extend the Webapp's UI.
---

# Webapp feature builder

The owner's Hermes Webapp (the address in `webapp.public_url`) loads
agent-built features from the **Workshop**: `~/.hermes/workshop/features/<slug>/`, a private local
git repo. Each feature is a Hermes disk plugin with id `ws-<slug>`. `workshop enable` checks it,
commits it, and publishes a copy the Webapp loads within about 5 seconds, with no restart. The owner
manages everything on the **Workshop** page (sidebar), where they can turn features off, roll them
back, or delete them.

You never touch core plugins (`~/.hermes/plugins/*`, `~/.hermes/desktop-plugins/*`), the Hermes
source, or config. If a request needs that (for example "change how Projects works"), say so and
stop.

## Steps

1. **Look first.** Run `workshop list`. If a feature already does most of this, edit that one;
   don't add a near-duplicate.
2. **Pick the placement** that matches the request:
   - A page plus a sidebar row (`ROUTES_AREA` + `SIDEBAR_NAV_AREA`, path `/ws-<slug>`). This is the
     default for anything that shows data or has several controls.
   - A status-bar button (`STATUSBAR_AREAS.right`) for one-click actions or a tiny readout,
     e.g. "copy X".
   - A ⌘K command (`PALETTE_AREA`, `data: { id, label, run }`) for actions with no UI of their own.
3. **Scaffold.**
   `workshop new <slug> --title "<label>" --where "<where they click, e.g. Sidebar → Next jobs>" --description "<one line>" --request "<their words, verbatim>" [--backend] [--job <id>]`
   Use `--backend` only when it needs data from the Hermes host (schedule, email digest, files,
   `hub` queries). It prints the folder. Edit `plugin.js` (and `backend.py`) there; the template
   already shows the whole pattern.
4. **Write `plugin.js`.** It is plain ESM loaded uncompiled:
   - Use only these imports: `@hermes/plugin-sdk`, `react`, `react/jsx-runtime`. **No JSX.** Build
     elements with `import { createElement as h } from 'react'` and write `h('div', props, ...children)`.
   - `export default { id: 'ws-<slug>', name, register(ctx) { ctx.registerMany([...]) } }`. The id
     must be exactly `ws-<slug>`.
   - Import every identifier you use (`Codicon`, `host`, area constants...). A missing import is a
     ReferenceError at render.
   - Get data only through the backend: `const call = (action, args) => window.hermesWorkshop.call('<slug>', action, args)`
     (the template defines it with a fallback). It returns `ACTIONS[action](args)` from your
     backend.py. **Never** use `fetch`, `XMLHttpRequest`, `WebSocket`, `window.hermesDesktop`,
     `eval`, or `ctx.rest`. A workshop feature has no ctx.rest namespace.
   - Clipboard: `ctx.os.writeClipboard(text)` (keep `ctx` from `register`), falling back to
     `navigator.clipboard.writeText`. Toasts: `host.notify({ kind: 'success'|'info'|'error', message })`.
     Navigation: `host.navigate('/ws-<slug>')`.
   - Style with theme variables (`var(--ui-text-primary)`, `--ui-text-secondary`,
     `--ui-text-tertiary`, `--ui-stroke-secondary`, `--ui-accent`, `--ui-red`,
     `--ui-widget-surface-background`, `--ui-bg-quaternary`). Never use raw colors. Inline `style`
     objects are fine.
   - Handle loading, empty, and error states visibly. Catch every promise. An unhandled rejection
     fails the check.
   - Timers and listeners go through `ctx.setInterval` / `ctx.addEventListener`. Poll no faster
     than every 30 s.
5. **Write `backend.py`** (only with `--backend`). Define plain functions that take `args: dict`
   and return JSON, then `ACTIONS = {"name": fn}`. Each call runs in a fresh process started in the
   feature folder, with a 30 s cap and **no environment secrets**. Use read-only data sources:
   - `hub schedule` returns JSON `{"jobs": ["id | name | state | schedule | next YYYY-MM-DD HH:MM", ...]}`.
   - `hub email`, `hub search <words>`, `hub recent`, `hub projects`, `hub artifacts`, `hub read <source> <id>`.
     Run `hub --help` for the rest.
   - `hub schedule`, `hub projects` and `hub artifacts` are the stores present on every install; the email digest exists only where the Email plugin has a Google sign-in.

   The template's `_hub()` helper runs `hub` and parses its JSON. Parse defensively: fields can be
   missing. Test each action with `workshop call <slug> <action> '{"k":"v"}'` before checking.
6. **Check.** Run `workshop check <slug>`. It does static checks, then a headless browser imports
   the plugin against a stub SDK, renders every contribution, clicks up to 6 buttons, runs palette
   commands, and calls your **real** backend actions. It prints `errors`, `warnings`, and
   `smoke.rendered` (the text that rendered). Fix every error and re-run until `"ok": true`. Read
   `smoke.rendered` to confirm it shows real data, not just "no errors". The screenshot is at
   `report.screenshot`; look at it if you can view images.
7. **Enable.** Run `workshop enable <slug> -m "<what changed>"`. It re-checks, commits, and
   publishes. Only report success if it returned `"ok": true`.
   - A **new** feature shows up in the open Webapp by itself within about 5 s.
   - An **update** to a feature that was already loaded shows after a page reload. The Workshop
     page shows a "Reload to apply" banner.
8. **Tell the owner** in 2-4 sentences: what it does, **exactly where to click** (e.g. "Sidebar →
   **Next jobs**", or "the **Copy digest** button at the bottom-right of the status bar"), and
   anything they should know. Also mention they can turn it off or roll it back on the Workshop page.

## Changing or undoing

- Edit the files in `features/<slug>/`, then run `workshop enable <slug> -m "..."` again. Each
  enable is a new version.
- `workshop revert <slug>` goes back one version (`--to <sha>` picks one). `workshop history <slug>`
  lists versions. `workshop disable <slug>` / `workshop reenable <slug>` turn a feature off and on.
- `workshop delete <slug> --yes` removes a feature. **Only with the owner's explicit OK.** Git
  history keeps it either way.

## Guardrails (hard)

- **No secrets.** Never read `.env`, `auth.json`, tokens, or password files, and never embed keys.
  The check rejects these.
- **No outward-facing actions** without asking the owner first. That means no sending email or
  messages, posting, purchases, calendar invites, or anything other people see. Drafts are fine
  only if they asked.
- **No deleting or overwriting data**, and no changes to cron jobs, profiles, or config from a
  feature.
- **No network calls to hosts the owner hasn't approved.** If one is truly needed, ask them. Once they
  approves, list the exact hosts in `feature.json` `"network": ["api.example.com"]`. The check
  enforces this.
- Keep features small and single-purpose: one file of UI, a few backend actions. If the request is
  big or vague, propose a smaller first version and build that.
- If the check keeps failing after 3 honest fix attempts, stop. Report the exact error and leave
  the feature disabled.

## Paths and help

- CLI: `workshop` (on PATH; absolute path `~/.hermes/plugins/workshop/bin/workshop`). Run
  `workshop --help` and `workshop path`.
- Templates: `~/.hermes/plugins/workshop/template/` (`plugin.js`, `plugin.backend.js`, `backend.py`).
- Full SDK reference, if you need another surface: `~/.hermes/hermes-agent/website/docs/developer-guide/desktop-plugin-sdk.md`.
  The skill `hermes-agent` has `references/desktop-plugins.md`. Workshop features follow the same
  contract, except they use `window.hermesWorkshop.call` instead of `ctx.rest`.
