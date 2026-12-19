# StudyHelper — design

A preload agent type that turns a course concept into (1) a narrated Manim video or (2) a
Claude-style interactive page, and hands back one link that opens on the spot inside the Hermes
Webapp. Built 2026-12-03 (overnight, unattended). Log: `overnight-studyhelper-log.md`.

## How Haoming uses it

- **In a project** (Study, or any class project created from now on with studyhelper-1 in the crew):
  type to the manager, e.g. *"Have studyhelper-1 make an interactive Diffie–Hellman playground and a
  30-second video on why both keys match."* The manager files a Kanban card, studyhelper-1 builds,
  verifies and publishes, and the manager posts the links. Click a link → it opens in a large
  overlay over the chat (page = live and interactive; video = plays). **Esc**, the **X**, or a click
  outside closes it; **New tab** pops it out. Cmd-click opens a normal tab.
- **Directly**: `hermes -p studyhelper-1` (CLI/TUI) from a class folder, or
  `echo "…" | hermes -p studyhelper-1 chat --query-file -`.
- **Files**: everything is also saved in the class folder (`<class>/studyhelper/…`, or
  `~/Documents/StudyHelper/`), and shows up on the **Artifacts** page under the project.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Preload type | `~/.hermes/profiles/template-studyhelper` | Blueprint for the Projects → Onboard dialog: auto_load = `studyhelper-manim-voiceover`, `studyhelper-interactive-artifact`, `manim-video`; SOUL "StudyHelper type" section (format choice, class folders, output rules). Hidden from crews (template- prefix). |
| Bot | `~/.hermes/profiles/studyhelper-1` | Onboarded from the template with `onboard_worker`; shared memory symlink, Google token hard links, hub plugin; model = LiteLLM `auto`. On Mac and hermes-cloud. |
| Video skill | `~/.hermes/skills/creative/studyhelper-manim-voiceover` | Pipeline (plan → scene → still check → render → verify → publish → reply). `scripts/studyhelper_kit.py` (`StudyScene`, voice service, `Formula`, palette), `scripts/render.py` (isolated env, no prompts, ffprobe check, copies mp4 + srt, publishes), `templates/example_scene.py`. Craft from the bundled `manim-video`. |
| Artifact skill | `~/.hermes/skills/creative/studyhelper-interactive-artifact` | One self-contained HTML file; rules the sandbox enforces; `scripts/check_page.py` (headless Chromium via Playwright: uncaught errors, console errors, failed requests, lint, phone width, screenshot); `templates/starter.html`. Design from bundled `claude-design` / `p5js` on demand. |
| Studio plugin | `~/.hermes/plugins/studio` (UI symlinked to `~/.hermes/desktop-plugins/studio`) | Store + server + overlay, below. |
| Manim env | `~/.hermes/envs/manim` | uv venv, Python 3.12: manim 0.22.1, manim-voiceover 0.4.0, openai, gtts, matplotlib, playwright. Mac only. |
| TTS route | `~/hermes-portal/litellm/config.yaml` | Model entries `gpt-4o-mini-tts`, `tts-1` (mode audio_speech). |

## Studio plugin

- **Store** (`studio_core.py`): `data/artifacts/<id>/meta.json` + `v1.html`/`v1.mp4`, `v2…`.
  Re-publishing the same source file adds a version (one stable link per thing, like Claude's
  artifact versions); `--new` forces a separate artifact. Links are absolute
  (`webapp.public_url` + `/api/plugins/studio/a/<id>`) because the core markdown renderer turns
  relative `/…` hrefs into file-preview cards.
- **Backend** (`dashboard/plugin_api.py`, mounted at `/api/plugins/studio/`, hot-mounted by the
  gateway on first request): `GET /a/{id}[?v=N]` (page under `CSP: sandbox allow-scripts …` so it is
  opaque-origin even in its own tab; videos get a script-free player page), `GET /raw/{id}` (video,
  range requests), `GET /meta/{id}`, `GET /list`.
- **Overlay** (`webapp/plugin.js`, plain ESM): one capture-phase `document` click listener catches
  any same-origin link to `/api/plugins/studio/a/<id>` anywhere in the Webapp — Projects chats,
  core sessions, Chat — and opens the SDK `Dialog` with the SDK `SandboxedFrame` (allow-scripts,
  forms, downloads, pointer-lock; never same-origin) or a native `<video>`. Esc inside the frame is
  bridged by a tiny postMessage script the server appends. The host component lives in the status
  bar area; if it is not mounted yet (first seconds after load) or the link points at another
  Hermes host, the browser default (new tab) applies. Injected CSS gives Studio links a card look.
- **CLI** (`bin/studio.py publish|list|link`): stdlib only; used by agents and render.py.

## Security posture

Artifact HTML is model-written code. It never runs with the Webapp's origin: overlay = opaque
sandboxed iframe; direct URL = CSP `sandbox` header (no allow-same-origin), so it cannot read the
session cookie, call `/api/*` as Haoming, or touch storage. Popups/modals only in the standalone
tab. Videos are served as files only. The store is read-only over HTTP (publishing is local CLI).

## Known gaps / follow-ups

- **Existing class-project chats don't list studyhelper-1 yet.** I added it to the five class
  workspaces' crews (via `update_workspace`), but each project chat keeps the crew it was created
  with (`chats.json`), and mission-control has no API to update a chat's crew. Needs a one-line
  change in mission-control (`_project_chat`: refresh `existing["crew"]` from the workspace) — that
  plugin belonged to another agent tonight, so not done. Meanwhile use the **Study** project, or
  tell the class manager "assign it to studyhelper-1" (Kanban accepts any assignee).
- **Artifacts page**: shows the saved .html/.mp4 files (from card artifacts/paths); its "Open"
  uses mission-control's own file opener, not the Studio overlay, and `.ts.net` links are skipped
  by its indexer. Making "Open" use Studio would be a small mission-control change.
- **Real LaTeX**: no `dvisvgm`, so `Formula()` uses matplotlib mathtext (TeX subset). Full MathTex:
  `sudo tlmgr --repository https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final install dvisvgm` (then nothing else to change).
- **hermes-cloud**: plugin, skills and both profiles are there and the overlay works on
  go/cloud; no Manim env (videos are Mac-only; the cloud SOUL says so). check_page.py falls back to
  static lint there.
