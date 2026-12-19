# Hermes portal — context for an agent picking this up

Installing on a new Mac? Follow [docs/INSTALL-RUNBOOK.md](docs/INSTALL-RUNBOOK.md) step by step.

Read this first. It is the state of the build as of 2026-12-18 and the rules that were learned
the hard way. User docs are `README.md` / `README.zh-CN.md` / `docs/friends-guide.zh-CN.md`;
the router has its own `litellm/README.md` (+ `.zh-CN`).

## What this is

A personal home page for the Hermes Agent Webapp, built from Hermes's own features (profiles,
Kanban, cron, skills, plugins) plus a LiteLLM proxy as the model router, reached over Tailscale.
It runs on the owner's MacBook and on an always-on Linux server, and is being reproduced on a
friend's Mac mini in mainland China.

| Path | What |
|---|---|
| `plugins/chat` | Chat tab: each reply is a turn of the `assistant` profile (`hermes -p assistant chat --resume`) |
| `plugins/mission-control` | Projects (project = board + crew + folder, manager chat), Artifacts page, Teams, Skills, Workers, Code |
| `plugins/inbox` | Email page: digest + drafts (needs the owner's own Google sign-in) |
| `plugins/reminders` | Scheduled + Watch reminders on Hermes cron |
| `plugins/phone` | Voice: sidebar page + standalone phone web app (`dashboard/app/`), STT whisper-1, TTS Edge |
| `plugins/studio` | Interactive artifacts overlay |
| `plugins/workshop` | Self-building UI: features generated from `template/`, checked by `validator/` |
| `plugins/hub` | `hub` tool/CLI: read-only search across sessions, projects, email digest, cron, memory |
| `litellm/` | Router: `catalog.toml` (single data file) → `channels.py` generates the config |
| `install/` | `install.sh`, `doctor.sh`, `update.sh`, profile and launchd templates, `PORTABILITY.md` |
| `golink/` | Ignored. Data of the go-links service (link database, the `go` node's private key). Never read, copy or commit it |
| `skills/` | Owner-authored skills the installer copies into `~/.hermes/skills` |
| `specs/` | Build logs and specs from the original build (history, not current truth) |
| `server/`, `web/`, `extension/` | An older portal, superseded. Leave alone. |

## How it is wired on a machine

- `~/.hermes/plugins/<name>` → symlink to `plugins/<name>` in this repo. The repo is the only
  source; edit here, never make `.bak` copies. Plugin data lives in `plugins/<name>/data/` (ignored).
- Each plugin's UI is symlinked into `~/.hermes/desktop-plugins/<name>` (targets: `webapp/`, except
  mission-control → `desktop/`). A real directory there is a stale copy and breaks updates.
- Hermes config points every profile at the router: provider `custom:autoroute`,
  `http://127.0.0.1:4820/v1`, model `auto`.
- Owner-specific values (name, pronouns, machines the server card probes, voice vocabulary, relay
  address) live OUTSIDE git in `~/.hermes/portal.yaml`; see `install/templates/portal.yaml.example`.
  Without it the code is generic. The owner's SOUL block override is `~/.hermes/hub/soul_block.md`.
- Hermes is pinned to commit `2dbeda872f36` (v0.22.6+432). The server runs v0.23.6. Upstream v1.x
  is untested with these plugins — do not upgrade casually.
- Go-links: Tailscale's golink v1.0.0 (`~/.local/bin/golink`, built by the `golinks` installer stage) runs as
  launchd job `io.github.<user>.golink` and is a tailnet node named `go`. `install/lib.sh` holds the pin and
  the default link table (`GOLINK_LINKS`); a new Webapp page that deserves a link is added there.
  `update.sh` never touches it.
- Health: `./install/doctor.sh` (exit non-zero on failure). Update: `./install/update.sh`.
- Restart the gateway (needed for any `dashboard/plugin_api.py` or `*_core.py` change; `plugin.js`
  changes only need a page reload): on macOS `launchctl kickstart -k gui/$(id -u)/ai.hermes.gateway`;
  if it exits because the old PID was still alive, run `kickstart` again without `-k`.

## Plugin UI rules

- A plugin UI is one runtime ESM file loaded as a **blob**: no relative imports, no build step.
  Imports come from `@hermes/plugin-sdk` and `react` only.
- Chinese: every user-visible string goes through `tr('English text', ...args)` and has an entry in
  the flat `ZH` dictionary at the top of the same file. Language follows Hermes
  `display.language` (`zh`, `zh-hant` → Chinese). Root components are wrapped with `localized(...)`;
  sidebar/palette labels are re-registered from `ctx.i18n.onLocaleChange`. `ctx.i18n.t` uses
  dot-path keys, which is why English sentences are not used as keys there.
- Backends that make an agent write user-facing text append `_reply_language_line()`.
- The phone app is standalone (no SDK): same `ZH` + `tr()` in `app.js`, language from the saved
  choice, then `?lang=`, then the server's language, then the browser.
- Never hardcode the owner, a hostname, a tailnet or `/Users/<name>`; read `portal.yaml` or derive
  the repo root from `Path(__file__).resolve()`.

## Router

```
cd litellm
uv run channels.py list                  # providers, keys set, mode, what auto maps to
uv run channels.py add <provider>        # hidden prompt, or pipe the key on stdin; writes .env (0600)
uv run channels.py test [provider]
uv run channels.py mode home|china|relay
uv run channels.py primary <provider>    # which Chinese provider backs the tiers in china mode
```

- Stable names callers use: `auto` (complexity router), `auto-claude`, `auto-cn`, and roles `fast`,
  `vision`, `stt`, `tts`. The live config is generated into `litellm/var/config.yaml` (ignored);
  the tracked `config.yaml` is the `home` reference. After editing `catalog.toml` run
  `uv run channels.py sync` (CI-style check: `sync --check`).
- `home`: OpenAI first, Anthropic fallback. `china`: `auto` and the legacy model ids resolve to
  the primary Chinese provider. `relay`: OpenAI/Anthropic names are forwarded to the owner's
  server over the tailnet (for the owner's own laptop while in China).
- Without real keys the Chinese routes were only verified up to "auth error from the right host".
  Model ids in `catalog.toml` were taken from provider docs on 2026-12-18; re-check before trusting.
- Subscription "coding plans" have terms restricting use to named tools; see `litellm/README.md`.

## Known open items

- Computer use: the desktop driver works, but desktop *actions* are refused in non-interactive
  runs (Chat tab, Projects, Voice, cron) unless the machine's owner has run
  `scripts/allow-agent-commands.sh` themselves. That is the owner's decision; do not work around it.
- Always-on server: has not pulled the latest code; needs its own `portal.yaml`; a headless screen
  for computer use needs system packages installed with sudo.
- Installer stages never run for real: Homebrew bootstrap, the `cn` mirrors as a whole install,
  launchd bootstrap of the router, Tailscale, keep-awake, `update.sh`, and in `golinks` everything
  after the build (launchd load, the node's sign-in, MagicDNS resolution of `go`, key-expiry check ran
  only against stand-ins for `launchctl` and `tailscale`). Expect to debug these on the first Mac mini
  and fix them in `install/`. The full list is the last section of `docs/INSTALL-RUNBOOK.md`.
- In China without extra setup: speech needs a `siliconflow` or `zhipu` key (STT + TTS) — the phone
  plugin's STT still calls Hermes's OpenAI backend directly (`plugins/phone/dashboard/plugin_api.py`,
  `STT_MODEL`), so moving it to the router's `stt` role is the next piece of work; embeddings for hub
  memory have no Chinese backing; anything tied to the original owner's Google account and Discord does not
  transfer (go-links do: each install gets its own, on its own tailnet).
- `install/PORTABILITY.md` lists remaining machine-specific assumptions (sections C and D).

## Working rules

- Never print, copy or commit secrets: `litellm/.env`, `.secrets/`, `~/.hermes/config.yaml`
  (keys, password hash), Google tokens, `plugins/*/data/`. Keys are typed by a human at the
  `channels.py add` prompt, never passed on a command line.
- Python: `uv`, type hints, `ruff`. Prefer the standard library and each platform's own commands
  (Hermes CLI, Tailscale CLI, LiteLLM features) over hand-built equivalents.
- This is a live system wherever it is installed: verify with `doctor.sh` and in a browser before
  calling something done, and say what was not verified.
- Commit and push only when the owner asks. No AI-attribution lines in commits or files.
