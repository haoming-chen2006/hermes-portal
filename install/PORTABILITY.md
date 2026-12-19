# Portability findings

For the lead, not for users. Every place in the tracked plugin, router and script code that
assumes this owner or this machine, ordered by what it does to a fresh install on someone else's
Mac. The list was made on 2026-12-18 (~17:00) without editing anything; line numbers are from that
state and have drifted. Each entry quotes a snippet to search for.

**Status after the fix pass (2026-12-18, evening): A 7 of 7 fixed · B 15 of 15 fixed · C 4 items
fixed, the rest left · D comments fixed, the rest left.** Each entry below says what was done.

## How it was fixed: `portal.yaml`

Everything that belongs to one owner now lives in one file outside git, `~/.hermes/portal.yaml`
(in `$HERMES_HOME` when set; a profile's `HERMES_HOME` resolves to the root). Every key is
optional, and without a key the code is neutral: "the user", only this machine, no speech
vocabulary. `install/templates/portal.yaml.example` documents the keys; `install/install.sh` writes
the file once with the name it asks for (stage `profiles`) and never overwrites it.

| Key | Read by |
|---|---|
| `owner_name` | chat (`_owner_name`: transcript framing, `/models` → greeting), phone (`/status` → greeting), hub (`hub_core.OWNER`: tool description, overview, schedule note), `hub/sync_soul.py`, inbox, reminders (`owner()`), workshop (`owner_name()`) |
| `owner_pronouns` | hub tool description, inbox, reminders, workshop |
| `owner_full_name`, `owner_bio` | inbox draft prompt |
| `voice_vocabulary` | phone (`STT_VOCAB`, `STT_PROMPT_ZH`) |
| `machines` | mission-control (`_configured_machines`, `/servers`) |
| `project_brief_prompt` | mission-control (`_brief_prompt`) |
| `hub_scope`, `paper_site` | hub |
| `relay_api_base` | `litellm/channels.py` (`relay_base`) |

Each plugin has its own few-line loader (`hermes_yaml`, falling back to PyYAML where the file can
run outside Hermes); there is no shared module. `sync_soul.py` and `channels.py` read their one key
as a plain line because they run on interpreters without a YAML library. The owner's own block for
SOUL.md is a second untracked file, `~/.hermes/hub/soul_block.md`.

The owner's Mac has both files with the values that used to be in the code, so its prompts, lists
and greetings are unchanged (compared value by value against the previous commit). The plugins read
`portal.yaml` when the gateway starts. **A machine that pulls this code without a `portal.yaml`
(the cloud server) gets the neutral wording until the file is copied there.**

"Installer covers it" in section A describes the workaround that existed before the fix.

## A. Breaks the install or a core page

| # | Where | Snippet | On a fresh Mac | Status |
|---|---|---|---|---|
| A1 | `litellm/io.github.haoming.hermes-litellm.plist:6-11` | `/Users/haoming/hermes-portal/litellm/run.sh` | launchd cannot exec; router never starts | **Fixed.** Tracked plist deleted. The only source is `install/templates/launchd/hermes-litellm.plist.template`; rendered for the owner it is byte-identical to the plist installed on his Mac, so the installer leaves that job alone |
| A2 | `litellm/channels.py:55` | `LAUNCHD_LABEL = "io.github.haoming.hermes-litellm"` | `channels.py mode/add/primary` fail at `launchctl kickstart` unless the job has this label | **Fixed.** `launchd_label()`: `HERMES_LITELLM_LABEL` (environment or `.env`), else the LaunchAgent whose program is this folder's `run.sh`, else `io.github.<user>.hermes-litellm`. `install/lib.sh` uses the same default, so a friend's job is named after the friend |
| A3 | `litellm/run.sh:10`, `:3` | `exec "$HOME/.local/bin/litellm"`, `source ./.env` | KeepAlive crash loop if litellm is elsewhere or `.env` is missing | **Fixed.** `~/.local/bin/litellm` first (launchd's PATH is bare), then `PATH`, or `HERMES_LITELLM_BIN`; a missing `.env` or binary prints what to do and waits 30 s before exiting |
| A4 | `plugins/chat/dashboard/plugin_api.py:44` | `ENV_PATH = Path.home() / "hermes-portal" / "litellm" / ".env"` | Repo anywhere else: `/models` returns 503 | **Fixed.** `PORTAL_ROOT` = `HERMES_PORTAL_ROOT` or the file's resolved location (falls back to `~/hermes-portal` for a copied plugin folder). Same for `hub/memory_llm.py` and the reminders call command. The installer no longer creates or requires `~/hermes-portal` |
| A5 | `plugins/chat/dashboard/plugin_api.py:53` | `AGENT_PROFILE = os.environ.get("HERMES_CHAT_PROFILE", "assistant")` | No `assistant` profile: every message ends in an error bubble | **Fixed.** `_agent_profile()` falls back to `default` when the profile is absent |
| A6 | `plugins/phone/dashboard/plugin_api.py:57` | `DEFAULT_PROFILE = "phone-manager"` | Every voice turn returns the hermes error text | **Fixed.** `_profile()` falls back to `default`. The chip in `app/index.html` still shows `phone-manager` for the moment before `/status` answers |
| A7 | `plugins/mission-control/dashboard/plugin_api.py` | `"No worker profile to clone the setup from."` | No `template-*` profile: nobody can be onboarded | **Fixed.** With no template or wired worker, `POST /workers` clones Hermes's built-in `default` profile. Not exercised end to end (it creates a profile); the installer still seeds the templates |

## B. Leaks the owner's identity or contacts the owner's infrastructure

| # | Where | Snippet | Status |
|---|---|---|---|
| B1 | `plugins/hub/soul_block.md`, `plugins/hub/sync_soul.py:12` | `working for Haoming`, `hermes-cloud on DigitalOcean…`; `ROOT = Path.home() / ".hermes"` | **Fixed.** `soul_block.md` is now the generic block (what `install/templates/hub-block.md` was) with `{{OWNER_NAME}}`; the owner's text moved unchanged to `~/.hermes/hub/soul_block.md`, which `sync_soul.py` prefers. `sync_soul.py` honors `HERMES_HOME`. The installer calls it (`sync_hub_blocks`) and `hub-block.md` is gone |
| B2 | `plugins/hub/__init__.py:16` | `"Haoming's global memory across all his Hermes agents (every profile, Mac + cloud)…"` | **Fixed.** Built from `owner_name`, `owner_pronouns`, `hub_scope` |
| B3 | `plugins/hub/hub_core.py:42`, `:416`, `:584` | `PAPER_SITE = "https://haoming-chen2006.github.io/paper/"`, `"…confirm with Haoming first."` | **Fixed.** `owner_name`; `PAPER_SITE` from the environment or `paper_site`, empty by default |
| B4 | `plugins/chat/dashboard/plugin_api.py:402,409` | `'Haoming' if m['role'] == 'user'`, `"Haoming's new message:\n"` | **Fixed.** `owner_name`, else `User` |
| B5 | `plugins/chat/webapp/plugin.js` | `tr('Good morning, Haoming')` ×4 | **Fixed.** `owner_name` comes with `/models`; greeting is "Good morning, {name}" or "Good morning" (and the same in `ZH`). The page keeps the last name in `localStorage` so the first paint is complete |
| B6 | `plugins/phone/dashboard/app/app.js`, `app/index.html:42` | `'Morning, Haoming'`, `<h1 id="greeting">Hi Haoming</h1>` | **Fixed.** `owner_name` comes with `/status`; same scheme |
| B7 | `plugins/phone/dashboard/plugin_api.py:426-428` | `STT_VOCAB = "Hermes, Haoming, Kanban, LING 100, …"` | **Fixed.** `voice_vocabulary`; with none, no vocabulary prompt is sent and the Chinese prompt is only the language sentence |
| B8 | `plugins/reminders/reminders_core.py` | `"also phone Haoming with the call-me skill"`, `'Watch reminder "{name}" for Haoming.'` | **Fixed.** `owner()`: name and pronouns, "the user" / they by default |
| B9 | `plugins/reminders/reminders_core.py:49`, `:649-662` | `"-Users-haoming"`, `"# Haoming's Claude Code rules and memory"` | **Fixed.** The memory folder is derived from the home path; with neither `~/.claude/CLAUDE.md` nor a memory index no skill is written, jobs do not load it and the prompt line is dropped |
| B10 | `plugins/inbox/dashboard/plugin_api.py:193,201-203` | `"You draft email replies for Haoming Chen (UC Berkeley student)…"` | **Fixed.** `owner_full_name`, `owner_bio`, `owner_name`, `owner_pronouns` |
| B11 | `plugins/workshop/…` (9 places) | `"Haoming asked for this in his Hermes Webapp:"`, `call('hello', { name: 'Haoming' })` | **Fixed.** `owner_name()` / `owner_their()`; the templates carry `__OWNER__`, filled in by `scaffold`; the validator takes `--owner` |
| B12 | `plugins/mission-control/dashboard/plugin_api.py` | `"(Haoming's notes, workers' replies)"` | **Fixed.** `{HUMAN_AUTHOR.title()}`, as the rest of that brief |
| B13 | `plugins/mission-control/dashboard/plugin_api.py`; UI `desktop/plugin.js:1156-1212` | `"board": "https://macbook-pro-2.tail9e1b2b.ts.net"`, `self_host = "hermes-cloud"` | **Fixed.** `machines` in `portal.yaml`; without it the card shows only the machine the page runs on and probes nothing. The UI needed no change (its `cloud` / `mac` checks are on ids the owner's list still uses) |
| B14 | `plugins/mission-control/dashboard/plugin_api.py` | `"Sections: Course & staff · …"`, `"Discord history at {history}"` | **Fixed.** Generic brief (Goal, People, Timeline, Done so far, Open tasks); the history export is mentioned only when the file exists. The owner's wording is `project_brief_prompt`. **Left:** the label "Course/project notes:" in `_project_context` (not identifying; changing it changes the owner's prompt) and the file name `discord-history.md` |
| B15 | `litellm/catalog.toml:49`; `litellm/server/hermes-litellm-tailnet.socket:4` | `[relay] api_base = "http://100.79.225.119:4820"` | **Fixed.** No default: relay mode needs `RELAY_API_BASE` in `.env` or `relay_api_base` in `portal.yaml`, and says so. The socket unit has a `TAILNET_IP` placeholder (the copy already installed on the server is unaffected) |

## C. Feature silently unavailable or degraded (representative; about 22)

Fixed in the pass: the `~/hermes-portal` path in `hub/memory_llm.py` and in the reminders call
command and status check (path only); `~/.hermes` → `HERMES_HOME` in `hub/sync_soul.py`,
`phone` (`_hub_bin`), `mission-control` (skill library label) and
`scripts/allow-agent-commands.sh`. Everything else here is left: each needs a design decision or
would change what the owner sees (time zone, model lists, STT default, the Call toggle).
The `bin/hub`, `bin/workshop`, `hub/cli.py`, `memory_ship.py` and `memory_server.py` uses of
`~/.hermes` are left on purpose: agents run them with `HERMES_HOME` set to a profile folder, where
`$HERMES_HOME/hermes-agent` does not exist.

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

Fixed in the pass: the comments in `hub_core.py:1`, mission-control `:1164`,
`chat/webapp/plugin.js:1308`, `workshop/webapp/plugin.js:5`, `workshop_core.py:65`,
`phone/dashboard/plugin_api.py:425`, `scripts/allow-agent-commands.sh:2`,
`chat/dashboard/plugin_api.py:8`. Left: `author:` in the seven `plugin.yaml` (the owner sees it in
`hermes plugins list`), the schema and prompt examples (they are part of the prompts the owner's
models get), the UI placeholders, the test file, `deploy-web.sh`, and the comments that describe
the owner's memory server.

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

All five are fixed (see the tables above).

1. **Router service identity** (A1-A3): owner paths in the tracked plist, the label constant in
   `channels.py`, the fixed litellm path in `run.sh`.
2. **`Path.home() / "hermes-portal"`** (A4, C): the repo root derived from
   `Path(__file__).resolve()` in chat, hub and reminders.
3. **Profiles assumed to exist** (A5-A7): `assistant`, `phone-manager`, `template-*`, `manager`.
4. **`hub/soul_block.md` and the hub tool description** (B1, B2): injected into every profile and
   every model call.
5. **Owner name and machines in runtime prompts and pages** (B4-B14): `portal.yaml`.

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
  `hub search` answered on the fresh install). `scripts/allow-agent-commands.sh:7` did not: it
  failed with "no such file". **Fixed:** it resolves the interpreter the way
  `install/lib.sh hermes_python` does (venv if present, else the path on line 2 of
  `hermes-agent/.hermes/bin/hermes`), loads `hermes_bootstrap` when there is no venv, and uses
  `$HERMES_HOME`. Run against a temporary home both ways (with the venv, and with it hidden).
- **The phone plugin hides Hermes's sign-in prompt.** `plugins/phone` registers a dashboard auth
  provider named `phone-siri`. Hermes's `_maybe_setup_dashboard_auth_interactively` returns
  silently when any provider is registered, so on a machine with the phone plugin enabled Hermes
  never offers to set a password (seen in the test: the prompt returned without asking until the
  provider list was emptied). The installer works around it in `stage_signin` by calling the same Hermes
  prompt with the provider list emptied for that one process (it runs only when no password hash
  exists). **Fixed in the plugin:** `phone-siri` is registered only when
  `dashboard.basic_auth` has a username and a password (hash), at start and again when the Siri
  setup page is opened, so no restart is needed after the password is set. The installer's
  workaround is still there and is now redundant; it can go once this has run on a real fresh
  install.
- **`litellm/.env.example` is not needed by the installer.** When it is absent the installer
  writes `litellm/.env` itself with only `LITELLM_MASTER_KEY` (and `LITELLM_LOCAL_MODEL_COST_MAP`
  in `cn` mode); provider keys are added by `channels.py add`. If `channels.py sync` later
  generates an example file, the installer copies it and fills in the master key.
- **Both China sources passed the official installer's clone step.** `scripts/install.sh --stage
  repository --commit <pin>` with `HERMES_REPO_URL` set to the gh-proxy.com URL (29 s) and to the
  gitcode.com URL (70 s) each ended on the pinned commit. Run from a US network, so this proves
  the commit is served and accepted, not that either is fast from China.
