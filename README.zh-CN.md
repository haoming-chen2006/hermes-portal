# Hermes 门户

English: [README.md](README.md)。第一次装、想照着一步步做的，直接看 [docs/friends-guide.zh-CN.md](docs/friends-guide.zh-CN.md)。

这是一套搭在 [Hermes Agent](https://github.com/NousResearch/hermes-agent) 上的个人助手工作台。家里放一台常开的 Mac 跑助手，你用手机或笔记本的浏览器访问它，走的是你自己的 Tailscale 私有网络，不暴露到公网。

浏览器里能看到这些页面：

| 页面 | 用途 |
|---|---|
| Chat（对话） | 一个带工具的助手：上网、读写文件、跑命令、定时任务、共享记忆 |
| Projects（项目看板） | 一个经理助手带一组执行助手，在看板上分工干活，你只跟经理说话 |
| Voice（语音） | 用手机跟助手说话 |
| Reminders（提醒） | 定时任务和它们的报告 |
| Studio、Workshop | 做网页、小应用和学习材料；给门户自己加新功能 |
| Email（邮件） | Gmail 分拣，需要 Google 账号，国内基本用不了，见“用不了的功能” |

底下是三样东西：固定在某一个提交上的 Hermes Agent；本仓库的八个插件，用软链接挂进 Hermes；一个跑在本机 `127.0.0.1:4820` 的 [LiteLLM](https://github.com/BerriAI/litellm) 模型路由。所有助手都只认一个叫 `auto` 的模型，真正由哪家模型回答由路由决定，换供应商只改 `litellm/` 一处。

## 需要准备什么

- 一台常开的 Apple 芯片 Mac（Mac mini 最合适），macOS 14 以上，留 6 GB 左右空间。
- 这台 Mac 的管理员账号。安装过程最多问两次开机密码：没装过 Homebrew 时一次，设置不休眠时一次。
- 一把模型 API key。国内买哪家、多少钱，见 [litellm/README.zh-CN.md](litellm/README.zh-CN.md)。
- 一个你自己的 Tailscale 账号，免费版就够。Tailscale 只能用第三方账号登录，可选的是微软、Apple、Google、GitHub（[官方说明](https://tailscale.com/kb/1013/sso-providers)），在国内用微软或 Apple 账号最省事。
- 本仓库的读权限。仓库是私有的，需要仓库主人把你加为协作者。

## 安装

1. 装苹果的命令行工具（里面有 `git`）。会弹一个窗口，点“安装”，等它装完。

   ```sh
   xcode-select --install
   ```

2. 下载代码。本文都用 `~/hermes-portal` 这个位置；插件会从自己所在的位置找到仓库，所以放在别的文件夹也可以（下面的命令换成你的路径）。

   ```sh
   git clone https://github.com/haoming-chen2006/hermes-portal.git ~/hermes-portal
   ```

3. 先演练一遍，只打印要做的事，什么都不改。

   ```sh
   cd ~/hermes-portal && ./install/install.sh --dry-run
   ```

4. 正式安装。

   ```sh
   cd ~/hermes-portal && ./install/install.sh
   ```

   它会依次问你：你买的是哪家模型的 key（key 在路由自己的提示里输入，不回显）；助手怎么称呼你；网页登录的用户名和密码（由 Hermes 自己提问，脚本看不到也不保存）；在浏览器里登录 Tailscale；设置不休眠时输一次开机密码。

5. 看最后几行。脚本结尾会做一次体检，并列出“还需要你动手的事”。逐条做完，再体检一次：

   ```sh
   ~/hermes-portal/install/doctor.sh
   ```

   全部 PASS 之后，它会打印访问地址，形如 `https://<这台Mac>.<你的tailnet>.ts.net`。

脚本可以随时重跑。每一步都先看当前状态，只改不一样的地方；要替换的东西一律挪到 `~/.hermes/backups/portal-install-<日期>/`，不会删除。

### 常用参数

```
--mirror cn|none|auto   软件源；auto（默认）先测 GitHub 通不通再决定
--lang zh|en            界面语言，默认 zh
--region china|home|relay   路由模式，默认 china
--owner-name 名字       助手对你的称呼（不给就问一次）
--workers N             通用执行助手的数量，默认 3
--only a,b / --skip a,b / --from 步骤    选择要跑的步骤
--dry-run               只打印，不执行
--yes                   全程不提问；需要你输入的步骤会跳过，并列在最后
--skip-browser          不下载 Hermes 自带的 Chromium（体积大，国内很慢）
--force-skills          覆盖你改过的技能（会留备份）
```

步骤顺序：`prereqs hermes plugins router config profiles skills language region signin tailscale awake doctor`。哪一步失败，脚本会说出步骤名，并给出用 `--from` 接着跑的命令。

### 每一步改了什么、怎么撤销

| 步骤 | 做了什么 | 撤销 |
|---|---|---|
| prereqs | 装 Homebrew、git、uv、node、Tailscale。`--mirror cn` 时往 `~/.zprofile` 写四行 `HOMEBREW_*` | 删掉那几行 |
| hermes | 用官方安装脚本把 Hermes 装到 `~/.hermes`，版本固定在提交 `2dbeda872f`（v0.22.6 之后第 432 个提交） | `hermes uninstall` |
| plugins | 把 `~/.hermes/plugins/<名字>` 和 `~/.hermes/desktop-plugins/<名字>` 链接到本仓库，并 `hermes plugins enable` | `hermes plugins disable <名字>`，再删链接 |
| router | `uv tool install 'litellm[proxy]==1.112.1'`；生成 `litellm/.env`（权限 600，含一把新的路由密钥）；在 `~/Library/LaunchAgents` 写一个开机自启任务 | `launchctl bootout gui/$(id -u)/io.github.$(id -un).hermes-litellm`，再删那个 plist（任务名里带的是你的 macOS 用户名） |
| config | 用 `hermes config set` 把模型指向本机路由、打开 Webapp；把 Hermes 网关装成登录后自启 | `hermes gateway uninstall` |
| profiles | 把你的称呼写进 `~/.hermes/portal.yaml`（文件已存在就不动），再用 `hermes profile create` 建 assistant、manager、phone-manager、template-manager、template-worker、team-worker-1..N、team-reviewer | `hermes profile delete <名字>` |
| skills | 把 `skills/` 装进 `~/.hermes/skills`；你改过的技能保留原样并提示 | 备份在 `~/.hermes/backups/` |
| language | 给默认档案和每个助手档案设 `display.language` | 用 `--lang en` 重跑 |
| region | 在 `litellm/` 里执行 `uv run channels.py mode china` | `uv run channels.py mode home` |
| signin | Hermes 问用户名和密码，把哈希存进 `~/.hermes/config.yaml` | `hermes config unset dashboard.basic_auth` |
| tailscale | `tailscale up`、`tailscale serve --bg 9120`，并设置 `webapp.public_url` | `tailscale serve reset` |
| awake | `sudo pmset -a sleep 0 disksleep 0 womp 1 autorestart 1 tcpkeepalive 1`，原来的设置存在 `~/.hermes/portal-install/pmset-before.txt` | `sudo pmset -a sleep 1 disksleep 10 autorestart 0`，或 `sudo pmset restoredefaults` |

已经装好门户的机器（包括仓库主人自己的 Mac）请优先用 `install/update.sh`，它会保留当前的语言和路由模式。直接跑 `install/install.sh` 会套用默认值，也就是中文界面和 `china` 模式。

Hermes 的版本是故意锁死的：插件是照着这个提交的插件接口和 Webapp 写的，仓库主人自己每天跑的也是它。装了门户的机器不要执行 `hermes update`；要更新就跑 `install/update.sh`，新的版本号会跟着仓库一起来。

## 国内的软件源

`--mirror auto` 会向 GitHub 发两个请求，有一个不通就切到 `cn`。`cn` 模式下：

- Homebrew 走清华镜像：安装脚本取自 `https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/install.git`，并设置 `HOMEBREW_BREW_GIT_REMOTE`、`HOMEBREW_API_DOMAIN`、`HOMEBREW_BOTTLE_DOMAIN`（[清华 Homebrew 帮助](https://mirrors.tuna.tsinghua.edu.cn/help/homebrew/)）。cask 没有镜像，Tailscale 客户端仍然从 `pkgs.tailscale.com` 下载。
- Python 包走 `https://pypi.tuna.tsinghua.edu.cn/simple`（`UV_DEFAULT_INDEX`），uv 下载的 Python 解释器走南京大学镜像（`UV_PYTHON_INSTALL_MIRROR`），变量说明见 [uv 文档](https://docs.astral.sh/uv/reference/environment/)。
- npm 包走 `https://registry.npmmirror.com`（[npmmirror](https://npmmirror.com/)）。
- Hermes 源码依次尝试 `https://gh-proxy.com/https://github.com/NousResearch/hermes-agent.git`、`https://gitcode.com/GitHub_Trending/he/hermes-agent.git`、GitHub。前两个是第三方服务，不是官方镜像（Hermes 官方没有国内镜像，官方的装法是 `curl -fsSL https://hermesagent.com/install.sh | bash`，见[安装文档](https://hermesagent.com/docs/getting-started/installation)）。脚本不信任它们：按完整的提交哈希去取，取回来的不是这个提交就换下一个。想用自己的源，设置 `HERMES_REPO_URL` 即可，它排在最前面。

本仓库是私有的，公共代理帮不上忙。从 GitHub 克隆太慢的话，请仓库主人发一个 `git bundle`，或者只为这一条命令开一下自己的代理。

## 手机和笔记本

要访问看板的每台设备，都装上 Tailscale、登录跟 Mac 同一个账号，然后用浏览器打开那个 `https://…ts.net` 地址。各平台在国内怎么装（2026-12-18 在境外核实，详细步骤见[朋友版指南](docs/friends-guide.zh-CN.md)）：

| 设备 | 可行 | 不可行 |
|---|---|---|
| Mac | 从 [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#macos) 下载独立版 `.pkg`，这也是官方推荐的版本（[说明](https://tailscale.com/kb/1065/macos-variants)） | 国区 Mac App Store 没有上架 |
| Windows | 从 [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#windows) 下载 `.exe` 或 `.msi` | |
| 安卓 | 从 [pkgs.tailscale.com/stable](https://pkgs.tailscale.com/stable/#android) 下载官方 APK（不会自动更新），或 [GitHub 发布页](https://github.com/tailscale/tailscale-android/releases)、F-Droid | Google Play 需要谷歌服务；华为、小米应用商店里没找到 |
| iPhone、iPad | 用非大陆区的 Apple ID（港区或美区）登录 App Store 下载，下载完可以换回来 | 国区 App Store 没有上架：苹果自己的查询接口对国区返回空（`https://itunes.apple.com/lookup?id=1470499037&country=cn`），换成 `hk`、`us` 就有。没有公开的 TestFlight |
| 鸿蒙 NEXT | 没有官方客户端，请换一台设备 | 纯血鸿蒙装不了安卓 APK，Tailscale 也没有出鸿蒙版（[issue 12728](https://github.com/tailscale/tailscale/issues/12728)） |

Tailscale 在大陆没有中继服务器，最近的在香港、东京、新加坡（[DERP 列表](https://login.tailscale.com/derpmap/default)）。手机和 Mac 在同一个 Wi-Fi 下，或者能直连时，这没有影响；直连不上时流量绕境外中继，看板会慢。国内用户的反馈是一般连得上、速度不稳定（[V2EX 讨论，2025-12-27](https://v2ex.com/t/1181562)），这只是个例；以上都没有在国内实测过。

把看板加到手机主屏幕后可以全屏打开：iPhone 用 Safari 的“分享 > 添加到主屏幕”，安卓用 Chrome 菜单里的“添加到主屏幕”。

## 切换语言

```sh
cd ~/hermes-portal && ./install/install.sh --only language --lang en
hermes gateway restart
```

换回中文用 `--lang zh`。Hermes 和所有插件都读 `display.language`。

## 更新

```sh
~/hermes-portal/install/update.sh
```

它会 `git pull --ff-only`，重新链接插件和界面，补上新的助手档案和技能（不覆盖你改过的），`litellm/` 有变化就重启路由，`plugins/` 有变化就重启网关，最后体检。

## 添加没有预装的助手

仓库主人自己还在用 `inbox`、`gworkspace`、`slides`、`paper`、`studyhelper` 这几个助手。它们没有预装，因为各自依赖私人的东西：Google 账号、私人笔记站、课程表。想自己加一个：

```sh
hermes profile create inbox --clone-from assistant --no-alias --description "邮件分拣"
micro ~/.hermes/profiles/inbox/SOUL.md
hermes gateway restart
```

`--clone-from assistant` 会把 assistant 的模型设置、路由密钥、语言和共享记忆说明一起带过来，新助手建好就能用；第二条命令用来写它的职责。依赖 Google 的助手要先配好 Hermes 的 Google Workspace 集成（`hermes -p inbox setup`），在国内连不上。

## 用不了的功能

换一台机器就用不了的：

- **邮件页和 Google 相关功能。** 邮件插件通过 Hermes 里配置的 Google 账号读 Gmail。仓库主人的账号不在你的机器上，也不该在。换成你自己的 Google 账号，也只有在境外才能用。
- **仓库主人的快捷链接和机器。** `go/…` 链接属于他自己的 tailnet，没有安装（`golink/` 目录没有动）。项目看板里的“机器”面板只显示当前这台 Mac；想加上自己的其他机器，写进 `~/.hermes/portal.yaml`。
- **提醒里的打电话、论文笔记、Discord 推送。** 分别依赖他的 Twilio 号码、私人笔记站和 Discord 机器人，对应的技能没有安装。提醒里选了“打电话”，报告里会写明没有拨出。
- **模型选择里的 Claude Max。** 项目看板里有一个“Claude Max 订阅”选项，用的是他本人的 Claude 登录。请选 `auto`。
- **两处还留着仓库主人的名字。** `hermes plugins list` 里插件作者一栏写的是“Haoming (Hermes)”，工具说明里有几个例子提到他的课程。问候语和助手对你的称呼都用 `~/.hermes/portal.yaml` 里的名字，这个文件由安装脚本生成，里面还可以写你的机器列表和语音词表（每一项的含义见 [install/templates/portal.yaml.example](install/templates/portal.yaml.example)；改完执行 `hermes gateway restart`）。还没改的地方列在 [install/PORTABILITY.md](install/PORTABILITY.md)。

在国内用不了的：

- **OpenAI 和 Anthropic 的线路。** `home` 模式两家都要，`china` 模式都不用。语音输入和朗读只有 [litellm/README.zh-CN.md](litellm/README.zh-CN.md) 里点名的几家支持；只填了 DeepSeek 的 key 就没有语音。
- **按意思搜索记忆。** 共享记忆的向量检索用的是 OpenAI 的模型，目前没有接国内替代。按关键词搜索不受影响。
- **画图和联网搜索工具。** Hermes 默认配置下依赖境外服务。在配好一个你那里连得上的服务之前，当它们不可用。
- **Hermes 自带的浏览器。** Chromium 体积大，又从境外下载；加 `--skip-browser` 跳过，助手照常工作。

## 出问题了

先跑 `~/hermes-portal/install/doctor.sh`。它逐项检查，失败的那一行后面写着修法。

| 现象 | 原因 | 处理 |
|---|---|---|
| `stage 'hermes' failed`，提示 no source could serve commit | GitHub 和两个代理都没取到 | 过一会儿再试，或 `HERMES_REPO_URL=<你信得过的镜像> ./install/install.sh --from hermes`。具体原因在脚本打印的 `fetch.err` 里 |
| 装 Homebrew 卡住不动 | 连不上 GitHub，又没走镜像 | `./install/install.sh --mirror cn` |
| `brew install --cask tailscale-app` 失败 | cask 没有镜像 | 去 pkgs.tailscale.com 下载 `.pkg` 双击安装，再 `./install/install.sh --only tailscale` |
| 装了 Tailscale 却找不到 `tailscale` 命令 | 客户端的命令行工具没装 | 菜单栏 Tailscale 图标 > Settings > CLI integration > Install Now（[说明](https://tailscale.com/kb/1080/cli)） |
| `tailscale serve` 失败 | tailnet 没开 HTTPS | [管理后台 > DNS](https://login.tailscale.com/admin/dns)：打开 MagicDNS，再在 HTTPS Certificates 里点 Enable HTTPS（[说明](https://tailscale.com/kb/1153/enabling-https)），然后 `./install/install.sh --only tailscale` |
| 体检 `model route FAIL` | 没填模型 key，或路由模式跟你的 key 对不上 | `cd ~/hermes-portal/litellm && uv run channels.py list`，接着 `add <供应商>`，再 `mode china` |
| 体检 `router FAIL` | 路由没在跑 | `tail -30 ~/hermes-portal/litellm/var/litellm.log`，然后 `cd ~/hermes-portal/litellm && uv run channels.py restart` |
| 体检 `gateway FAIL` | Hermes 网关没在跑 | `hermes gateway restart`；日志在 `~/.hermes/logs/gateway.log` 和 `gateway.error.log` |
| 浏览器打不开页面 | 手机没连上 tailnet，或 Mac 睡着了、没登录 | 打开手机上的 Tailscale 并连接；在 Mac 上跑 `doctor.sh` |
| 登录页说密码不对 | 密码输错了，脚本没法找回 | `hermes config unset dashboard.basic_auth`，再 `./install/install.sh --only signin` |
| 停电之后看板打不开 | Mac 自动开机了，但没人登录 | 打开自动登录（系统设置 > 用户与群组），前提是关闭 FileVault |
| 助手跑命令前总要停下来问 | Hermes 默认的审批模式是 `smart` | 这是安全的默认值。`scripts/allow-agent-commands.sh` 可以关掉审批，但它是为仓库主人的机器写的，用之前先读一遍 |

### 哪些实测过，哪些没有

2026-12-18 在仓库主人的 Mac 上，用一个隔离的家目录实际跑过的：按固定提交安装 Hermes；链接并启用全部八个插件；安装 LiteLLM、生成 `.env` 和 launchd plist；Hermes 的模型和 Webapp 配置；创建全部助手档案；安装技能（包括“保留你的修改”和“备份后更新”两条路）；语言设置；登录密码提示。还用这套新装的环境起了网关和路由，`doctor.sh` 确认每个插件都挂上了。通过两个国内源按固定提交克隆 Hermes，也实际跑过。

没有实际跑、只做过演练（dry-run）的：**prereqs**（那台机器上 Homebrew 等工具本来就有）、**`cn` 镜像下的完整安装**、**把路由和网关注册成 launchd 服务**（测试里是手动启动的）、**region**（`channels.py mode china` 需要一把国内的 key）、**tailscale**、**awake**、**update.sh**。全部测试都不是在国内做的。这些步骤要是出问题，`--dry-run --only <步骤>` 会打印它要执行的每条命令，可以照着手动执行。
