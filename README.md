# Hermes portal

Installing on a new Mac? Follow [docs/INSTALL-RUNBOOK.md](docs/INSTALL-RUNBOOK.md) step by step.

中文说明见 [README.zh-CN.md](README.zh-CN.md)；给朋友的一步步安装指南见 [docs/friends-guide.zh-CN.md](docs/friends-guide.zh-CN.md)。

A personal agent workspace built on [Hermes Agent](https://github.com/NousResearch/hermes-agent). One always-on Mac runs the agents; you reach it from your phone and laptop in a browser, over your own private Tailscale network. Nothing is exposed to the public internet.

What you get in the browser:

| Page | What it does |
|---|---|
| Chat | One assistant with tools (web, files, terminal, scheduled jobs, shared memory) |
| Projects (Mission Control) | A manager agent plus a team of workers on a Kanban board; you talk to the manager |
| Voice | Talk to an agent from your phone |
| Reminders | Scheduled jobs and their reports |
| Studio, Workshop | Make pages, small apps and study material; build new features for the portal itself |
| Email | Gmail triage. Needs a Google account wired into Hermes, see "What will not work" |

Underneath: Hermes Agent pinned at one commit, eight plugins from this repo linked into it, and a local [LiteLLM](https://github.com/BerriAI/litellm) router on `127.0.0.1:4820` that every agent calls as the model `auto`. The router decides which real model answers, so you change providers in one place (`litellm/`), not in every agent.

## What you need

- An Apple-Silicon Mac that stays on (a Mac mini is ideal), macOS 14 or newer, about 6 GB of free disk.
- An administrator account on it. The installer asks for the Mac's login password twice at most: once if Homebrew is missing, once for the keep-awake settings.
- A model API key. In mainland China buy one from a domestic provider; which one, and what it costs, is in [litellm/README.zh-CN.md](litellm/README.zh-CN.md) (English: [litellm/README.md](litellm/README.md)).
- A Tailscale account of your own (free plan is enough). From mainland China sign in with a Microsoft or Apple account: Tailscale only supports third-party sign-in, and the other choices are Google and GitHub ([Tailscale: supported SSO providers](https://tailscale.com/kb/1013/sso-providers)).
- Read access to this repository (it is private: the owner adds you as a collaborator).

## Install

1. Install Apple's command line tools (gives you `git`). A dialog opens; click Install and wait.

   ```sh
   xcode-select --install
   ```

2. Get the code. This guide uses `~/hermes-portal`; the plugins find the repo from their own location, so another folder works too (use that path in the commands below).

   ```sh
   git clone https://github.com/haoming-chen2006/hermes-portal.git ~/hermes-portal
   ```

3. See what the installer would do, without changing anything.

   ```sh
   cd ~/hermes-portal && ./install/install.sh --dry-run
   ```

4. Run it.

   ```sh
   cd ~/hermes-portal && ./install/install.sh
   ```

   It asks, in this order: which model provider you have a key for (the key is typed at the router's own hidden prompt); the name your agents should call you; a username and password for the web sign-in (typed at Hermes's own prompt, never seen or stored by the script); a Tailscale sign-in in the browser; one more link to open, which adds the `go` short-link node to your Tailscale; the Mac's password for the keep-awake settings.

5. Read the last lines. The installer ends with a health check and a list titled "Still needs you". Do each item, then run the check again:

   ```sh
   ~/hermes-portal/install/doctor.sh
   ```

   When every line says PASS it prints the address to open, of the form `https://<this-mac>.<your-tailnet>.ts.net`.

The installer is safe to run again at any time. Every stage checks the current state first and changes only what differs; anything it would replace is moved to `~/.hermes/backups/portal-install-<date>/`, never deleted.

### Options

```
--mirror cn|none|auto   package sources; auto (default) tests whether GitHub answers
--lang zh|en            interface language (default zh)
--region china|home|relay   router mode (default china)
--owner-name NAME       what the agents call you (asked once otherwise)
--workers N             number of team-worker profiles (default 3)
--only a,b / --skip a,b / --from STAGE   choose stages
--dry-run               print every action, change nothing
--yes                   never ask; interactive steps are skipped and listed at the end
--skip-browser          do not download Hermes's Chromium (large and slow from China)
--force-skills          replace skills you edited (a backup is kept)
```

Stages, in order: `prereqs hermes plugins router config profiles skills language region signin tailscale golinks awake doctor`. If one fails the installer names it and tells you the `--from` command to resume.

### What each stage changes

| Stage | What it does | Undo |
|---|---|---|
| prereqs | Homebrew, git, uv, node, Tailscale app. With `--mirror cn` it writes four `HOMEBREW_*` lines to `~/.zprofile` | Delete those lines |
| hermes | Runs the official Hermes installer at commit `2dbeda872f` (v0.22.6 + 432 commits) into `~/.hermes` | `hermes uninstall` |
| plugins | Symlinks `~/.hermes/plugins/<name>` and `~/.hermes/desktop-plugins/<name>` into this repo, runs `hermes plugins enable` | `hermes plugins disable <name>`, remove the links |
| router | `uv tool install 'litellm[proxy]==1.112.1'`, creates `litellm/.env` (mode 600) with a fresh router key, writes a launchd job to `~/Library/LaunchAgents` | `launchctl bootout gui/$(id -u)/io.github.$(id -un).hermes-litellm` and delete that plist (the job is named after your macOS user) |
| config | `hermes config set` for the model provider (local router) and the Webapp; installs the Hermes gateway as a login service | `hermes gateway uninstall` |
| profiles | Writes `~/.hermes/portal.yaml` with your name (never overwritten once it exists), then `hermes profile create` for assistant, manager, phone-manager, template-manager, template-worker, team-worker-1..N, team-reviewer | `hermes profile delete <name>` |
| skills | Copies `skills/` into `~/.hermes/skills`. A skill you edited is kept and reported | Backups are under `~/.hermes/backups/` |
| language | `hermes config set display.language` for the default profile and every profile | Run again with `--lang en` |
| region | `uv run channels.py mode china` in `litellm/` | `uv run channels.py mode home` |
| signin | Hermes asks for a username and password and stores a hash in `~/.hermes/config.yaml` | `hermes config unset dashboard.basic_auth` |
| tailscale | `tailscale up`, `tailscale serve --bg 9120`, sets `webapp.public_url` | `tailscale serve reset` |
| golinks | Builds [golink](https://github.com/tailscale/golink) v1.0.0 with Go into `~/.local/bin/golink` (installs Go with Homebrew if missing), writes a launchd job, adds a node named `go` to your tailnet (you open one sign-in link), creates the links `hermes chat projects email reminders voice`. Data is in `golink/` (git-ignored) | `launchctl bootout gui/$(id -u)/io.github.$(id -un).golink`, delete that plist, remove the machine `go` in the Tailscale admin console; `rm -rf golink/` also deletes the links |
| awake | `sudo pmset -a sleep 0 disksleep 0 womp 1 autorestart 1 tcpkeepalive 1`. The previous values are saved in `~/.hermes/portal-install/pmset-before.txt` | `sudo pmset -a sleep 1 disksleep 10 autorestart 0`, or `sudo pmset restoredefaults` |

On a machine that already runs a portal (the owner's own Mac included), prefer `install/update.sh`: it keeps the current language and router mode. A plain `install/install.sh` applies its defaults, which are Chinese and `china` mode.

The Hermes version is pinned on purpose. The plugins are written against that commit's plugin API and Webapp, and it is the version the owner runs every day. Do not run `hermes update` on a portal machine; update the portal with `install/update.sh` and let a new pin arrive with it.

## Mainland China: package sources

`--mirror auto` asks GitHub two questions and switches to `cn` if either goes unanswered. In `cn` mode the installer uses:

- Homebrew from the Tsinghua mirror: the install script from `https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/install.git`, plus `HOMEBREW_BREW_GIT_REMOTE`, `HOMEBREW_API_DOMAIN` and `HOMEBREW_BOTTLE_DOMAIN` ([TUNA Homebrew help](https://mirrors.tuna.tsinghua.edu.cn/help/homebrew/)). Casks are not mirrored: the Tailscale app still downloads from `pkgs.tailscale.com`.
- Python packages from `https://pypi.tuna.tsinghua.edu.cn/simple` through `UV_DEFAULT_INDEX`, and uv's Python builds from the Nanjing University mirror through `UV_PYTHON_INSTALL_MIRROR` ([uv environment variables](https://docs.astral.sh/uv/reference/environment/)).
- npm packages from `https://registry.npmmirror.com` ([npmmirror](https://npmmirror.com/)).
- The Hermes source from `https://gh-proxy.com/https://github.com/NousResearch/hermes-agent.git`, then `https://gitcode.com/GitHub_Trending/he/hermes-agent.git`, then GitHub. These two are third-party services, not official mirrors (Hermes publishes none; its documented install is `curl -fsSL https://hermesagent.com/install.sh | bash`, see the [installation page](https://hermesagent.com/docs/getting-started/installation)). The installer does not trust them: it fetches the pinned commit by its full hash and refuses a source that returns anything else. Set `HERMES_REPO_URL` to put a source of your own first.
- golink has no downloadable binary (upstream publishes a container image only), so it is built with Go: Go itself is a Homebrew bottle from the mirror above, modules come through `GOPROXY=https://goproxy.cn|https://mirrors.aliyun.com/goproxy/|direct` and are verified against `GOSUMDB=sum.golang.google.cn` ([goproxy.cn](https://goproxy.cn/), [Aliyun Go proxy](https://developer.aliyun.com/mirror/goproxy), [checksum database](https://go.dev/ref/mod#checksum-database)). The installer then compares the module hash inside the binary with the pinned one.

This repository itself is private, so no public proxy can serve it. If `git clone` from GitHub is too slow where you are, ask the owner for a `git bundle` or use your own proxy for that one command.

## Phone and laptop

Every device that should reach the board joins the same Tailscale account as the Mac, then opens the `https://…ts.net` address in a browser. Where to get the Tailscale app from mainland China (checked 2026-12-18 from outside China; see the Chinese guide for the walkthrough):

| Device | Works | Does not work |
|---|---|---|
| Mac | The standalone `.pkg` from [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#macos), which Tailscale recommends ([macOS variants](https://tailscale.com/kb/1065/macos-variants)) | The Mac App Store listing is absent from the China storefront |
| Windows | The `.exe` or `.msi` from [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#windows) | |
| Android | The official APK from [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#android) (no auto-update), or [GitHub releases](https://github.com/tailscale/tailscale-android/releases), or F-Droid | Google Play needs Google services; no listing was found in the Huawei or Xiaomi stores |
| iPhone, iPad | The App Store with a non-mainland Apple ID (Hong Kong or US), used only to download the app | The app is not in the mainland App Store: Apple's own lookup returns nothing for it (`https://itunes.apple.com/lookup?id=1470499037&country=cn`), while `country=hk` and `country=us` return it. There is no public TestFlight |
| HarmonyOS NEXT | Nothing official; use another device | Android APKs do not run on NEXT, and Tailscale has no client for it ([issue 12728](https://github.com/tailscale/tailscale/issues/12728)) |

Tailscale has no relay servers in mainland China; the nearest are Hong Kong, Tokyo and Singapore ([DERP map](https://login.tailscale.com/derpmap/default)). When phone and Mac are on the same Wi-Fi, or can connect directly, that does not matter. When they cannot, traffic goes through an overseas relay and the board is slow. Users in China report that the service generally connects but with variable speed ([V2EX thread, 2025-12-27](https://v2ex.com/t/1181562)); that is anecdote, and none of this was tested from inside China.

Add the board to the phone's home screen so it opens full-screen: in Safari, Share > Add to Home Screen; in Chrome on Android, menu > Add to Home screen.

## Go-links

The `golinks` stage runs Tailscale's [golink](https://github.com/tailscale/golink) as one more machine in your tailnet, named `go`. Any device on the tailnet can then open the board by a short name:

| Link | Opens |
|---|---|
| `http://go/hermes` | the board |
| `http://go/chat` | Chat |
| `http://go/projects` | Projects |
| `http://go/reminders` | Reminders |
| `http://go/voice` | the phone voice page, ready to talk |
| `http://go/email` | Email (needs a Google account; see "What will not work") |

`http://go/` itself lists the links and lets you add your own. What golink needs: MagicDNS on in the tailnet, and the node's name being exactly `go` (the README says golink "will attempt to use \"go\" as its node name" and "To make it accessible simply as http://go/, enable MagicDNS for your tailnet", [golink README, MagicDNS](https://github.com/tailscale/golink#magicdns)). HTTPS certificates are not needed for `http://go/`; this install starts golink with `-https=false`, so it answers plain HTTP inside the tailnet (which Tailscale already encrypts) and redirects straight to the board's HTTPS address. The node is added by opening a sign-in link the installer prints; no auth key is created or pasted. A node signed in this way has a key that expires after 180 days by default ([key expiry](https://tailscale.com/kb/1028/key-expiry)): disable key expiry for the machine `go` in the admin console, as the installer reminds you.

How to type a go-link, per browser:

- **Any browser, first time:** type the full `http://go/hermes`. A bare `go/hermes` can be taken for a search. This is upstream [issue 9](https://github.com/tailscale/golink/issues/9), still open: Safari "misinterprets go/gmail as a search string, and puts me on a Google search results page"; the workarounds named there are the `http://` prefix or a trailing slash (`go/hermes/`).
- **Chrome, Edge:** after a few visits a bare `go/hermes` works; the golink maintainer notes in the same issue that Chrome learns that `go` is a valid hostname after a few successful resolutions.
- **Safari on a Mac:** keep typing `go/hermes/` with the trailing slash, or `http://go/hermes` (issue 9, reports up to December 2026).
- **Firefox:** set `browser.fixup.domainwhitelist.go` to `true` in `about:config`, and add an exception for `go` if you use HTTPS-Only Mode ([golink README, Firefox configuration](https://github.com/tailscale/golink#firefox-configuration)).
- **iPhone Safari, Android Chrome:** upstream says nothing specific about phones, and this was not tested on one. Expect Safari's behaviour: type `http://go/hermes` once, then use the home-screen icon or a bookmark so you never type it again.
- **Tailscale switched off on the device:** the name `go` does not exist outside the tailnet, so the browser shows an error page or a web search. golink only promises to work for devices that "have Tailscale installed and connected to the tailnet" (README, MagicDNS). Turn Tailscale on and reload.

## Language

```sh
cd ~/hermes-portal && ./install/install.sh --only language --lang en
hermes gateway restart
```

`--lang zh` switches back. Hermes and every plugin read `display.language`.

## Update

```sh
~/hermes-portal/install/update.sh
```

It runs `git pull --ff-only`, re-links plugins and UIs, adds new profiles and skills (never overwriting your edits), restarts the router if `litellm/` changed and the gateway if `plugins/` changed, then runs the health check.

## Adding the profiles that were left out

The owner also runs `inbox`, `gworkspace`, `slides`, `paper` and `studyhelper` agents. They are not installed because each depends on something personal: a Google account, a private notes site, a course list. To add one of your own:

```sh
hermes profile create inbox --clone-from assistant --no-alias --description "Email triage"
micro ~/.hermes/profiles/inbox/SOUL.md
hermes gateway restart
```

`--clone-from assistant` copies the assistant's model settings, router key, language and shared-memory block, so the new agent works at once; the second command is where you write its role. For Google-backed agents, set up Hermes's Google Workspace integration first (`hermes -p inbox setup`); from mainland China it will not connect.

## What will not work

On a second machine:

- **Email page and Google features.** The Email plugin reads Gmail through the Google account configured in Hermes. The owner's account is not on your machine and should not be. With your own Google account it works outside mainland China only.
- **The owner's own shortcuts and machines.** The installer gives you your own `go/` links on your own tailnet (see "Go-links"); the owner's extra links (`go/paper` and the like) are his and are not copied. Mission Control's machine panel lists only the Mac it runs on until you add your own machines to `~/.hermes/portal.yaml`.
- **Phone calls from reminders, the paper notebook, Discord delivery.** These need the owner's Twilio number, private notes site and Discord bot. The skills behind them are not installed, so a reminder set to "call me" reports that the call was not placed.
- **Claude Max in the model picker.** Mission Control offers a "Claude Max subscription" model that uses the owner's Claude login. Choose `auto` instead.
- **The owner's name in two leftovers.** `hermes plugins list` shows the plugin author as "Haoming (Hermes)", and a few examples inside tool descriptions mention his courses. Greetings and everything the agents are told about you use the name in `~/.hermes/portal.yaml`, which the installer writes; that file also holds your machine list and voice vocabulary (keys are explained in [install/templates/portal.yaml.example](install/templates/portal.yaml.example); run `hermes gateway restart` after editing). What is left is listed in [install/PORTABILITY.md](install/PORTABILITY.md).

In mainland China:

- **OpenAI and Anthropic routes.** `home` mode needs both; `china` mode avoids them. Voice input and read-aloud work only with the providers named in [litellm/README.zh-CN.md](litellm/README.zh-CN.md); with only a DeepSeek key there is no voice.
- **Memory search by meaning.** The shared memory's embeddings use an OpenAI model with no domestic replacement wired in yet. Keyword search still works.
- **Image generation and web search tools** depend on overseas services in Hermes's default setup. Treat them as unavailable until you configure a provider that is reachable from where you are.
- **Hermes's built-in browser.** The Chromium download is large and comes from overseas; pass `--skip-browser` and the agents work without it.

## If something goes wrong

Run `~/hermes-portal/install/doctor.sh` first. It checks every component and names the fix beside each failure.

| What you see | Cause | Fix |
|---|---|---|
| `stage 'hermes' failed`, "no source could serve commit" | Neither GitHub nor the proxies answered | Try again later, or `HERMES_REPO_URL=<a mirror you trust> ./install/install.sh --from hermes`. The reason is in the `fetch.err` path the installer prints |
| Homebrew install hangs | GitHub unreachable and mirror not chosen | `./install/install.sh --mirror cn` |
| `brew install --cask tailscale-app` fails | Casks are not mirrored | Download the `.pkg` from pkgs.tailscale.com, open it, then `./install/install.sh --only tailscale` |
| `tailscale` command not found after installing the app | The app's CLI is not installed | Tailscale menu bar icon > Settings > CLI integration > Install Now ([Tailscale CLI](https://tailscale.com/kb/1080/cli)) |
| `tailscale serve` fails | HTTPS not enabled for the tailnet | [Admin console > DNS](https://login.tailscale.com/admin/dns): enable MagicDNS, then HTTPS Certificates > Enable HTTPS ([docs](https://tailscale.com/kb/1153/enabling-https)); then `./install/install.sh --only tailscale` |
| `golinks` prints a `login.tailscale.com/a/...` link and stops | The `go` node waits to be added to your tailnet | Open the link, sign in with the same account as the Mac, click Connect, then `./install/install.sh --only golinks` |
| `golinks`: "a machine named go already exists" | An earlier golink (or another machine) holds the name | [Admin console > Machines](https://login.tailscale.com/admin/machines): remove the old `go`, then `./install/install.sh --only golinks` |
| `http://go/hermes` turns into a web search | The browser took it for a search | Type `http://go/hermes` in full, or `go/hermes/`; see "Go-links" |
| `http://go/` cannot be reached from one device | Tailscale is off there, or it does not use Tailscale DNS | Connect Tailscale on that device; on a Mac, Tailscale menu > Settings > Use Tailscale DNS settings |
| doctor: `model route FAIL` | No model key, or the router is in a mode your key cannot serve | `cd ~/hermes-portal/litellm && uv run channels.py list`, then `add <provider>`, then `mode china` |
| doctor: `router FAIL` | The router is not running | `tail -30 ~/hermes-portal/litellm/var/litellm.log`, then `cd ~/hermes-portal/litellm && uv run channels.py restart` |
| doctor: `gateway FAIL` | The Hermes gateway is not running | `hermes gateway restart`; logs are `~/.hermes/logs/gateway.log` and `gateway.error.log` |
| Browser says the page cannot be reached | The phone is not on the tailnet, or the Mac is asleep or signed out | Open the Tailscale app on the phone and connect; on the Mac run `doctor.sh` |
| Sign-in page rejects the password | Wrong password; the script cannot recover it | `hermes config unset dashboard.basic_auth`, then `./install/install.sh --only signin` |
| The board is down after a power cut | The Mac restarted but nobody logged in | Turn on automatic login (System Settings > Users & Groups); it requires FileVault to be off |
| Agents stop and ask before running commands | Hermes's approval mode is `smart` by default | That is the safe default. `scripts/allow-agent-commands.sh` turns approvals off, but it was written for the owner's install; read it before using it |

### What was tested, and what was not

Tested for real, in an isolated home directory on the owner's Mac on 2026-12-18: the Hermes install at the pinned commit; linking and enabling all eight plugins; the LiteLLM install, the generated `.env` and the launchd plist; the Hermes model and Webapp configuration; creating all profiles; installing skills, including the keep-your-edits and backup paths; the language setting; the sign-in prompt. A gateway and a router started from that fresh install, and `doctor.sh` confirmed that every plugin mounted. Cloning Hermes at the pinned commit through both China sources was also run for real.

Not tested for real, only as a dry run: **prereqs** (Homebrew and the tools were already present), **the `cn` mirror settings as a whole install**, **loading the router and gateway as launchd services** (they were started by hand in the test), **region** (`channels.py mode china` needs a domestic key), **tailscale**, **golinks** past the build (see below), **awake**, and **update.sh**. Nothing was run from inside mainland China. If one of these stages misbehaves, `--dry-run --only <stage>` prints the exact commands it runs, and each can be run by hand.

The `golinks` stage, added 2026-12-18: building golink v1.0.0 through `goproxy.cn` with checksums from `sum.golang.google.cn` was run for real (from an empty module cache, outside China; the binary carries the pinned module hash), as were rendering the launchd plist and creating, repointing and re-checking the six links against a real golink in its local dev mode. The rest of the stage ran only against stand-ins for `launchctl` and `tailscale`: loading the launchd job, the sign-in of the `go` node, name resolution of `go` through MagicDNS, and the key-expiry check have never run on a real tailnet. Typing go-links was not tried on a phone.
