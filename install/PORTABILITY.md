# Portability findings

For the lead, not for users. Every place in the tracked plugin, router and script code that
assumes this owner or this machine, ordered by what it does to a fresh install on someone else's
Mac. Nothing here was edited: the plugins and `litellm/` were being changed by other agents while
this list was made (2026-12-18, ~17:00), so line numbers drift. Each entry quotes a snippet to
search for.

"Installer covers it" means `install/install.sh` works around the problem today; the code fix is
still worth making so the workaround can go.

Counts: **A 7 · B 15 · C about 22 · D about 25.**

## A. Breaks the install or a core page

| # | Where | Snippet | On a fresh Mac | Proposed fix | Installer covers it? |
|---|---|---|---|---|---|
| A1 | `litellm/io.github.haoming.hermes-litellm.plist:6-11` | `/Users/haoming/hermes-portal/litellm/run.sh` | launchd cannot exec; router never starts; every `custom:autoroute` profile fails | Delete the tracked plist; keep only `install/templates/launchd/hermes-litellm.plist.template` | Yes: renders the template with the installing user's paths |
| A2 | `litellm/channels.py:55` | `LAUNCHD_LABEL = "io.github.haoming.hermes-litellm"` | `channels.py mode/add/primary` write the config, then fail at `launchctl kickstart` unless the job has exactly this label | Read `HERMES_LITELLM_LABEL` from env/.env with this as default; share it with the installer | Yes: the installer keeps this label (so the friend's job is named after the owner) |
| A3 | `litellm/run.sh:10`, `:3` | `exec "$HOME/.local/bin/litellm"`, `source ./.env` | KeepAlive crash loop if litellm is elsewhere or `.env` is missing | `$(command -v litellm \|\| echo "$HOME/.local/bin/litellm")`; clear error when `.env` is absent | Yes: `uv tool install` puts litellm at that path; `.env` is created first |
| A4 | `plugins/chat/dashboard/plugin_api.py:44` (error text `:99`) | `ENV_PATH = Path.home() / "hermes-portal" / "litellm" / ".env"` | Repo anywhere but `~/hermes-portal`: `/models` returns 503, model picker empty | `Path(__file__).resolve().parents[3] / "litellm" / ".env"` (resolve follows the plugin symlink) or `HERMES_PORTAL_ROOT` | Yes: creates the `~/hermes-portal` symlink when the checkout is elsewhere; refuses if another repo is there |
| A5 | `plugins/chat/dashboard/plugin_api.py:53` | `AGENT_PROFILE = os.environ.get("HERMES_CHAT_PROFILE", "assistant")` | No `assistant` profile: every chat message ends in an error bubble | Fall back to `default` when the profile dir is absent | Yes: seeds `assistant` |
| A6 | `plugins/phone/dashboard/plugin_api.py:57` (chip in `app/index.html:28`) | `DEFAULT_PROFILE = "phone-manager"` | Every voice turn returns the hermes error text | Same fallback | Yes: seeds `phone-manager` |
| A7 | `plugins/mission-control/dashboard/plugin_api.py:~987`, `:1086` | `"No worker profile to clone the setup from."` | No `template-*` profile: `POST /workers` is 400, nobody can be onboarded, Projects stops at "Onboard a manager first" | Allow cloning from `default`; or ship the templates as a Hermes profile distribution (`hermes profile install`) | Yes: seeds `template-manager`, `template-worker`, `manager` |

## B. Leaks the owner's identity or contacts the owner's infrastructure

| # | Where | Snippet | Effect | Proposed fix |
|---|---|---|---|---|
| B1 | `plugins/hub/soul_block.md:3,16,17,20-27`; `plugins/hub/sync_soul.py:12` | `working for Haoming`, `hermes-cloud on DigitalOcean, reachable at go/cloud`, `Claude Max subscription`; `ROOT = Path.home() / ".hermes"` | Running `sync_soul.py` tells every agent it works for Haoming and has a cloud server, go-links, Google Workspace and Claude Max | Make `sync_soul.py` render `install/templates/hub-block.md` with the owner name from `~/.hermes/portal-install/owner-name`, and honor `HERMES_HOME`. **Until then the installer writes its own block and does not call `sync_soul.py`; running it by hand on the friend's Mac undoes that.** |
| B2 | `plugins/hub/__init__.py:16` | `"Haoming's global memory across all his Hermes agents (every profile, Mac + cloud)…"` | Tool description sent to every model on every turn | Owner name from one setting; drop "Mac + cloud" |
| B3 | `plugins/hub/hub_core.py:42`, `:416`, `:442`, `:584` | `PAPER_SITE = "https://haoming-chen2006.github.io/paper/"`, `"…confirm with Haoming first."`, `"what": "Haoming's Hermes hub…"` | Tool output names the owner and links to his site | Owner setting; `PAPER_SITE` from env, empty by default |
| B4 | `plugins/chat/dashboard/plugin_api.py:402,409` | `'Haoming' if m['role'] == 'user'`, `"Haoming's new message:\n"` | After edit/regenerate the agent is told the user is Haoming | `"User"` or the owner setting |
| B5 | `plugins/chat/webapp/plugin.js:192` (keys `:62-65`) | `tr('Good morning, Haoming')` ×4 | Greeting on the Chat home page | Name from a backend `/me`; no name when unset |
| B6 | `plugins/phone/dashboard/app/app.js:~1083` (keys `:72-75`); `app/index.html:42` | `'Morning, Haoming'`, `<h1 id="greeting">Hi Haoming</h1>` | Greeting on the phone page | Same |
| B7 | `plugins/phone/dashboard/plugin_api.py:426-428` | `STT_VOCAB = "Hermes, Haoming, Kanban, LING 100, Data C104, CS 161, … hermes-cloud …"` | Sent as the speech-recognition prompt (also in Chinese); `_echoes_vocab` can blank a real transcript that matches it | Vocabulary from `data/state.json`, neutral default (`Hermes, Kanban`) |
| B8 | `plugins/reminders/reminders_core.py:180,197,214,217,222,237,242` | `"also phone Haoming with the call-me skill"`, `"Follow Haoming's standing rules…"`, `'Watch reminder "{name}" for Haoming.'` | In every scheduled-job prompt | Owner setting; "your user" |
| B9 | `plugins/reminders/reminders_core.py:49`, `:649-662` | `CLAUDE_MEMORY_DIR = CLAUDE_DIR / "projects" / "-Users-haoming" / "memory"`, `"# Haoming's Claude Code rules and memory"` | Opening Reminders writes a `claude-code-rules` skill labelled as Haoming's into the friend's `~/.hermes/skills`; if the friend uses Claude Code, their own CLAUDE.md is ingested under his name; every reminder prompt points at it | Derive the dir from `Path.home()`; skip the skill and the prompt line when `~/.claude/CLAUDE.md` is absent |
| B10 | `plugins/inbox/dashboard/plugin_api.py:193,201-203` | `"You draft email replies for Haoming Chen (UC Berkeley student)…"` | System prompt for draft regeneration | Owner name + optional one-line bio from config |
| B11 | `plugins/workshop/dashboard/plugin_api.py:209,218,219,451`; `cli.py:49,52,132`; `workshop_core.py:198,504`; `validator/smoke.mjs:181`; `template/backend.py:6`; `template/plugin.backend.js:59` | `"Haoming asked for this in his Hermes Webapp:"`, `call('hello', { name: 'Haoming' })` | Build prompt of every Workshop request; the template line is copied into every generated feature | Owner setting or "the user" |
| B12 | `plugins/mission-control/dashboard/plugin_api.py:~2246` | `"(Haoming's notes, workers' replies)"` | The one hardcoded name left in the manager brief (the rest uses `$USER`) | `{HUMAN_AUTHOR.title()}` |
| B13 | `plugins/mission-control/dashboard/plugin_api.py:2015-2030`, `:2103`; UI `desktop/plugin.js:1156-1212` | `"board": "https://macbook-pro-2.tail9e1b2b.ts.net"`, `"ip": "100.79.225.119"`, `self_host = "hermes-cloud"` | The home page probes both owner hosts (6 s timeout each) and shows them as unreachable machines with "Open cloud board" buttons | Build the list from `data/machines.json`, default = this machine from `tailscale status` Self; hide the card with no peers |
| B14 | `plugins/mission-control/dashboard/plugin_api.py:2843-2867` | `"Sections: Course & staff · …"`, `"midterm", "final", "exam", "hw"`, `"Discord history at {history}"` | Every project brief is framed as a university course with a Discord export | Generic brief (Goal, People, Timeline, Open tasks); mention the history file only when it exists |
| B15 | `litellm/catalog.toml:49`; `litellm/server/hermes-litellm-tailnet.socket:4` | `[relay] api_base = "http://100.79.225.119:4820"` | In `relay` mode the router's master key is sent to whichever device holds that address on the friend's tailnet. Harmless in `china` mode | No default; require `RELAY_API_BASE` |

## C. Feature silently unavailable or degraded (representative; about 22)

- **Email page (whole plugin).** `plugins/inbox/inbox_core.py:41,104` uses the `google-workspace`
  skill and the owner's Google token. Fresh install: "No digest yet", Run returns 409. Google APIs
  are blocked in mainland China anyway. `inbox_core.py:43` `TZ = ZoneInfo("America/Los_Angeles")`
  stamps everything in Pacific time; use the local zone.
- **Reminders phone call.** `reminders_core.py:51` `CALL_CMD = "uv run --directory
  $HOME/hermes-portal/server python -m portal.channels"` and `dashboard/plugin_api.py:266` call the
  old portal server (Twilio). The UI hint `'Missing in ~/hermes-portal/.env: {0}'`
  (`webapp/plugin.js:236`) is wrong on another machine. Hide the Call toggle when the command is
  unavailable. The Discord toggle already disables itself without `DISCORD_*`.
- **Mission Control model choice.** `plugin_api.py:1167-1171` `PROVIDER_CHOICES` offers "OpenAI
  first", "Claude API first" and "Claude Max subscription"
  (`claude-subscription-directsdk-experimental`). The first two still resolve in china mode through
  aliases but are mislabelled; choosing Claude Max breaks that worker. Build the list from the
  router's `/v1/models`.
- **Chat model labels.** `chat/dashboard/plugin_api.py:47` `TITLE_MODELS = ("gpt-6-luna",
  "claude-haiku-5-5")` works only through china-mode aliases; `:63-70` `MODEL_LABELS` and the vendor
  guess at `:576` mislabel Chinese models.
- **Voice.** `phone/dashboard/plugin_api.py:424` `STT_MODEL = "whisper-1"` with default
  `stt: "openai"` tries OpenAI speech-to-text first on every utterance before falling back to
  Hermes `stt.*`. Default to the router's `stt` role. Chinese TTS forces an Edge voice only when
  the Hermes TTS provider is Edge; not tested from China.
- **Hub.** `hub_core.py:41` `~/paper-notes/content/notes` → "No paper notes"; the tool enum still
  advertises `paper` and `email`. If the memory server were ever run: `memory_llm.py:20`
  `EMBED_MODEL = "text-embedding-3-small"` has no china alias, and `memory_llm.py:31` repeats the
  `~/hermes-portal/litellm/.env` path.
- **Mission Control Drive titles.** `plugin_api.py:~3245`
  `Credentials.from_authorized_user_file(… "google_token.json")` is caught but logs an exception on
  every artifacts load with Drive links.
- **`~/.hermes` instead of `HERMES_HOME` (9 places).** `hub/cli.py:11`, `hub/memory_ship.py:31`,
  `hub/memory_server.py:32`, `hub/sync_soul.py:12`, `hub/bin/hub:6`, `workshop/bin/workshop:4`,
  `phone/dashboard/plugin_api.py:610`, `mission-control/dashboard/plugin_api.py:1934`,
  `scripts/allow-agent-commands.sh:7,11,14`. `studio_core.py:54` and `hub_core.py:31` read a
  non-standard `HERMES_ROOT`. Consequence met while testing: the installer can be exercised in a
  temp `HERMES_HOME`, the plugins cannot.
- **Tool paths.** `~/.local/bin/hermes` fallback and `/opt/homebrew/bin:/usr/local/bin` PATH
  padding (chat `:373,:382`; phone `:160,:175`; workshop `:179,:198`; mission-control
  `:1285,:1320,:2264`; `workshop_core.py:531,881`); `studio/bin/studio.py:29` ffprobe;
  mission-control `:2037-2038` tailscale. All are fallbacks and correct on a standard Apple Silicon
  install.
- **Ports.** `channels.py:48` `PORT = 4820` is a constant while `run.sh` honors
  `HERMES_LITELLM_PORT`; chat (`HERMES_CHAT_ROUTER_URL`) and hub (`HUB_LITELLM_URL`) default to 4820
  on their own.
- **Skills from the Grok app.** Mission Control lists `~/.grok/skills` (`:1935-1936`), inert when
  absent. The owner's profiles auto-load `execute-plan`, `pr-babysit` and `review` from
  `~/.grok/bundled/skills`; those are not redistributable and are left out of
  `install/templates/profiles/*/config.yaml`.
- **Language.** Chat `SYSTEM_PROMPT` (`:57`) and the agent-turn framing are English and
  `_reply_language_line` is applied only to titles; inbox regenerate (`:201`), the workshop build
  prompt and `hub/memory_llm.SEGMENT_PROMPT` have no language line;
  `reminders_core.schedule_label` embeds English ("Weekdays at …") in prompts and UI.

## D. Cosmetic, comments, tests (about 25)

- `plugins/*/plugin.yaml:4` `author: "Haoming (Hermes)"` ×7; shows in `hermes plugins list`.
- `plugins/hub/tests/memory_eval.py:2` `sys.path.insert(0, "/Users/haoming/.hermes/plugins/hub")`
  plus the owner's session ids and course queries: the test cannot run elsewhere.
- Placeholders: mission-control `desktop/plugin.js:2449` `'~/Documents/Academics/CS161'`, `:2434`
  `~/hermes-portal/var/coding-demo`; `phone/dashboard/app/index.html:132`
  `~/hermes-portal/specs/phone-voice.md`.
- Schema and prompt examples: `hub/__init__.py:39` `cs-161`, `:44` `manager, slides-worker`;
  `hub/bin/hub:3-4`; `memory_llm.py:78` `'CS 161 midterm moved to Nov 20'`.
- Comments naming Haoming or hermes-cloud: `hub_core.py:1`, `memory_store.py:3`,
  `memory_server.py:1,11` (`--host 100.79.225.119`), mission-control `:1164`,
  `chat/webapp/plugin.js:1308`, `workshop/webapp/plugin.js:5`, `workshop_core.py:65,630`,
  `phone/dashboard/plugin_api.py:425`, `scripts/allow-agent-commands.sh:2`,
  `chat/dashboard/plugin_api.py:8`.
- `scripts/deploy-web.sh:3,44` deploys to `haoming-chen2006.github.io/gateway`; an install never
  runs it.

## Checked and clean

No web UI loads a CDN or Google Fonts (system font variables only). No plugin calls
`api.openai.com` or `api.anthropic.com` directly; everything goes through the router. No Discord
ids or Twilio secrets in tracked files. The hub memory-server address is not hardcoded: it comes
from `~/.hermes/hub/memory.json`, and without it `recall` falls back to the local keyword index
(`hub_core.py:624-646`) and shipping is a no-op.

## The five worst

1. **Router service identity** (A1-A3): owner paths in the tracked plist, the label constant in
   `channels.py`, the fixed litellm path in `run.sh`.
2. **`Path.home() / "hermes-portal"`** (A4, C): one `PORTAL_ROOT` derived from
   `Path(__file__).resolve()` fixes chat, hub and reminders together.
3. **Profiles assumed to exist** (A5-A7): `assistant`, `phone-manager`, `template-*`, `manager`.
4. **`hub/soul_block.md` and the hub tool description** (B1, B2): injected into every profile and
   every model call.
5. **Owner name and machines in runtime prompts and pages** (B4-B14): one owner-name setting plus
   a machines config removes most of category B.

## Installer and research notes with sources

- **Hermes pin.** `2dbeda872f36798186bb13987329fe23135ce188` (v0.22.6 + 432 commits, the commit
  the owner's Mac runs). `install/doctor.sh` shows all seven plugin APIs mounted on it. The server
  runs v0.23.6; upstream stable is v1.0.7 (published 2026-12-18,
  https://api.github.com/repos/NousResearch/hermes-agent/releases/latest). Neither was tested
  against the current plugins. The installer uses private Hermes internals in one place:
  `hermes_cli.main_dashboard._maybe_setup_dashboard_auth_interactively`, the only code path that
  prompts for the Webapp password; re-check it when the pin moves.
- **Official Hermes install.** `curl -fsSL https://hermesagent.com/install.sh | bash`
  (https://hermesagent.com/docs/getting-started/installation). `--commit`, `--branch` and
  `HERMES_REPO_URL` exist in the script but not in the docs. The docs name no China mirror.
- **Hermes source in China.** No official mirror. Tested from the US on 2026-12-18 with
  `git ls-remote`: `https://gh-proxy.com/https://github.com/NousResearch/hermes-agent.git` answers
  with GitHub's SHAs; `https://gitcode.com/GitHub_Trending/he/hermes-agent.git` answers but its
  `main` differs from GitHub's; `ghproxy.net` hangs; `ghfast.top` and `hub.gitmirror.com` do not
  resolve; `kkgithub.com` 404; `gitclone.com` 502; `gitee.com/mirrors/hermes-agent` asks for
  credentials. All are third parties: the installer fetches the pinned commit by SHA and compares
  it, so a proxy can fail but cannot substitute code.
- **Homebrew.** https://mirrors.tuna.tsinghua.edu.cn/help/homebrew/ (`HOMEBREW_BREW_GIT_REMOTE`,
  `HOMEBREW_API_DOMAIN`, `HOMEBREW_BOTTLE_DOMAIN`; `HOMEBREW_INSTALL_FROM_API` and
  `HOMEBREW_CORE_GIT_REMOTE` are no longer needed). Casks are not mirrored: `tailscale-app`
  downloads from `pkgs.tailscale.com` (https://formulae.brew.sh/api/cask/tailscale-app.json).
- **uv / PyPI / Python.** `UV_DEFAULT_INDEX` (`UV_INDEX_URL` is deprecated) and
  `UV_PYTHON_INSTALL_MIRROR`: https://docs.astral.sh/uv/reference/environment/ . Mirror values:
  `https://pypi.tuna.tsinghua.edu.cn/simple`,
  `https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone`. Hermes's own `pm`
  forwards `UV_DEFAULT_INDEX` and the npm registry (`pm/index_config.py`) and has a sha256-pinned
  fallback host `hermes-assets.nousresearch.com` for uv and other artifacts.
- **npm.** https://npmmirror.com/ (`https://registry.npmmirror.com`). `PLAYWRIGHT_DOWNLOAD_HOST`
  and `ELECTRON_MIRROR` are set from prior knowledge; whether Hermes's Chromium download honors
  them was not verified, hence `--skip-browser`.
- **LiteLLM** fetches its price table from `raw.githubusercontent.com` at start; with
  `--mirror cn` the installer adds `LITELLM_LOCAL_MODEL_COST_MAP=True` to `litellm/.env`.
- Every mirror was checked for existence from a US network only. **Nothing was tested from inside
  mainland China.**

## Found while running the installer for real (2026-12-18, isolated HOME)

These came out of the real run in a temp HOME, after the audit above.

- **A fresh Hermes install has no `hermes-agent/venv`.** At the pinned commit the launcher runs
  `~/.hermes/tools/python-3.14.9+…/bin/python3 -I` and inserts the checkout on `sys.path`. The
  owner's Mac still has a venv from an older install, so anything written against
  `~/.hermes/hermes-agent/venv/bin/python` works there and fails on a friend's Mac.
  `plugins/hub/bin/hub` and `plugins/workshop/bin/workshop` already fall back correctly (verified:
  `hub search` answered on the fresh install). `scripts/allow-agent-commands.sh:7` does not: it
  fails with "no such file". Fix: resolve the interpreter the way `install/lib.sh hermes_python`
  does (venv if present, else the path on line 2 of `hermes-agent/.hermes/bin/hermes`), and use
  `$HERMES_HOME`. The README tells friends to read that script before using it.
- **The phone plugin hides Hermes's sign-in prompt.** `plugins/phone` registers a dashboard auth
  provider named `phone-siri`. Hermes's `_maybe_setup_dashboard_auth_interactively` returns
  silently when any provider is registered, so on a machine with the phone plugin enabled Hermes
  never offers to set a password (seen in the test: the prompt returned without asking until the
  provider list was emptied). The installer works around it in `stage_signin` by calling the same Hermes
  prompt with the provider list emptied for that one process (it runs only when no password hash
  exists). A cleaner fix belongs in the phone plugin: register `phone-siri` only when a
  `dashboard.basic_auth.password_hash` is already set.
- **`litellm/.env.example` is not needed by the installer.** When it is absent the installer
  writes `litellm/.env` itself with only `LITELLM_MASTER_KEY` (and `LITELLM_LOCAL_MODEL_COST_MAP`
  in `cn` mode); provider keys are added by `channels.py add`. If `channels.py sync` later
  generates an example file, the installer copies it and fills in the master key.
- **Both China sources passed the official installer's clone step.** `scripts/install.sh --stage
  repository --commit <pin>` with `HERMES_REPO_URL` set to the gh-proxy.com URL (29 s) and to the
  gitcode.com URL (70 s) each ended on the pinned commit. Run from a US network, so this proves
  the commit is served and accepted, not that either is fast from China.
