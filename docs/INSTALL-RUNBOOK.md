# Install runbook: Hermes portal on a new Mac

This document is for an AI agent that installs the Hermes portal on a fresh Apple Silicon Mac
(a Mac mini) in mainland China, together with a human who sits at that Mac. Follow it from top to
bottom. Do not skip a step. Do not reorder steps.

Text in English is for you, the agent. Text inside a block marked **SHOW TO HUMAN** is Chinese:
show it to the human exactly as written.

Contents: [0 Rules](#0-rules) · [1 Glossary and diagram](#1-glossary-and-diagram) ·
[2 Before you start](#2-before-you-start) · [3 How to run commands](#3-how-to-run-commands) ·
[4 Install on the Mac mini](#4-install-on-the-mac-mini-phases-1-to-16) ·
[5 Client devices](#5-client-devices) · [6 Verification](#6-verification) ·
[7 Model routing](#7-model-routing) · [8 Updating later](#8-updating-later) ·
[9 Uninstall and roll back](#9-uninstall-and-roll-back) ·
[10 Known to be untested](#10-known-to-be-untested)

## 0. Rules

1. Never ask the human to paste a key, token or password into the chat. If the human pastes one
   anyway, do not repeat it, do not write it to a file, and tell the human to revoke it and make a
   new one.
2. The human types secrets only at the prompts the scripts open, in the Terminal app. Never put a
   secret on a command line. Never write a secret into a file yourself.
3. Never run a command with `sudo`. Two steps need the administrator password (Phase 3 and
   Phase 15). In both, the human runs the command and types the password.
4. Never edit a file under `~/.hermes` by hand when a command exists. Use the commands in this
   document (`install/install.sh`, `hermes config set`, `channels.py`).
5. Never print these files: `~/hermes-portal/litellm/.env`, `~/.hermes/config.yaml`, anything
   under `~/hermes-portal/golink/`, anything under `~/hermes-portal/.secrets/`.
6. Stop and ask the human at every block marked **SHOW TO HUMAN**. Wait for the human's answer
   before you continue.
7. Never skip a failed check. When a check fails, look at the "If you see" table under that step.
   If the table has no matching row, stop and show the human the last 30 lines of output.
8. Never run `hermes update`. The Hermes version is pinned on purpose.
9. When a script in `install/` is wrong, fix the script in the repository and re-run the stage.
   Do not work around it by hand. Tell the human what you changed. Section 10 lists the parts
   that have never run for real; expect the trouble there.
10. Do not commit or push unless this document or the human says so.

## 1. Glossary and diagram

| Word | What it is |
|---|---|
| Hermes Agent | The AI agent program (open source, by Nous Research). It is installed into `~/.hermes`. Command: `hermes`. |
| Gateway | The Hermes background process. It serves the web pages on port 9120 of this Mac. |
| Webapp / board | The web pages a person opens in a browser: Chat, Projects, Voice, Reminders, Studio, Workshop, Email. |
| Profile | One named agent with its own role text and settings, for example `assistant` or `manager`. |
| Plugin | A folder in `~/hermes-portal/plugins/`. It adds one page to the Webapp. There are eight. |
| LiteLLM / router | A local program on port 4820. Every agent sends its model requests to it under the model name `auto`. The router forwards them to the model provider the human paid for. |
| Provider | A company that sells model access, for example DeepSeek. The human buys an API key from it. |
| `channels.py` | The script in `~/hermes-portal/litellm/` that stores provider keys and switches the router mode. |
| Tailscale | A private network between the human's own devices. Each device runs the Tailscale app and signs in to the same account. |
| Tailnet | The human's own Tailscale network. Every device in it gets a name ending in `.ts.net`. |
| MagicDNS | A Tailscale setting. With it on, devices can reach each other by name. |
| `tailscale serve` | A Tailscale command. It gives port 9120 of this Mac an HTTPS address that only tailnet devices can open. |
| golink / go-links | A small program by Tailscale. It joins the tailnet as a machine named `go`, so `http://go/hermes` opens the board. |
| launchd | The macOS service manager. It starts the gateway, the router and golink at login. Command: `launchctl`. |
| Homebrew | The macOS package manager. Command: `brew`. It lives in `/opt/homebrew`. |
| uv | A Python tool runner. Command: `uv`. |
| Stage | One step of `install/install.sh`. Stages have fixed names and a fixed order. |

What talks to what:

```text
 phone / laptop (Tailscale on, same account)
      |                                   |
      | http://go/hermes                  | https://<mac>.<tailnet>.ts.net
      v                                   v
 +-----------------+   302 redirect  +--------------------------------+
 | golink          | --------------> | tailscale serve  (HTTPS :443)  |
 | tailnet machine |                 | on this Mac's tailnet address  |
 | "go", HTTP :80  |                 +--------------------------------+
 +-----------------+                                  |
   runs on this Mac                                   v
                                     +--------------------------------+
                                     | Hermes gateway + Webapp        |
                                     | 127.0.0.1:9120                 |
                                     | plugins: chat, mission-control,|
                                     | phone, reminders, inbox,       |
                                     | studio, workshop, hub          |
                                     +--------------------------------+
                                                      |
                                                      | model name "auto"
                                                      v
                                     +--------------------------------+
                                     | LiteLLM router 127.0.0.1:4820  |
                                     | (4821 is used for a few seconds|
                                     |  when a new config is checked) |
                                     +--------------------------------+
                                                      |
                                                      v
                                     model provider on the internet
                                     (DeepSeek, SiliconFlow, Zhipu ...)
```

Ports on this Mac: 9120 (Webapp), 4820 (router), 4821 (router config check). Nothing listens on a
public address.

launchd jobs. `<user>` is the macOS user name, the output of `id -un`:

| Job label | What it runs | Log file |
|---|---|---|
| `ai.hermes.gateway` | Hermes gateway | `~/.hermes/logs/gateway.log` |
| `io.github.<user>.hermes-litellm` | the router | `~/hermes-portal/litellm/var/litellm.log` |
| `io.github.<user>.golink` | golink | `~/hermes-portal/golink/golink.log` |

## 2. Before you start

Show this to the human first. Continue only when the human says everything is ready.

**SHOW TO HUMAN**

```text
开始之前，请确认下面这些都准备好了：

1. 这台 Mac 的开机密码（管理员账号）。安装中有两次需要你本人在“终端”里输入。
2. GitHub 账号，并且仓库主人已经把你加进了 hermes-portal 这个私有仓库。
   还需要一个 GitHub 访问令牌：GitHub 网页右上角头像 > Settings > Developer settings >
   Personal access tokens > Fine-grained tokens，新建一个，只勾 hermes-portal 仓库的
   Contents 只读权限。
3. 一个微软账号或 Apple 账号，用来登录 Tailscale。
   Tailscale 不能用手机号或邮箱直接注册，只能用微软、Apple、Google、GitHub 账号登录，
   国内用微软或 Apple 最省事。没有的话先去注册一个（注册时会用到手机号或邮箱）。
4. 一把国内模型的 API key，或者一种能付款的方式（支付宝、微信）用来现买。
   拿不定主意就买 DeepSeek：https://platform.deepseek.com/api_keys ，充十块钱够用很久。
   想用语音的话再买一把硅基流动的：https://cloud.siliconflow.cn/account/ak
5. 想让助手怎么称呼你（名字或昵称，不能含有 & \ / | " 这几个符号）。

重要：任何密码、令牌、API key 都不要发到这个对话里。
需要输入的时候，我会请你在“终端”里自己输入，输入时屏幕上不显示是正常的。

都准备好了请回复“好了”，并告诉我第 5 条里的称呼。
```

Remember the name the human gives. This document calls it `OWNER_NAME`.

## 3. How to run commands

- Every command is in its own code block. Paste the whole line. Each block states who runs it.
- **AGENT runs** means: you run it with your own shell tool.
- **HUMAN runs** means: the human pastes it into the Terminal app on the Mac mini (press
  `Command + Space`, type `终端` or `Terminal`, press Return). You never run a HUMAN command
  yourself. These commands open a prompt or a password dialog that your shell tool cannot answer.
- The repository is at `~/hermes-portal`. Every command starts with `cd` to the right folder, so
  your current directory does not matter.
- This runbook writes `--mirror cn` on every installer command that downloads something. It
  selects download mirrors inside mainland China. If this Mac is not in mainland China, use
  `--mirror auto` instead.
- Commands that call `uv` or `hermes` directly begin with
  `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH"`. Keep that prefix. A shell that was opened
  before the tools were installed cannot find them without it.
- `--yes` means "never ask a question". With `--yes`, or when your shell tool has no terminal,
  the installer skips every step that needs typing and lists it at the end under the heading
  `还需要你动手的事 / Still needs you:`. That list is normal. This runbook covers each item.
- The installer prints each message in Chinese and then in English. The success texts below are
  the English half. Lines that start with `✓` are successes, `!` are warnings, `✗` is a failure.
- If your shell tool stops a long command with a timeout, run the same command again. Every
  stage checks what is already done and only does the rest.
- In the "If you see" tables, texts printed by this repository's scripts are exact. Error texts
  of other programs (git, Homebrew, uv, Python, launchctl, a model provider) are their usual
  wording and can differ by version: match them by their key words.

How to resume. The installer has these stages, in this order:

```text
prereqs hermes plugins router config profiles skills language region signin tailscale golinks awake doctor
```

- Re-run one stage: `./install/install.sh --only STAGE` (several: `--only a,b`).
- Run from one stage to the end: `./install/install.sh --from STAGE`.
- Leave stages out: `./install/install.sh --skip a,b`.
- See what a stage would do without changing anything: `./install/install.sh --dry-run --only STAGE`.
- When a stage fails, the last line of output names it:
  `stage STAGE failed (exit N). Fix the cause, then continue with: install/install.sh --from STAGE`.
  In this runbook, re-run only that phase's command, not `--from`, so that the human steps stay
  in order.

## 4. Install on the Mac mini (Phases 1 to 16)

### Phase 1. Command line tools and the code

**Step 1.1. HUMAN runs.** Installs Apple's Command Line Tools, which contain `git`. Takes 5 to
15 minutes (estimate).

**SHOW TO HUMAN**

```text
请打开“终端”（按 Command + 空格，输入“终端”，回车），把下面这一行粘进去，回车。
会弹出一个窗口，点“安装”，同意协议，等它装完。
如果提示已经安装（already installed），不用管，直接告诉我。
装完了请告诉我。
```

```sh
xcode-select --install
```

**Step 1.2. AGENT runs.** Checks that the tools are installed. Takes 1 second.

```sh
xcode-select -p
```

Success: it prints a path, for example `/Library/Developer/CommandLineTools`.

| If you see | Do this |
|---|---|
| `xcode-select: error: unable to get active developer directory` | The install has not finished. Ask the human to wait for the installer window to finish, then run Step 1.2 again. |

**Step 1.3. HUMAN runs.** Downloads the code to `~/hermes-portal`. Takes 1 to 10 minutes
(estimate).

**SHOW TO HUMAN**

```text
请在“终端”里粘贴下面这一行，回车。
它会问 Username：输入你的 GitHub 用户名，回车。
再问 Password：这里要粘贴的是你准备好的 GitHub 访问令牌（不是登录密码），回车。
粘贴时屏幕上不显示任何字符，这是正常的。
看到新的一行提示符、没有 fatal 字样，就是下载好了，请告诉我。
```

```sh
git clone https://github.com/haoming-chen2006/hermes-portal.git ~/hermes-portal
```

**Step 1.4. AGENT runs.** Checks that the code is there. Takes 1 second.

```sh
ls ~/hermes-portal/install/install.sh
```

Success: it prints the path of the file.

| If you see | Do this |
|---|---|
| `No such file or directory` | The clone did not finish. Ask the human what the Terminal printed. |
| Human reports `Authentication failed` or `Repository not found` | The token is wrong, or the owner has not added this GitHub account. Ask the human to check both, then repeat Step 1.3. |
| Human reports that it hangs, or `Failed to connect to github.com`, or `timed out` | GitHub is slow from mainland China. Ask the human to press `Control + C` and try Step 1.3 again, up to 3 times. If it still fails, show the block below. |
| Human reports `destination path ... already exists` | A previous attempt left a folder. Run Step 1.4. If it succeeds, continue. If not, ask the human before deleting anything. |

**SHOW TO HUMAN** (only when the clone keeps failing)

```text
从 GitHub 下载代码一直失败。这个仓库是私有的，没有国内镜像。有两个办法：
1. 换个时间或换个网络再试。
2. 请仓库主人把代码打成一个文件（git bundle）发给你，放到“下载”文件夹里，然后告诉我文件名。
```

When the human has a bundle file, the **HUMAN runs** this (replace `FILE` with the file name):

```sh
git clone ~/Downloads/FILE ~/hermes-portal
```

Then **AGENT runs** this, so that later updates come from GitHub and not from the file:

```sh
git -C ~/hermes-portal remote set-url origin https://github.com/haoming-chen2006/hermes-portal.git
```

### Phase 2. Dry run

**Step 2.1. AGENT runs.** Prints everything the installer would do. Changes nothing. Took 34
seconds on the owner's Mac.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --mirror cn
```

Success, all three:
- the first line contains `[dry-run: nothing is changed]`
- the output contains `[14/14] doctor`
- no line starts with `✗`

Lines with `[dry-run]` are commands the real run will execute.

| If you see | Do this |
|---|---|
| `this installer is for macOS only` | Wrong machine. Stop. |
| `do not run with sudo` | You used `sudo`. Run the command again without it. |
| `not Apple Silicon: untested on Intel Macs` | Tell the human this Mac is not supported by this runbook. Stop. |
| `permission denied: ./install/install.sh` | Run `chmod +x ~/hermes-portal/install/*.sh`, then run Step 2.1 again. |

### Phase 3. Stage `prereqs`: Homebrew, git, uv, node, Tailscale

**Step 3.1. HUMAN runs.** Installs Homebrew, `uv`, `node` and the Tailscale app. Homebrew asks
for the Mac password once. The Tailscale installer may ask for it once more. Takes 5 to 20
minutes (estimate).

**SHOW TO HUMAN**

```text
请在“终端”里粘贴下面这一行，回车。
中途会要你输入这台 Mac 的开机密码（Password:），输入时不显示，输完回车。可能会问两次。
如果它让你按回车（Press RETURN/ENTER to continue），按回车。
全部结束后（出现新的一行提示符），请告诉我，并告诉我最后有没有红色的 ✗。
```

```sh
cd ~/hermes-portal && ./install/install.sh --mirror cn --only prereqs
```

**Step 3.2. AGENT runs.** Checks the result without changing anything. Takes about 10 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --mirror cn --only prereqs
```

Success: the output has four lines that contain `git present:`, `uv present:`, `node present:`
and `Tailscale present:`. This is what the owner's Mac printed; the paths after the colon will
differ on a new Mac:

```text
✓ git 已安装
  git present: /opt/homebrew/bin/git
✓ uv 已安装
  uv present: /Users/haoming/.local/bin/uv
✓ node 已安装
  node present: /Users/haoming/.nvm/versions/node/v22.22.0/bin/node
✓ Tailscale 已安装
  Tailscale present: /usr/local/bin/tailscale
```

| If you see | Do this |
|---|---|
| `[dry-run] brew install git` or `uv` or `node` instead of a `present` line | That tool is missing. Ask the human to run Step 3.1 again. |
| Human reports that Homebrew hangs for more than 10 minutes with no new output | Ask the human to press `Control + C` and run Step 3.1 again. The mirror is already selected by `--mirror cn`. |
| Human reports a stalled bottle download (`curl: (28)`, `Operation timed out`, `Failed to download`) | Ask the human to run Step 3.1 again. Homebrew continues where it stopped. After 3 failures, stop and show the human the last 30 lines. |
| `Homebrew could not install Tailscale`, or the dry run prints `[dry-run] brew install --cask tailscale-app` | The Tailscale app has no mainland mirror. Show the Tailscale block below, then run Step 3.2 again. |
| Human reports `Need sudo access on macOS` | The human's macOS account is not an administrator. Stop. The human must sign in to an administrator account. |

**SHOW TO HUMAN** (only when Tailscale was not installed)

```text
Tailscale 没有自动装上（它的安装包没有国内镜像）。请手动安装：
1. 用浏览器打开 https://pkgs.tailscale.com/stable/#macos
2. 下载 Tailscale-…-macos.pkg 这个文件，双击安装，一路点“继续”，中途输一次开机密码。
3. 装完告诉我。
注意：国区 Mac App Store 里没有 Tailscale，不要去那里找。
```

### Phase 4. Stage `hermes`: Hermes Agent at the pinned version

**Step 4.1. AGENT runs.** Downloads the Hermes source at one exact commit and runs Hermes's own
installer into `~/.hermes`. `--skip-browser` leaves out a large Chromium download that is very
slow from mainland China. Takes 5 to 15 minutes (estimate).

```sh
cd ~/hermes-portal && ./install/install.sh --yes --mirror cn --skip-browser --only hermes
```

Success: the output contains a line starting `  source: ` and, near the end, a version line that
contains `v0.22.6+432`.

**Step 4.2. AGENT runs.** Confirms the pinned version. Takes about 10 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --mirror cn --only hermes
```

Success: the output contains `Hermes is already at the pinned commit`.

| If you see | Do this |
|---|---|
| `not usable:` followed by `trying Hermes source:` with another address | Normal. The first source did not answer and the installer fell back to the next one. The code is verified by its commit hash, so every source gives the same code. Continue if the stage succeeds. |
| `no source could serve commit` | No source answered. Wait 5 minutes and run Step 4.1 again, up to 3 times. Then stop and tell the human that GitHub and both proxies are unreachable. |
| An error from `uv` or `pip` that names `pypi`, `files.pythonhosted.org`, `timed out` or `Failed to fetch` | A Python package download failed. Run Step 4.1 again. It is safe to repeat. After 3 failures, stop and show the human the last 30 lines. |
| `a different Hermes version is installed` | This Mac already had Hermes. Stop and ask the human whether to replace it. Only if the human says yes, run: `cd ~/hermes-portal && HERMES_REPIN=1 ./install/install.sh --yes --mirror cn --skip-browser --only hermes` |
| `hermes is not installed; run the hermes stage first` | Hermes's installer did not finish. Run Step 4.1 again. |

### Phase 5. Stage `plugins`: link the eight plugins into Hermes

**Step 5.1. AGENT runs.** Makes symlinks from `~/.hermes/plugins/` and
`~/.hermes/desktop-plugins/` into the repository and enables each plugin. Takes under 1 minute.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only plugins
```

Success: the output contains `plugins linked and enabled`.

| If you see | Do this |
|---|---|
| `is a real directory (stale copy); moving it to the backup folder and linking instead` | Normal on a Mac that had an older copy. Nothing is deleted. Continue. |
| `plugin NAME is missing from` | The checkout is incomplete. Run `git -C ~/hermes-portal status`, show the human the output, and stop. |

### Phase 6. Stage `router`: the model router, and the model key

**Step 6.1. AGENT runs.** Installs LiteLLM 1.112.1, creates `~/hermes-portal/litellm/.env` with
a new random router key (mode 600), writes the launchd job and loads it. Takes 1 to 5 minutes
(estimate).

```sh
cd ~/hermes-portal && ./install/install.sh --yes --mirror cn --only router
```

Success: the output contains `created litellm/.env (mode 600) with a fresh router key` (first
run) or `litellm/.env exists; keeping it` (later runs), and then a table whose header is
`provider        key     region  label`.

At the end it prints `Add a model key:` under `Still needs you`. That is the next step.

| If you see | Do this |
|---|---|
| `uv not found; run the prereqs stage` | Go back to Phase 3. |
| An error from `uv` that names `pypi`, `timed out` or `Failed to fetch` | Run Step 6.1 again. After 3 failures, stop and show the human the last 30 lines. |
| No provider table after the `.env` line | `channels.py` could not start. Run Step 6.3 and use its table. |
| `Bootstrap failed: 5: Input/output error` | The job is already loaded from an earlier try. Run `launchctl bootout gui/$(id -u)/io.github.$(id -un).hermes-litellm`, then run Step 6.1 again. |

**Step 6.2. HUMAN runs.** Stores the model key. Ask the human which provider they bought. The
name must be one from the `provider` column of the table with `cn` or `local` in the `region`
column: `deepseek`, `siliconflow`, `zhipu`, `bailian`, `ark`, `minimax`, `kimi`, `ollama`. In the
command below, replace `deepseek` when the human bought another one. Takes 1 minute.

**SHOW TO HUMAN**

```text
现在要把你买的模型 API key 存到这台 Mac 上。
还没买的话：打开 https://platform.deepseek.com/api_keys ，注册、充值（十块钱就够），
创建一个 API key 并复制。其他几家怎么买、多少钱，见 ~/hermes-portal/litellm/README.zh-CN.md 。

然后在“终端”里粘贴下面这一行，回车。
它会显示“DeepSeek API key:”，这时粘贴你的 key，回车。粘贴时屏幕上什么都不显示，这是正常的。
看到 saved … (mode 600) 就是存好了，请告诉我。
不要把 key 发到这个对话里。
```

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py add deepseek --no-restart
```

If the human bought a second key (for example `siliconflow` for voice), repeat Step 6.2 with
that name.

**Step 6.3. AGENT runs.** Checks that the key is stored. It shows only `set` or `-`, never the
key. Takes a few seconds.

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py list
```

Success: the row of the provider has `set` in the `key` column, for example:

```text
deepseek        set     cn      DeepSeek
```

| If you see | Do this |
|---|---|
| `-` in the `key` column of that provider | The key was not saved. Ask the human to run Step 6.2 again. |
| `error: unknown provider` | The name is not in the table. Use a name from the `provider` column. |
| `ModuleNotFoundError: No module named 'tomllib'` | `uv` used a Python that is too old. Run this once, then Step 6.3 again: `cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" UV_PYTHON_INSTALL_MIRROR=https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone uv python install 3.12` |
| `uv` waits a long time on `Downloading cpython`, or fails to download Python | Same fix as the row above. |
| `command not found: uv` | The `PATH=` prefix is missing from the command. Copy the whole line. |

### Phase 7. Stage `config`: point Hermes at the router, switch the Webapp on

**Step 7.1. AGENT runs.** Sets the Hermes model settings, builds the Webapp, and installs the
gateway as a login service. Takes 2 to 10 minutes (estimate; most of it is the Webapp build).

```sh
cd ~/hermes-portal && ./install/install.sh --yes --mirror cn --only config
```

**Step 7.2. AGENT runs.** Checks that the gateway answers. Takes 1 second. Wait 10 seconds after
Step 7.1 before you run it.

```sh
curl -s -m 8 http://127.0.0.1:9120/api/status
```

Success: the output is one line of JSON that contains `"gateway_running":true`.

| If you see | Do this |
|---|---|
| `LITELLM_MASTER_KEY is not set in` | Phase 6 did not finish. Run Step 6.1 again, then Step 7.1. |
| `npm` errors that name `registry.npmjs.org`, `ETIMEDOUT` or `ECONNRESET` during the build | Run `npm config set registry https://registry.npmmirror.com`, then Step 7.1 again. |
| Step 7.2 prints nothing | The gateway is not listening. Run `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes gateway restart`, wait 10 seconds, run Step 7.2 again. If still nothing, run `tail -30 ~/.hermes/logs/gateway.log` and look for the reason. |
| The log says the address or port 9120 is already in use | Run `lsof -nP -iTCP:9120 -sTCP:LISTEN`. The first column is the program that holds the port. Tell the human which program it is and ask them to quit it. Then run `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes gateway restart`. |

### Phase 8. Stage `profiles`: create the agents

**Step 8.1. AGENT runs.** Writes the human's name to `~/.hermes/portal.yaml` and creates the
profiles `assistant`, `manager`, `phone-manager`, `template-manager`, `template-worker`,
`team-reviewer`, `team-worker-1`, `team-worker-2`, `team-worker-3`. Replace `OWNER_NAME` with the
name from Section 2. Keep the quotes. Takes 1 to 2 minutes.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only profiles --owner-name "OWNER_NAME"
```

Success: the output contains `profiles ready`.

| If you see | Do this |
|---|---|
| `the name cannot contain & \ / \| "` | Ask the human for a name without those characters. Run Step 8.1 again. |
| `LITELLM_MASTER_KEY is not set in` | Run Step 6.1 again, then Step 8.1. |
| `portal.yaml exists; keeping it` | Normal on a second run. The name in that file is kept. To change it later, the human edits `owner_name` in `~/.hermes/portal.yaml`. |

### Phase 9. Stage `skills`: install the portal's skills

**Step 9.1. AGENT runs.** Copies the folders under `~/hermes-portal/skills/` into
`~/.hermes/skills/`. Takes a few seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only skills
```

Success: one line per skill that starts with `  installed ` (first run) or ends with
`is up to date` (later runs).

| If you see | Do this |
|---|---|
| `differs from what this installer put there: kept yours` | Someone edited that skill on this Mac. The edit is kept. Continue. |

### Phase 10. Stage `language`: Chinese interface

**Step 10.1. AGENT runs.** Sets the interface language of Hermes and of every profile to Chinese,
then restarts the gateway. Takes about 1 minute.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only language --lang zh
```

**Step 10.2. AGENT runs.** Checks the setting. Takes 1 second.

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes config get display.language
```

Success: it prints `zh`.

### Phase 11. Stage `region`: router mode for mainland China

**Step 11.1. AGENT runs.** Switches the router to `china` mode: the name `auto` now maps to the
provider whose key was stored in Phase 6. It checks the new configuration on port 4821, then
restarts the router. Takes about 1 minute.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only region --region china
```

Success: the output contains `mode is now china; auto -> ` and `router mode: china`.

**Step 11.2. AGENT runs.** Checks that the router process answers. Takes 1 second.

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4820/health/liveliness
```

Success: it prints `200`.

**Step 11.3. AGENT runs.** Sends one very small request to each model of the provider. Replace
`deepseek` with the provider from Step 6.2. Takes 10 to 60 seconds. It costs a fraction of a
cent.

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py test deepseek
```

Success: every line starts with `ok`. The exit code is 0.

| If you see | Do this |
|---|---|
| `the mode was not applied (usually: no usable provider key yet)` | Run Step 6.3. If no `cn` or `local` provider shows `set`, go back to Step 6.2. Otherwise read the error line printed above this message and find it in this table. |
| `error: china mode needs at least one Chinese or local provider` | Same as the row above. |
| `candidate config did not start on port 4821` | Run `tail -30 ~/hermes-portal/litellm/var/preflight.log` and look for the reason. If it says the port is in use, run `lsof -nP -iTCP:4821 -sTCP:LISTEN`, tell the human which program holds it, and ask them to quit it. |
| `proxy did not come back on port 4820`, or Step 11.2 prints `000` | The launchd job is loaded but the router is not listening. Run `lsof -nP -iTCP:4820 -sTCP:LISTEN`. If another program holds the port, tell the human and ask them to quit it. Then run `tail -30 ~/hermes-portal/litellm/var/litellm.log`, fix what it names, and run `launchctl kickstart -k gui/$(id -u)/io.github.$(id -un).hermes-litellm`. Wait 15 seconds and run Step 11.2 again. |
| The log says `run.sh: litellm not found` | Run Step 6.1 again. |
| A line starting `ERROR` in Step 11.3 that contains `401`, `Authentication`, `invalid`, `Unauthorized` or `令牌` | The key is wrong. Ask the human to run Step 6.2 again; the new key replaces the old one. Then run `cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py restart` and Step 11.3 again. |
| `ERROR` with `余额`, `balance`, `quota` or `402` | The account has no money. Ask the human to top it up on the provider's website. Then run Step 11.3 again. |
| `ERROR` with `404`, `model not found`, `does not exist` or `invalid model` | The provider does not know that model id. Go to Section 7.5. |
| `ERROR` with `timeout`, `timed out` or `Connection` | The Mac cannot reach the provider. Run Step 11.3 again after 1 minute. After 3 failures, stop and tell the human. |

### Phase 12. Stage `signin`: the Webapp user name and password

**Step 12.1. HUMAN runs.** Hermes asks for a user name and a password for the web pages. The
installer never sees the password. Takes 1 minute.

**SHOW TO HUMAN**

```text
现在给网页设置登录用户名和密码。以后在手机或电脑上打开看板时要输入它，请定一个记得住的。
在“终端”里粘贴下面这一行，回车。然后：
1. 它先问登录方式：输入 1，回车。
2. 输入用户名，回车。
3. 输入密码，回车（输入时不显示）。
4. 再输入一次密码，回车。
设好了请告诉我。密码不要发到对话里。
```

```sh
cd ~/hermes-portal && ./install/install.sh --only signin
```

**Step 12.2. AGENT runs.** Checks that a password is set. Takes about 10 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --only signin
```

Success: the output contains `a sign-in password is already set`.

| If you see | Do this |
|---|---|
| `Set the Webapp sign-in:` under `Still needs you` | No password is stored yet. Ask the human to run Step 12.1 again. |
| The human forgot the password later | Run `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes config unset dashboard.basic_auth`, then ask the human to run Step 12.1 again. |

### Phase 13. Stage `tailscale`: private network and the HTTPS address

**Step 13.1. HUMAN does this in a browser.** Two settings in the Tailscale admin console must be
on before the stage can succeed. Takes 5 minutes.

**SHOW TO HUMAN**

```text
现在设置 Tailscale（把你的设备连成一个私有网络）。请按顺序做：

1. 打开“应用程序”里的 Tailscale。macOS 如果弹出“允许添加 VPN 配置”“允许系统扩展”之类的提示，
   都点“允许”。
2. 点屏幕右上角菜单栏里的 Tailscale 图标 > Log in，浏览器会打开登录页。
   选 Microsoft 或 Apple，用你自己的账号登录，然后点 Connect。
3. 用浏览器打开 https://login.tailscale.com/admin/dns
   往下找到 MagicDNS：如果是关的，点 Enable MagicDNS。
   再往下找到 HTTPS Certificates：点 Enable HTTPS，确认。
4. 点菜单栏里的 Tailscale 图标 > Settings > CLI integration > Install Now（会问一次开机密码）。
   如果没有这一项，跳过。

都做完了请告诉我。
```

**Step 13.2. HUMAN runs.** Signs this Mac in if it is not yet, serves port 9120 to the tailnet
over HTTPS, and records the address in Hermes. Takes 1 minute.

**SHOW TO HUMAN**

```text
请在“终端”里粘贴下面这一行，回车。
如果浏览器又打开了 Tailscale 的登录页，用同一个账号登录，点 Connect。
结束后请告诉我最后几行显示了什么。
```

```sh
cd ~/hermes-portal && ./install/install.sh --only tailscale
```

**Step 13.3. AGENT runs.** Checks the result. Takes about 10 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --only tailscale
```

Success: the output contains both `tailscale serve already proxies the Webapp` and a line
starting `  Webapp address: https://`. Write that address down. This document calls it
`BOARD_URL`. It has the form `https://<mac>.<tailnet>.ts.net`.

| If you see | Do this |
|---|---|
| `Install Tailscale (https://pkgs.tailscale.com/stable/#macos)` under `Still needs you` | The Tailscale app is not installed. Show the Tailscale block from Phase 3, then repeat Phase 13. |
| `Open Tailscale.app, then menu bar icon > Settings > CLI integration > Install Now`, or `the tailscale command is not available yet`, or `command not found: tailscale` | The command line tool is missing. Ask the human to do item 4 of Step 13.1, then Step 13.2 again. |
| A `[dry-run]` line in Step 13.3 that ends with `tailscale up` | This Mac is not signed in to Tailscale. Ask the human to do item 2 of Step 13.1, then Step 13.2 again. |
| `tailscale serve failed, usually because HTTPS is not enabled for the tailnet yet`, or a `[dry-run]` line in Step 13.3 that ends with `serve --bg 9120` | MagicDNS or HTTPS is off for the tailnet. Ask the human to do item 3 of Step 13.1, then Step 13.2 again. |
| `could not read this machine's Tailscale name` | Tailscale is still connecting. Wait 1 minute, then ask the human to run Step 13.2 again. |

### Phase 14. Stage `golinks`: `http://go/hermes`

**Step 14.1. AGENT runs.** Builds golink v1.0.0 with Go (it installs Go with Homebrew when Go is
missing), writes the launchd job, starts it, and waits 40 seconds for the sign-in link. The
build took 46 to 79 seconds on the owner's Mac; allow 2 to 10 minutes on the first run.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --mirror cn --only golinks
```

On the first run the output contains these lines (`<code>` stands for a string of letters and
digits that differs every time):

```text
  把 go 节点加进你的 Tailscale：打开下面的链接，用登录这台 Mac 的同一个账号登录，点 Connect
  Add the go node to your Tailscale: open this link, sign in with the SAME account as this Mac, click Connect

      https://login.tailscale.com/a/<code>
```

and under `Still needs you` there is a line that starts `Open https://login.tailscale.com/a/`.
That is expected. Go to Step 14.2.

If the output instead contains `the go node is up in the tailnet`, the node is already signed in:
skip Step 14.2 and check the success text of Step 14.3.

**Step 14.2. HUMAN does this in a browser.** Adds the `go` node to the tailnet. No key is typed
anywhere. Replace `LINK` with the link from Step 14.1. Takes 1 minute.

**SHOW TO HUMAN**

```text
最后加一个“短网址”服务，装好后可以用 http://go/hermes 打开看板。
请用这台 Mac 的浏览器打开下面这个链接：

LINK

用登录 Tailscale 时的同一个账号登录，然后点 Connect。
页面显示成功（Login successful / 已连接）后告诉我。
```

**Step 14.3. AGENT runs.** The same command again. Now it finds the node signed in and creates
the six links. Takes about 15 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --mirror cn --only golinks
```

Success, all of these:
- `the go node is up in the tailnet`
- `http://go/ answers`
- six lines of the form `go/NAME -> BOARD_URL...` for `hermes`, `chat`, `projects`, `email`,
  `reminders`, `voice`

The links it creates (`BOARD_URL` is the address from Step 13.3):

| Link | Target |
|---|---|
| `http://go/hermes` | `BOARD_URL/` |
| `http://go/chat` | `BOARD_URL/#/chat` |
| `http://go/projects` | `BOARD_URL/#/projects` |
| `http://go/email` | `BOARD_URL/#/email` |
| `http://go/reminders` | `BOARD_URL/#/reminders` |
| `http://go/voice` | `BOARD_URL/dashboard-plugins/phone/app/index.html?talk=1` |

| If you see | Do this |
|---|---|
| A Go download error that names `proxy.golang.org`, `goproxy.cn`, `sum.golang`, `timeout` or `connection refused` | A module download failed. Run Step 14.1 again; Go keeps what it already downloaded. After 3 failures, stop and show the human the last 30 lines. |
| `Error: No available formula` or a failed bottle download for `go` | Homebrew could not install Go. Ask the human to run `brew install go` in the Terminal, then run Step 14.1 again. |
| `the golink that was built is not v1.0.0` | The binary is not the pinned version. Run `rm ~/.local/bin/golink`, then Step 14.1 again. If it repeats, stop and tell the human. |
| `this Mac is not signed in to Tailscale` | Phase 13 is not finished. Go back to Phase 13. |
| `MagicDNS is off for this tailnet` | Ask the human to open `https://login.tailscale.com/admin/dns` and click Enable MagicDNS. Then run Step 14.1 again. |
| `a machine named go already exists in this tailnet` | Show the "old go machine" block below. Then run Step 14.1 again. |
| `golink did not start` | Run `tail -20 ~/hermes-portal/golink/golink.log`. If it says `error reading snapshot file`, run `touch ~/hermes-portal/golink/links.snapshot.json` and Step 14.1 again. Otherwise stop and show the human the lines. |
| Step 14.3 still prints the `login.tailscale.com/a/` link | The human has not finished Step 14.2, or used a different account. Show the Step 14.2 block again with the new link. |
| `The golink node was renamed` under `Still needs you` | The name `go` was taken, so Tailscale named the node `go-1`. Show the "renamed" block below. Then run Step 14.3 again. |
| `The go node exists but this Mac cannot open http://go/` | This Mac does not use Tailscale's DNS. Ask the human: Tailscale menu bar icon > Settings > turn on "Use Tailscale DNS settings". Then run Step 14.3 again. |
| `The go node is not visible from this Mac yet` | Wait 1 minute. Run Step 14.3 again. |
| `go/NAME was not saved` | Run Step 14.3 again. If it repeats, ask the human to open `http://go/.detail/NAME` in a browser on this Mac; that page lets them edit the link by hand. |
| `tailscale serve is not proxying the Webapp yet` | Phase 13 did not finish. The links exist but will not open. Go back to Step 13.2, then run Step 14.3 again. |

**SHOW TO HUMAN** (only for `a machine named go already exists`)

```text
你的 Tailscale 里已经有一台叫 go 的机器（可能是以前装过）。新的短网址服务必须叫 go 才能用。
请打开 https://login.tailscale.com/admin/machines ，找到名字是 go 的那一行，
点右边的 … > Remove，确认删除。删完告诉我。
```

**SHOW TO HUMAN** (only for `The golink node was renamed`)

```text
短网址服务被 Tailscale 自动改名成了 go-1，因为 go 这个名字被一台旧机器占着。
请打开 https://login.tailscale.com/admin/machines ：
1. 找到名字是 go 的旧机器，点右边的 … > Remove，删除它。
2. 找到 go-1，点右边的 … > Edit machine name，改成 go，保存。
做完告诉我。
```

**Step 14.4. HUMAN does this in a browser.** A machine that a person signed in has a key that
expires after 180 days. When it expires, that machine drops out of the tailnet. Takes 2 minutes.

**SHOW TO HUMAN**

```text
最后一个 Tailscale 设置，防止半年后突然打不开：
打开 https://login.tailscale.com/admin/machines ，列表里有两台机器要处理：
1. 名字是 go 的那台：点右边的 … > Disable key expiry。
2. 这台 Mac mini 自己：同样点 … > Disable key expiry。
做完告诉我。（不做的话，大约 180 天后看板和短网址会失效，需要重新登录。）
```

### Phase 15. Stage `awake`: keep the Mac on

**Step 15.1. HUMAN runs.** Stops the Mac from sleeping and makes it start again after a power
cut. It asks for the Mac password. Takes 1 minute.

**SHOW TO HUMAN**

```text
让这台 Mac 不休眠、停电后自动开机。请在“终端”里粘贴下面这一行，回车。
它会先显示要改什么、怎么改回去，然后问开机密码（Password:），输入后回车。
做完告诉我。
```

```sh
cd ~/hermes-portal && ./install/install.sh --only awake
```

**Step 15.2. AGENT runs.** Checks the setting. Takes about 10 seconds.

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run --only awake
```

Success: the output contains `already set:`.

| If you see | Do this |
|---|---|
| `[dry-run] sudo pmset -a sleep 0 disksleep 0 womp 1 autorestart 1 tcpkeepalive 1` | The setting was not applied. Ask the human to run Step 15.1 again. Do not run the `sudo` command yourself. |

**Step 15.3. HUMAN does this in System Settings.** The agents start when the user logs in. Without
automatic login, the board stays down after a restart until a person signs in at the Mac.

**SHOW TO HUMAN**

```text
请打开自动登录，这样停电重启后助手会自己恢复：
系统设置 > 用户与群组 > “自动以此身份登录”，选你自己，输入开机密码。
如果这一项是灰色的：先到 系统设置 > 隐私与安全性 > 文件保险箱（FileVault），把它关掉，再回来设置。
做完告诉我。
```

**Step 15.4. Optional. Only when the human asks for "computer use"** (agents that click and type
in apps on this Mac). Do not offer it yourself.

**SHOW TO HUMAN**

```text
“电脑操作”功能需要你本人授权，我不能替你点：
1. 助手第一次尝试操作桌面时，macOS 会弹出权限请求。到
   系统设置 > 隐私与安全性 > 辅助功能，以及 隐私与安全性 > 录屏与系统录音，
   把弹窗里提到的那个程序的开关打开。
2. 默认情况下，助手在后台运行（对话页、项目、语音、定时任务）时不会执行桌面操作，
   每条命令也要你同意。仓库里的 scripts/allow-agent-commands.sh 可以关掉这些确认，
   但它是给仓库主人自己的机器写的，关掉后助手可以不经询问执行任何命令。
   要不要用，请先问仓库主人，由你决定。
```

Never run `scripts/allow-agent-commands.sh` unless the human tells you to in clear words.

### Phase 16. Stage `doctor`: health check

Go to Section 6 and do all of it. Then do Section 5 with the human for each device.

## 5. Client devices

Each device does three things: install Tailscale, sign in to the **same account** as the Mac
mini, open `http://go/hermes`. Do the phase for each device the human has. These are all HUMAN
steps. Show the block; wait; ask what the human sees.

Facts that hold for every device:

- The device must have Tailscale switched on. With Tailscale off, the name `go` does not exist
  and the browser shows an error page or a web search.
- Type the full `http://go/hermes` including `http://`. A bare `go/hermes` is often taken for a
  search (golink issue 9, https://github.com/tailscale/golink/issues/9). `go/hermes/` with a
  slash at the end also works.
- The long address `BOARD_URL` opens the same page and never depends on golink. Use it when
  `http://go/hermes` does not work, and then find out why with Section 6.
- The first visit asks for the user name and password from Phase 12.

### Phase C1. iPhone, iPad

**SHOW TO HUMAN**

```text
在 iPhone / iPad 上：

一、安装 Tailscale。国区 App Store 里搜不到它（没有在大陆上架）。办法是用非大陆区的 Apple ID 下载：
1. 准备一个港区或美区的 Apple ID（自己注册一个，或借用信得过的人的）。
2. 打开 App Store，点右上角头像，拉到最下面“退出登录”。
   注意是在 App Store 里退出，不要去“设置”里退出 iCloud。
3. 用那个港区或美区的账号登录，搜索 Tailscale，下载。
4. 下载完，再退出，换回你自己的账号。装好的 App 不会消失，只是以后更新它要再换一次账号。
不要装网上的“企业签名版”，来路不明。Tailscale 没有公开的 TestFlight。

二、打开 Tailscale，点 Log in，选跟 Mac 上一样的登录方式（Microsoft 或 Apple）和同一个账号。
系统问是否允许添加 VPN 配置，点“允许”。确认开关是开着的，列表里能看到那台 Mac。

三、打开 Safari，在地址栏输入（http:// 也要输）：
    http://go/hermes
输入安装时设的用户名和密码。看到看板就成功了。

四、加到主屏幕：点 Safari 底部的“分享”按钮 > “添加到主屏幕”。
以后从主屏幕图标打开，是全屏的，不用再输网址。

五、语音页单独加一个图标：在 Safari 里打开
    http://go/voice
同样“分享 > 添加到主屏幕”。第一次使用时允许麦克风。

做完告诉我每一步看到了什么。
```

### Phase C2. Android

**SHOW TO HUMAN**

```text
在安卓手机上：

一、安装 Tailscale。用手机浏览器打开官方下载页
    https://pkgs.tailscale.com/stable/#android
下载 APK，允许浏览器“安装未知应用”，装上。这样装的版本不会自动更新，隔几个月回来下一次新的。
也可以从 GitHub 发布页 https://github.com/tailscale/tailscale-android/releases 或 F-Droid 装。
华为、小米的应用商店里没有。Google Play 需要谷歌服务。
纯血鸿蒙（HarmonyOS NEXT）装不了，Tailscale 没有鸿蒙版，只能换一台设备。

二、打开 Tailscale，登录，选跟 Mac 上一样的登录方式和同一个账号。允许创建 VPN 连接。

三、打开 Chrome，在地址栏输入（http:// 也要输）：
    http://go/hermes
输入安装时设的用户名和密码。

四、加到主屏幕：点 Chrome 右上角三个点 > “添加到主屏幕”。

五、语音页：打开 http://go/voice ，同样加到主屏幕。第一次使用时允许麦克风。

做完告诉我每一步看到了什么。
```

### Phase C3. Another Mac

**SHOW TO HUMAN**

```text
在另一台 Mac 上：

一、用浏览器打开 https://pkgs.tailscale.com/stable/#macos ，下载 .pkg，双击安装。
（国区 Mac App Store 里没有 Tailscale；官方本来也推荐这个独立安装包。）

二、打开 Tailscale，登录跟 Mac mini 同一个账号。

三、在浏览器地址栏输入 http://go/hermes （http:// 也要输）。
- Chrome、Edge：用过几次以后，只输 go/hermes 也可以。
- Safari：以后要输 go/hermes/ （末尾带斜杠）或者完整的 http://go/hermes 。
- Firefox：在 about:config 里把 browser.fixup.domainwhitelist.go 设为 true；
  开了“仅 HTTPS 模式”的话，给 go 加一个例外。
最省事的办法是打开后加个书签。
```

### Phase C4. Windows

**SHOW TO HUMAN**

```text
在 Windows 电脑上：

一、用浏览器打开 https://pkgs.tailscale.com/stable/#windows ，下载 .exe，双击安装。

二、点任务栏右下角的 Tailscale 图标 > Log in，登录跟 Mac mini 同一个账号。

三、在 Edge 或 Chrome 地址栏输入 http://go/hermes （http:// 也要输），输入用户名和密码。
打开后加个书签，以后直接点书签。
```

### Phase C5. Language

The board has one language for all devices. It is set on the Mac mini. `zh` is Chinese, `en` is
English.

**AGENT runs** (to switch to English; use `--lang zh` to switch back). Takes about 1 minute. It
restarts the gateway.

```sh
cd ~/hermes-portal && ./install/install.sh --yes --only language --lang en
```

Success: `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes config get display.language`
prints `en`. The human reloads the page.

The voice page has its own language choice, saved per device.

**SHOW TO HUMAN**

```text
语音页的语言可以单独设置，只对这台设备生效：
打开语音页，进入设置，找到“语言 / Language”一项，选“中文”或“English”。
```

| If you see | Do this |
|---|---|
| The Webapp shows English after Phase 10 | Run Step 10.2. If it prints `zh`, ask the human to reload the page (on a phone: close the page and open it again). If it prints something else, run Step 10.1 again. |
| The phone cannot open `http://go/hermes` | 1. Ask: is the Tailscale switch on, and does the Tailscale app list the Mac mini? If not, the phone is signed in to a different account; sign out and sign in with the Mac's account. 2. Ask the human to open `BOARD_URL` instead. If that opens, golink is the problem: run Section 6, Step V1 and fix the `golink` lines. 3. If `BOARD_URL` does not open either, run Section 6, Step V1 on the Mac mini. |
| The phone opens the page but it is very slow | The phone and the Mac are not connected directly and the traffic goes through a relay outside mainland China. Tailscale has no relay in mainland China. On the same Wi-Fi as the Mac it is fast. Elsewhere, ask the human to switch between Wi-Fi and mobile data and try again. |
| The browser turns `go/hermes` into a search | Type `http://go/hermes` in full. |

## 6. Verification

**Step V1. AGENT runs.** The health check. It changes nothing. It sends one very small model
request. Takes 5 to 30 seconds.

```sh
~/hermes-portal/install/doctor.sh
```

Success: every line starts with `PASS`, the summary line says `0 failed`, and the exit code is 0.
After a complete install the summary is `38 passed, 0 failed, 0 warnings` (counted from the
checks in `install/doctor.sh`; it has not been observed on a fresh install).

This is real output from the owner's Mac on 2026-12-18, with the tailnet name replaced. On a new
install these lines differ: `router` says `mode: china`; `model route` names the provider's
model; `language` says `zh`; all six `link go/` lines say `PASS`.

```text
Hermes portal doctor / 体检   2026-12-18 17:58   HERMES_HOME=/Users/haoming/.hermes
 PASS  hermes version         Hermes Agent v0.22.6+432.g2dbeda8 (2026.9.24) · stable · local 2dbeda872f36 (pinned v0.22.6+432)
 PASS  gateway                running, Webapp on 127.0.0.1:9120 (Hermes 0.22.6)
 PASS  webapp sign-in         required / 需要登录
 PASS  plugin chat            linked, enabled, API mounted at /api/plugins/chat/
 PASS  plugin hub             linked, enabled (tool plugin, no API)
 PASS  plugin inbox           linked, enabled, API mounted at /api/plugins/inbox/
 PASS  plugin mission-control linked, enabled, API mounted at /api/plugins/mission-control/
 PASS  plugin phone           linked, enabled, API mounted at /api/plugins/phone/
 PASS  plugin reminders       linked, enabled, API mounted at /api/plugins/reminders/
 PASS  plugin studio          linked, enabled, API mounted at /api/plugins/studio/
 PASS  plugin workshop        linked, enabled, API mounted at /api/plugins/workshop/
 PASS  ui chat                symlink into the repo (webapp/plugin.js)
 PASS  ui inbox               symlink into the repo (webapp/plugin.js)
 PASS  ui mission-control     symlink into the repo (desktop/plugin.js)
 PASS  ui phone               symlink into the repo (webapp/plugin.js)
 PASS  ui reminders           symlink into the repo (webapp/plugin.js)
 PASS  ui studio              symlink into the repo (webapp/plugin.js)
 PASS  ui workshop            symlink into the repo (webapp/plugin.js)
 PASS  profile assistant      present
 PASS  profile phone-manager  present
 PASS  profile manager        present
 PASS  profile template-manager present
 PASS  profile template-worker present
 PASS  router                 LiteLLM up on 127.0.0.1:4820, mode: home
 PASS  router .env            mode 600
 PASS  model route            auto answered (model: gpt-6.2-sol)
 PASS  tailscale              up as <mac>.<tailnet>.ts.net
 PASS  tailscale serve        https://<mac>.<tailnet>.ts.net -> 127.0.0.1:9120 (tailnet only)
 PASS  webapp.public_url      https://<mac>.<tailnet>.ts.net
 PASS  golink service         launchd job io.github.haoming.golink running
 PASS  golink http            http://go/ answers
 PASS  link go/hermes         -> https://<mac>.<tailnet>.ts.net/
 WARN  link go/chat           is 'missing', expected https://<mac>.<tailnet>.ts.net/#/chat / 短链接没有指向这台机器 (install/install.sh --only golinks)
 WARN  link go/projects       is 'missing', expected https://<mac>.<tailnet>.ts.net/#/projects / 短链接没有指向这台机器 (install/install.sh --only golinks)
 PASS  link go/email          -> https://<mac>.<tailnet>.ts.net/#/email
 WARN  link go/reminders      is 'missing', expected https://<mac>.<tailnet>.ts.net/#/reminders / 短链接没有指向这台机器 (install/install.sh --only golinks)
 PASS  link go/voice          -> https://<mac>.<tailnet>.ts.net/dashboard-plugins/phone/app/index.html?talk=1
 PASS  language               display.language = en

35 passed, 0 failed, 3 warnings / 通过 35，失败 0，提醒 3
Open / 打开: https://<mac>.<tailnet>.ts.net  (phone and laptop must be signed in to the same Tailscale account / 手机和电脑要登录同一个 Tailscale 账号)
```

Every `FAIL` line ends with the fix in brackets. Use this table. After each fix, run Step V1
again.

| `FAIL` line starts with | Do this |
|---|---|
| `hermes` | Phase 4. |
| `gateway` | `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes gateway restart`, wait 10 seconds. If it fails again: `tail -30 ~/.hermes/logs/gateway.log`. |
| `plugin` or `ui` | Step 5.1, then `PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes gateway restart`. |
| `profile` | Step 8.1. |
| `router` | The rows for port 4820 in Phase 11. |
| `router .env` | Step 6.1. |
| `model route` | Step 11.3, and its table. |
| `tailscale` | Phase 13. |
| `tailscale serve` | Step 13.1 item 3, then Step 13.2. |
| `webapp.public_url` | Step 13.2. |
| `golink service` | Step 14.1. |
| `golink http` | Step 14.3 and its table. Also check Step 14.4: an expired key gives this failure. |
| `link go/` | Step 14.3. |

A `WARN` line does not make the check fail. A `WARN` line for `golink` that says `not installed`
means Phase 14 was never run on this Mac.

Then do these five end-to-end checks.

**Check E1. AGENT runs.** One chat turn of the `assistant` profile through the router. Takes 10
to 60 seconds.

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes -p assistant chat -Q -q "请用一句中文介绍你自己。"
```

Success: the output contains a sentence in Chinese. Failure: an error that names the model, a
key or a timeout; go to the table of Step 11.3.

Then ask the human to do the same in the browser.

**SHOW TO HUMAN**

```text
请在手机或电脑上打开 http://go/chat ，发一句话，比如“你好，你是谁？”。
助手在一分钟内用中文回答，就是成功。请告诉我它回了什么。
```

**Check E2. HUMAN, then AGENT.** Create a project.

**SHOW TO HUMAN**

```text
请打开 http://go/projects ，新建一个项目，名字随便起，比如“测试项目”。
建好后，项目应该出现在列表里，点进去能看到一个看板和一个跟经理对话的地方。请告诉我建好了没有。
```

AGENT runs, to confirm. Takes a few seconds.

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes kanban boards list
```

Success: the list has a row for the new project.

**Check E3. HUMAN, then AGENT.** Create a reminder.

**SHOW TO HUMAN**

```text
请打开 http://go/reminders ，新建一个提醒，比如“每天早上 8 点，告诉我今天的日期”。
保存后它应该出现在提醒列表里。请告诉我建好了没有。
```

AGENT runs, to confirm. Takes a few seconds.

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes cron list
```

Success: the list has the new job.

**Check E4. HUMAN.** Speak one sentence on the phone voice page. This needs a key for
`siliconflow` or `zhipu` (speech in and out). With only a `deepseek` key the voice page cannot
hear or speak; then tell the human that this is expected, and skip E4.

**SHOW TO HUMAN**

```text
请在手机上打开 http://go/voice （或者点主屏幕上的语音图标）。
允许使用麦克风，点一下屏幕，说一句话，比如“今天星期几？”。
成功的样子：屏幕上出现你说的话的文字，然后助手用语音回答。请告诉我结果。
（如果只买了 DeepSeek 的 key，语音用不了，这是正常的；再买一把硅基流动的 key 就可以。）
```

**Check E5. HUMAN.** Open a go-link from the phone.

**SHOW TO HUMAN**

```text
请在手机浏览器的地址栏里输入 http://go/hermes （http:// 也要输），回车。
成功的样子：地址栏变成 https://……ts.net 开头的长网址，页面是看板首页。请告诉我结果。
```

When V1 and E1 to E5 all succeed, the install is done. Tell the human `BOARD_URL` and the six
go-links.

## 7. Model routing

All commands in this section are run in `~/hermes-portal/litellm`. The data file is
`~/hermes-portal/litellm/catalog.toml`. The stored keys are in `~/hermes-portal/litellm/.env`;
never print that file.

Names the agents use: `auto` (the default; the router picks a small or a large model by how hard
the request is), `fast`, `vision`, `stt` (speech to text), `tts` (text to speech). In `china`
mode all of them map to the Chinese providers that have a key.

### 7.1 See the current state

**AGENT runs.**

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py list
```

The first line shows the mode and the primary provider, for example
`mode: china    primary (auto-cn): deepseek`. The table shows `set` for every provider that has a
key.

### 7.2 Add a provider

The human gets a key from the provider's website (the links are in
`~/hermes-portal/litellm/README.zh-CN.md`). Then the **HUMAN runs** this in the Terminal, with the
provider's name in place of `siliconflow`. It asks for the key with a hidden prompt, saves it,
checks the new configuration and restarts the router.

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py add siliconflow
```

Success: the output contains `saved ` and ends with `done. Try: uv run channels.py test siliconflow`.

### 7.3 Test

**AGENT runs.** One provider:

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py test siliconflow
```

Everything the router serves:

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py test
```

Success: every line starts with `ok`. A failing line starts with `ERROR` and ends with the
provider's own error text. Use the table of Step 11.3.

### 7.4 Switch mode, change the primary provider

**AGENT runs.** Modes: `china` (Chinese and local providers only; the normal mode here), `home`
(OpenAI and Anthropic; does not work from mainland China), `relay` (forwards to the owner's own
server; not for this install).

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py mode china
```

Success: the last line starts with `mode is now china; auto -> `.

When more than one Chinese provider has a key, choose which one answers `auto` (replace `zhipu`):

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py primary zhipu
```

Success: the last line is `primary is now zhipu`.

Restart the router without changing anything:

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py restart
```

Success: `proxy is up on port 4820`.

### 7.5 When the provider rejects a model id

The model ids in `catalog.toml` were copied from the providers' documentation on 2026-12-18.
They were never used with a real key. A provider may answer `404`, `model not found` or
`does not exist`. Then correct the id in the data file. Do these steps in order.

**Step M1. AGENT runs.** Show the provider's entry. Replace `deepseek` (two times) with the
provider's name.

```sh
cd ~/hermes-portal/litellm && sed -n '/^\[providers\.deepseek\]/,/^\[providers\.deepseek\.tiers\]/p' catalog.toml
```

Note three things from the output: the value of `key_env`, the value of `api_base`, and the ids
under `[providers.deepseek.models]`.

**Step M2. AGENT runs.** Ask the provider's own API which model ids exist. The command reads the
key from `.env` and hands it to `curl` through a pipe; the key is not printed and is not on the
command line. Replace `DEEPSEEK_API_KEY` with the `key_env` value and `https://api.deepseek.com`
with the `api_base` value. Keep `/models` at the end.

```sh
cd ~/hermes-portal/litellm && sed -n 's/^DEEPSEEK_API_KEY=//p' .env | tr -d "\"'" | awk '{printf "header = \"Authorization: Bearer %s\"\n", $0}' | curl -s -m 30 -K - https://api.deepseek.com/models
```

Success: JSON with a list named `data`; each entry has an `id`. Those are the real model ids.

The values for the providers this install can use (from `catalog.toml`):

| Provider | `key_env` | `api_base` |
|---|---|---|
| `deepseek` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com` |
| `siliconflow` | `SILICONFLOW_API_KEY` | `https://api.siliconflow.cn/v1` |
| `zhipu` | `ZAI_API_KEY` | `https://open.bigmodel.cn/api/paas/v4` |
| `bailian` | `DASHSCOPE_API_KEY` | `https://dashscope.aliyuncs.com/compatible-mode/v1` |
| `ark` | `ARK_API_KEY` | `https://ark.cn-beijing.volces.com/api/v3` |
| `minimax` | `MINIMAX_API_KEY` | `https://api.minimax.cn/v1` |
| `kimi` | `MOONSHOT_API_KEY` | `https://api.moonshot.cn/v1` |

| If you see | Do this |
|---|---|
| Empty output | The key is not in `.env` under that name. Run Step 7.1 and check that the provider shows `set`. |
| `401` or an authentication error | The key is wrong. Section 7.2. |
| `404` or HTML instead of JSON | This provider has no `/models` address at that base. Open the address in the `docs` line of Step M1 in a browser tool, or ask the human to open it, and read the model ids there. |

**Step M3. AGENT edits one file.** In `~/hermes-portal/litellm/catalog.toml`, in the table
`[providers.NAME.models]`, replace the rejected id with a real id from Step M2. Choose the id
whose name is closest to the old one (same family, same size word such as `flash`, `pro`,
`turbo`, `max`). The keys `fast`, `mid` and `strong` must all stay. If the old id is also listed
in `text_only` in `[providers.NAME]`, change it there too. Set `checked` to today's date in the
form `2026-12-31` (no quotes). Change nothing else.

**Step M4. AGENT runs.** Regenerate the two tracked files that are derived from the catalog.

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py sync
```

Success: it prints `wrote config.yaml` or `wrote .env.example`, or nothing when those files did
not need to change.

**Step M5. AGENT runs.** Make the live router use the new ids.

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py mode china
```

Success: the last line starts with `mode is now china; auto -> ` and names the new id.

**Step M6. AGENT runs.** Test (replace `deepseek`).

```sh
cd ~/hermes-portal/litellm && PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv run channels.py test deepseek
```

Success: every line starts with `ok`. If a line still says `ERROR`, repeat from Step M2 with
another id.

**Step M7. AGENT runs.** Record the correction in git, on this Mac only. Do not push.

```sh
cd ~/hermes-portal && git add litellm/catalog.toml litellm/config.yaml litellm/.env.example && git commit -m "Router: correct model ids after testing with a real key"
```

Success: git prints one line with the commit id and the message.

| If you see | Do this |
|---|---|
| `Please tell me who you are` | Git has no author name on this Mac. Ask the human for a name and an email address to record (they are not secrets). Run `git -C ~/hermes-portal config user.name "NAME"`, then `git -C ~/hermes-portal config user.email "EMAIL"`, then Step M7 again. |

**Step M8. AGENT runs.** Make a patch file for the owner.

```sh
cd ~/hermes-portal && git format-patch -1 -o ~/Desktop
```

**SHOW TO HUMAN**

```text
我改正了一个模型的名字（服务商实际用的名字和文档里写的不一样），现在可以用了。
桌面上多了一个以 0001- 开头、.patch 结尾的文件，麻烦发给仓库主人，这样他可以把这个修正合进去。
```

A local commit changes how updates work; see Section 8.

## 8. Updating later

Do this when the owner says there is a new version.

**Step U1. AGENT runs.** Pulls the new code, re-links plugins, adds new profiles and skills
(edited ones are kept), restarts the router when `litellm/` changed and the gateway when
`plugins/` changed, then runs the health check. It does not touch golink or the links. Takes 1
to 5 minutes.

```sh
~/hermes-portal/install/update.sh
```

Success: the health check at the end says `0 failed`.

To see what it would do first, without changing anything:

```sh
~/hermes-portal/install/update.sh --dry-run
```

| If you see | Do this |
|---|---|
| `fatal: Not possible to fast-forward`, or `Your local changes ... would be overwritten` | This Mac has its own commits or edits (for example from Section 7.5). Run `git -C ~/hermes-portal status` and `git -C ~/hermes-portal log --oneline -5`. If there are uncommitted edits, stop and ask the human. If there are only local commits, run `git -C ~/hermes-portal pull --rebase`, then `~/hermes-portal/install/update.sh --no-pull`. If the rebase reports a conflict, run `git -C ~/hermes-portal rebase --abort`, stop, and tell the human to ask the owner. |
| `git pull` times out | GitHub is slow. Run Step U1 again, up to 3 times. |
| The health check fails after an update | Use the table in Section 6. To go back to the code from before the update, see Section 9.2. |
| The owner says golink or the default links changed | Run Step 14.3. `update.sh` never does this by itself. |

Never run `hermes update`.

## 9. Uninstall and roll back

Ask the human before you run anything in this section. Everything here was read from the
installer scripts. None of it has been run as a complete uninstall.

### 9.1 Undo one stage

| Stage | What it created | Undo |
|---|---|---|
| `prereqs` | Homebrew in `/opt/homebrew`; `git`, `uv`, `node`; the Tailscale app; lines in `~/.zprofile` (`brew shellenv`, and with `--mirror cn` three `HOMEBREW_*` lines under the comment `# Homebrew mainland mirror`); with `--mirror cn` the npm registry setting | Usually keep these. To remove the mirror settings: delete those lines from `~/.zprofile`; `npm config delete registry` |
| `hermes` | `~/.hermes` (Hermes Agent, its Python, its tools), `~/.local/bin/hermes` | HUMAN runs `hermes uninstall` (it asks what to keep). Preview: `hermes uninstall --dry-run` |
| `plugins` | Symlinks `~/.hermes/plugins/NAME` and `~/.hermes/desktop-plugins/NAME` for the eight plugins; `~/.local/bin/hub`, `~/.local/bin/workshop`; entries in `plugins.enabled` | `hermes plugins disable NAME` for each of `chat hub inbox mission-control phone reminders studio workshop`; then remove the links (Step X4) |
| `router` | LiteLLM as a `uv` tool (`~/.local/bin/litellm`); `~/hermes-portal/litellm/.env`; `~/hermes-portal/litellm/var/`; `~/Library/LaunchAgents/io.github.<user>.hermes-litellm.plist` and its launchd job | Step X2 |
| `config` | Hermes settings `model.*`, `providers.autoroute.*`, `gateway.multiplex_profiles`, `webapp.enabled`; `LITELLM_MASTER_KEY` in `~/.hermes/.env`; the Webapp build; the launchd job `ai.hermes.gateway` | `hermes gateway uninstall` |
| `profiles` | `~/.hermes/portal-install/owner-name`; `~/.hermes/portal.yaml`; the profiles under `~/.hermes/profiles/`; `~/.hermes/memories`; a managed block in each `SOUL.md` | `hermes profile delete NAME` for each profile |
| `skills` | Folders under `~/.hermes/skills/`; `~/.hermes/portal-install/skills.manifest` | Delete the skill folder. Replaced versions are in `~/.hermes/backups/portal-install-DATE/skills/` |
| `language` | `display.language` in Hermes and every profile | Step 10.1 with the other language |
| `region` | `~/hermes-portal/litellm/var/state.json` and `var/config.yaml` | `uv run channels.py mode home` (Section 7.4) |
| `signin` | `dashboard.basic_auth.*` in `~/.hermes/config.yaml` | `hermes config unset dashboard.basic_auth` |
| `tailscale` | This Mac signed in to the tailnet; `tailscale serve` for port 9120; `webapp.public_url` | `tailscale serve reset` |
| `golinks` | Go (Homebrew) and its module cache in `~/go`; `~/.local/bin/golink`; `~/hermes-portal/golink/` (links, log, the node's key); `~/Library/LaunchAgents/io.github.<user>.golink.plist` and its launchd job; `~/.hermes/portal-install/golinks`; the machine `go` in the tailnet | Step X1 |
| `awake` | `pmset` power settings; the old values in `~/.hermes/portal-install/pmset-before.txt` | HUMAN runs `sudo pmset -a sleep 1 disksleep 10 autorestart 0` |

Anything a stage replaced was moved, not deleted, to `~/.hermes/backups/portal-install-DATE/`.

### 9.2 Roll back an update

**AGENT runs**, only right after a bad `update.sh`, and only after the human agrees. It puts the
code back to where it was before the last pull.

```sh
git -C ~/hermes-portal reset --hard ORIG_HEAD
```

Then re-link and restart without pulling:

```sh
~/hermes-portal/install/update.sh --no-pull
```

The router keeps its previous configuration in `~/hermes-portal/litellm/var/config.prev.yaml`.
To go back to a mode that worked, run the `mode` command of Section 7.4 again.

### 9.3 Remove everything

Run the steps in this order. Each is one command.

**Step X1. AGENT runs.** Stop golink and remove its files.

```sh
launchctl bootout gui/$(id -u)/io.github.$(id -un).golink
```

```sh
rm -f ~/Library/LaunchAgents/io.github.$(id -un).golink.plist ~/.local/bin/golink ~/.hermes/portal-install/golinks
```

This one deletes the links and the node's key. It cannot be undone:

```sh
rm -rf ~/hermes-portal/golink
```

**SHOW TO HUMAN**

```text
请打开 https://login.tailscale.com/admin/machines ，找到名字是 go 的机器，点 … > Remove 删除它。
```

**Step X2. AGENT runs.** Stop the router and remove it.

```sh
launchctl bootout gui/$(id -u)/io.github.$(id -un).hermes-litellm
```

```sh
rm -f ~/Library/LaunchAgents/io.github.$(id -un).hermes-litellm.plist
```

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" uv tool uninstall litellm
```

**Step X3. AGENT runs.** Stop serving the Webapp to the tailnet, and remove the gateway service.

```sh
tailscale serve reset
```

If that prints `command not found`, run
`/Applications/Tailscale.app/Contents/MacOS/Tailscale serve reset` instead.

```sh
PATH="/opt/homebrew/bin:$HOME/.local/bin:$PATH" hermes gateway uninstall
```

**Step X4. AGENT runs.** Remove the plugin links. They are symlinks; the repository is not
touched.

```sh
for n in chat hub inbox mission-control phone reminders studio workshop; do rm -f ~/.hermes/plugins/$n ~/.hermes/desktop-plugins/$n; done
```

```sh
rm -f ~/.local/bin/hub ~/.local/bin/workshop
```

**Step X5. HUMAN runs.** Remove Hermes itself. It asks whether to keep the data.

```sh
hermes uninstall
```

**Step X6. HUMAN runs.** Let the Mac sleep again. It asks for the Mac password.

```sh
sudo pmset -a sleep 1 disksleep 10 autorestart 0
```

**Step X7. AGENT runs**, last, and only when the human wants the code gone too. It also deletes
the stored model keys in `litellm/.env`.

```sh
rm -rf ~/hermes-portal
```

Homebrew, Go, `uv`, `node` and the Tailscale app stay installed. The human removes them when
they want to.

## 10. Known to be untested

Taken from the installer's own notes (`README.md`, section "What was tested, and what was not",
and `AGENTS.md`, "Known open items"). Nothing in this list has run on a real fresh Mac, and
nothing at all has run from inside mainland China. Expect the first failures here. When one
happens, fix the script under `install/` and re-run the stage; do not work around it by hand.

1. **Stage `prereqs` as a whole.** The Homebrew bootstrap, `brew install` of git, uv and node,
   the Tailscale cask. Only dry runs.
2. **The `cn` mirrors as a complete install.** Tsinghua Homebrew, Tsinghua PyPI, the Nanjing
   University Python builds, npmmirror. The two mainland sources for the Hermes code were
   fetched for real, from outside China.
3. **A Mac whose only Python is Apple's Python 3.9.** `channels.py` needs Python 3.11 or newer.
   It now says so in its header, so `uv` fetches a newer Python by itself; that fetch was not
   tested on a fresh Mac or through the mirror. Step 6.3 has the fix if it fails.
4. **Loading the router and the gateway as launchd services.** In the tests they were started
   by hand.
5. **Stage `region`.** `channels.py mode china` needs a Chinese provider key. No Chinese
   provider was ever called with a real key: the routes were checked only up to "authentication
   error from the right host". The model ids in `litellm/catalog.toml` come from provider
   documentation read on 2026-12-18. Section 7.5 is the procedure for a wrong id.
6. **Stage `tailscale`.** `tailscale up`, `tailscale serve --bg 9120`, enabling HTTPS for a new
   tailnet. Only dry runs.
7. **Stage `golinks` after the build.** Built for real through `goproxy.cn` with checksums from
   `sum.golang.google.cn` (from outside China), and the six links were created against a real
   golink in local dev mode. Not run for real: `brew install go`, loading the launchd job, the
   sign-in of the `go` node, opening `http://go/` through MagicDNS, the check for an existing
   machine named `go`, the key-expiry check (in particular how a machine with expiry disabled is
   reported). These ran only against stand-ins for `launchctl` and `tailscale`.
8. **Stage `awake`** and automatic login. Only dry runs.
9. **`install/update.sh`.** Only dry runs.
10. **Client devices.** The ways to get Tailscale in mainland China (Section 5) were checked
    from outside China on 2026-12-18. Typing go-links on a phone was not tried. Tailscale has no
    relay servers in mainland China; speed there is unknown.
11. **Voice in China.** The phone plugin's speech-to-text still calls Hermes's OpenAI backend
    directly (`plugins/phone/dashboard/plugin_api.py`, `STT_MODEL`). Moving it to the router's
    `stt` role is not done. Check E4 may fail even with a `siliconflow` or `zhipu` key; if it
    does, report it to the owner and do not try to fix it during the install.
12. **Section 9 (uninstall).** Read from the scripts, never executed as a whole.
    The command of Check E1 (`hermes -p assistant chat -Q -q ...`) was written from
    `hermes chat --help` and was not executed either.
13. **Computer use on a new Mac** (Step 15.4). Which program macOS names in the Accessibility
    and Screen Recording prompts is not documented in this repository.
