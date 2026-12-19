---
name: this-computer
description: "Use the owner's actual computer: their real files (Downloads, Documents, Desktop), any terminal command, desktop control (screenshots, clicks, typing in any app) and a real browser. Read when a task mentions local files, 'my computer', an app, or a website to operate."
version: 1.1.0
author: hermes-portal
metadata:
  hermes:
    tags: [Computer, Files, Terminal, Desktop, Browser, Automation]
    related_skills: [hermes-hub, computer-use, cua-driver]
---

# this-computer — you are running on the owner's machine

On the owner's Mac every agent runs as the owner with their real HOME (`$HOME`). Nothing is
sandboxed by default. If Hermes also runs on a second machine (a server), you are NOT on their Mac there:
their files and apps are not on it — say so and suggest running the task from the Mac board.

## Pick the cheapest tool that can do the job

| Need | Tool | Why |
|---|---|---|
| Find / read files | `search_files`, `read_file`; PDFs/images: `vision_analyze` | No screen needed |
| Run anything | `terminal` (zsh, Homebrew, `uv`, node, gh, git) | Fastest, exact |
| Open something for the owner | `open <file|url|-a App>` in terminal | One call |
| Operate a website | `browser` toolset (real Chromium; logins stay in its profile) | Works without a screen |
| Drive a native app | `computer_use` | Only when the three above can't do it |

A script or a URL beats clicking. Reach for `computer_use` for apps with no CLI or API (WeChat,
Preview, System Settings panes, Finder dialogs, Office apps) and to *look* at the screen.

## computer_use, in the order that works

1. `capture` first, always with `app=` set to the app you are driving. `mode="som"` gives a
   screenshot with numbered elements; act on `element=N`, never on guessed pixels.
2. Act, then read the result's `effect`: `confirmed` → continue; `unverifiable` /
   `suspected_noop` → re-capture and check before repeating. If the result carries an
   `escalation` hint (`px`, `foreground`, `page`), take exactly that next rung — do not retry the
   same call.
3. Re-capture after anything that changes the window; old element numbers are refused as stale.
4. Menus: use the app's menu bar path rather than hunting toolbar icons. Text entry: click the
   field, `type`, then verify by reading the field back.
5. Web pages inside a browser window: switch to the `browser` toolset instead.

If the current model cannot read images (many open-weight and some Chinese text models), use
`capture` with `mode="ax"`: you get the accessibility tree as text and can still click by
element number. Say so if an app exposes no tree (games, some custom-drawn apps) instead of
clicking blind.

Deeper reference when something behaves oddly: skill `computer-use` (action vocabulary) and
skill `cua-driver` (`MACOS.md` for menus and dialogs, `BROWSER.md` for pages).

## When an action is refused

- `BLOCKED: computer_use … requires approval but no interactive user` — this run is unattended
  (Chat tab, a project worker, Voice, cron) and the owner has not allowed unattended desktop
  actions. Screenshots still work. Do not look for a way around it: finish what you can with
  files / terminal / browser, then tell the owner the exact step that needs the desktop and that
  they can allow it with `~/hermes-portal/scripts/allow-agent-commands.sh`.
- No screen (a Mac with no display attached and no virtual display, or a locked screen):
  captures come back black or empty. Report it; do not guess.

## Rules

Never send email or messages, post, or buy anything without the owner's explicit OK. Never delete
or overwrite their files without saying exactly what first (move to `~/.Trash` instead of `rm`).
Never type passwords or codes — ask the owner to do that step. Read-only exploration is always fine.

Useful places: `~/Downloads`, `~/Documents`, `~/Desktop`, project folders listed by
`hub action=projects`.
