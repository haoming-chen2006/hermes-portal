# 在自己的 Mac mini 上装一套 Hermes 门户

这份指南写给第一次接触这套东西的朋友。照着做，大约一小时后，你会有一台放在家里的 Mac mini，上面住着几个 AI 助手；你用手机或笔记本的浏览器打开一个网址，就能跟它们说话、派活、看进度。

全程只需要会复制粘贴。每条命令都可以整行复制，粘到“终端”里按回车。

技术细节（每一步改了什么、怎么撤销）在 [README.zh-CN.md](../README.zh-CN.md)。

如果是让一个 AI 助手替你装，让它打开 [INSTALL-RUNBOOK.md](INSTALL-RUNBOOK.md) 照着做；那份文档里要你本人动手的地方都有中文提示，内容跟这份指南一致。

## 这是什么

一台常开的 Mac 上跑着 Hermes Agent 和几个网页：

- **对话**：一个能上网、读写文件、跑命令、定闹钟的助手。
- **项目看板**：你把一件事交给“经理”，它拆成任务分给几个执行助手，你在看板上看进度，最后收到结果。
- **语音**：对着手机说话。
- **提醒**：定时任务，比如每天早上八点给你一份简报。
- **Studio 和 Workshop**：做网页、小工具、学习材料。

这些页面只在你自己的私有网络里能打开。这个私有网络用 Tailscale 搭，它把你的手机、笔记本和这台 Mac 连成一个小局域网，外人进不来，你也不用在路由器上做任何设置。

助手本身不带“大脑”，要接一家模型服务。你需要买一把 key（一串密码一样的字符），按用量付费。

## 开始之前要准备的

| 要准备的 | 说明 |
|---|---|
| 一台 Apple 芯片的 Mac | Mac mini 最合适。要一直开着、插着网线或连着 Wi-Fi |
| 这台 Mac 的开机密码 | 安装时最多输两次 |
| 一把模型 key | 买哪家、怎么买、多少钱，看 [模型路由说明](../litellm/README.zh-CN.md)。拿不定主意就先买 DeepSeek，充十块钱够用很久 |
| 一个微软账号或 Apple 账号 | 用来登录 Tailscale。Tailscale 不能用手机号或邮箱直接注册，只能用微软、Apple、Google、GitHub 这几种账号登录（[官方说明](https://tailscale.com/kb/1013/sso-providers)），国内用前两种 |
| GitHub 账号 | 代码仓库是私有的，把你的 GitHub 用户名发给仓库主人，等他把你加进去 |

关于 Tailscale 再说两句实话。它是一家境外公司的服务，在国内没有服务器，目前没有被整体屏蔽，多数人反映能正常连上，但速度看运气（[V2EX 上的讨论](https://v2ex.com/t/1181562)）。这份指南的作者没有在国内实测过。如果你那里实在连不上，看文末“Tailscale 用不了怎么办”。

## 第一步：打开终端，装命令行工具

按 `Command + 空格`，输入“终端”，回车。会出现一个可以打字的窗口。

粘贴这一行，回车：

```sh
xcode-select --install
```

会弹出一个窗口，点“安装”，同意协议，等它下载装完（几分钟到十几分钟）。如果提示“已经安装”，直接进下一步。

## 第二步：下载代码

```sh
git clone https://github.com/haoming-chen2006/hermes-portal.git ~/hermes-portal
```

它会问你 GitHub 的用户名和密码。这里的“密码”不是登录密码，而是一个访问令牌：在 GitHub 网页右上角头像 > Settings > Developer settings > Personal access tokens > Fine-grained tokens 里新建一个，只勾这个仓库的 Contents 只读权限，把生成的那串字符粘进去（粘贴时不显示，正常）。

如果一直卡着不动，说明你那里连 GitHub 不顺。可以多试几次，或者请仓库主人直接把代码打包发给你。

## 第三步：先演练一遍

```sh
cd ~/hermes-portal && ./install/install.sh --dry-run
```

这一步什么都不会改，只是把接下来要做的事一条条打印出来，带 `[dry-run]` 的就是它将来要执行的命令。扫一眼，没有红色的 ✗ 就可以继续。

## 第四步：正式安装

```sh
cd ~/hermes-portal && ./install/install.sh
```

脚本会自己判断要不要用国内镜像。整个过程二十到四十分钟，大部分时间在下载。中间会停下来问你几次：

1. **开机密码**（如果这台 Mac 没装过 Homebrew）。输入时不显示，输完回车。
2. **你买的是哪家的 key**。输入供应商的名字，比如 `deepseek`，回车，然后粘贴 key，回车。粘贴时屏幕上什么都不显示，这是正常的。填完一家后它会再问一次，没有别的 key 就直接回车。
3. **助手怎么称呼你**。输入你的名字或昵称。
4. **网页登录的用户名和密码**。先问登录方式，输入 `1` 回车；再输入用户名，回车；输入密码，回车；再输一次密码，回车。这是以后在手机上打开看板时要输的，自己定一个记得住的。这个密码只有 Hermes 知道，安装脚本不经手。
5. **登录 Tailscale**。浏览器会自动打开一个登录页，选 Microsoft 或 Apple，用你自己的账号登录，点 Connect。
6. **把 go 节点加进 Tailscale**。脚本先花几分钟编译一个叫 golink 的小程序，然后浏览器会再打开一个 Tailscale 的页面：用同一个账号登录，点 Connect。这一步是为了以后能用 `http://go/hermes` 这样的短网址打开看板。脚本会等你点完（最多十分钟）。
7. **开机密码**（设置不休眠）。脚本会先告诉你它要改什么、怎么改回去。

如果中途某一步失败了，脚本会停下来，告诉你是哪一步，并给你一条“从这一步接着跑”的命令。解决问题之后粘贴那条命令就行，前面做过的不会重做。

## 第五步：做完“还需要你动手的事”

脚本最后会列一个清单，标题是“还需要你动手的事 / Still needs you”。常见的有这几条：

**在 Tailscale 后台打开 HTTPS。** 用浏览器打开 <https://login.tailscale.com/admin/dns>，往下找到 MagicDNS，打开；再往下找到 HTTPS Certificates，点 Enable HTTPS（[官方说明](https://tailscale.com/kb/1153/enabling-https)）。然后回到终端：

```sh
cd ~/hermes-portal && ./install/install.sh --only tailscale
```

**关掉密钥过期。** Tailscale 默认每 180 天要重新登录一次（[官方说明](https://tailscale.com/kb/1028/key-expiry)），到期那天看板和短链接会突然打不开。用浏览器打开 <https://login.tailscale.com/admin/machines>，列表里会有这台 Mac 和一台叫 `go` 的机器，分别点右边的 `...`，选 Disable key expiry。

**脚本说 `go` 节点还没登录。** 清单里如果有一条带 `https://login.tailscale.com/a/...` 的链接：打开它，用同一个账号登录，点 Connect，然后回到终端：

```sh
cd ~/hermes-portal && ./install/install.sh --only golinks
```

**打开自动登录。** 系统设置 > 用户与群组 > “自动以此身份登录”选你自己。助手是在你登录之后才启动的，不开这个的话，停电重启后看板就一直打不开，直到有人去登录。如果这一项是灰的，先在“隐私与安全性”里关掉 FileVault。

**装 Tailscale 的命令行工具。** 如果脚本说找不到 `tailscale` 命令：点屏幕右上角菜单栏里的 Tailscale 图标 > Settings > CLI integration > Install Now（[官方说明](https://tailscale.com/kb/1080/cli)），再跑上面那条 `--only tailscale`。

全部做完后体检一次：

```sh
~/hermes-portal/install/doctor.sh
```

每一行前面都是 PASS 就成了。最后一行会给你一个网址，形如 `https://mac-mini.xxxx.ts.net`，把它记下来。不想记也行：连着 Tailscale 的设备上，`http://go/hermes` 打开的是同一个页面。

## 第六步：让手机和笔记本连进来

每台要用的设备都做两件事：装 Tailscale，登录**跟 Mac 同一个账号**。然后用浏览器打开 `http://go/hermes`（或者上一步记下的那个长网址），输入第四步定的用户名和密码。

输入短网址时注意两点。第一，要把 `http://` 一起输进去；只输 `go/hermes`，浏览器多半会把它当成搜索词（Safari 一直如此，Chrome 用过几次后才认得，见 golink 的 [9 号 issue](https://github.com/tailscale/golink/issues/9)）。嫌麻烦的话，在末尾加个斜杠 `go/hermes/` 也行。第二，设备上的 Tailscale 必须是连接状态，`go` 这个名字只在你的私有网络里存在。手机上没有实测过，打开一次后加到主屏幕（第七步），以后就不用再输了。

### iPhone、iPad

国区 App Store 里搜不到 Tailscale，它没有在大陆上架。这一点可以自己验证：苹果的查询接口对国区返回空结果（<https://itunes.apple.com/lookup?id=1470499037&country=cn>），把末尾的 `cn` 换成 `hk` 就能查到。

办法是用一个非大陆区的 Apple ID 下载：

1. 准备一个港区或美区的 Apple ID（自己注册一个，或者借用信得过的人的）。
2. 打开 App Store，点右上角头像，拉到最下面“退出登录”。注意是在 App Store 里退出，不要去“设置”里退出 iCloud。
3. 用那个港区或美区的账号登录，搜索 Tailscale，下载。
4. 下载完，再退出，换回你自己的账号。已经装好的应用不会消失，只是以后更新它时要再换一次账号。

Tailscale 没有公开的 TestFlight，也没有别的官方渠道。网上的“企业签名版”来路不明，不要装。

### 安卓

到官方下载页 <https://pkgs.tailscale.com/stable/#android> 下载 APK，允许浏览器“安装未知应用”，装上即可。这样装的版本不会自动更新，隔几个月回来下一次新的。也可以从 [GitHub 发布页](https://github.com/tailscale/tailscale-android/releases)或 F-Droid 装。华为、小米的应用商店里没有。

**纯血鸿蒙（HarmonyOS NEXT）** 装不了安卓应用，Tailscale 也没有出鸿蒙版（[官方仓库里的相关请求](https://github.com/tailscale/tailscale/issues/12728)还没有结果）。目前只能换一台设备访问。

### Mac 笔记本

到 <https://pkgs.tailscale.com/stable/#macos> 下载 `.pkg`，双击安装。国区 Mac App Store 里同样没有；官方本来也推荐用这个独立安装包（[说明](https://tailscale.com/kb/1065/macos-variants)）。

### Windows

到 <https://pkgs.tailscale.com/stable/#windows> 下载 `.exe`，双击安装。

### 登录时注意

每台设备登录时选的方式和账号都要跟 Mac 上一样。比如 Mac 上用的是微软账号，手机上也选 Microsoft、输同一个邮箱。选错了会进到另一个空的网络里，自然打不开看板。

## 第七步：加到手机主屏幕

加到主屏幕之后，它会像一个 App 一样全屏打开。

- **iPhone**：用 Safari 打开看板网址，点底部的“分享”按钮，选“添加到主屏幕”。
- **安卓**：用 Chrome 打开，点右上角三个点，选“添加到主屏幕”。

语音页也可以单独加一个图标：用同样的办法打开 `http://go/voice` 再加到主屏幕，点开就能直接说话。（语音需要硅基流动或智谱的 key，见文末“这些功能你用不了”。）

每次打开前，确认手机上的 Tailscale 是连接状态。

## 日常使用

**换界面语言。** 默认是中文。换成英文：

```sh
cd ~/hermes-portal && ./install/install.sh --only language --lang en
hermes gateway restart
```

换回中文把 `en` 改成 `zh`。

**换模型、加 key、查余额用了多少。** 都在 [模型路由说明](../litellm/README.zh-CN.md)里，常用的就三条命令。

**更新。** 仓库主人说有新版本的时候：

```sh
~/hermes-portal/install/update.sh
```

它会拉取新代码，重新接好插件，需要重启的自己重启，最后体检一遍。你自己改过的技能和助手设定不会被覆盖。

**不要执行 `hermes update`。** Hermes 的版本是故意固定的，插件只保证在这个版本上正常。自己升级 Hermes 很可能把页面弄坏。

## 出问题了

先体检，它会告诉你哪一项不对，以及怎么修：

```sh
~/hermes-portal/install/doctor.sh
```

| 现象 | 多半是因为 | 怎么办 |
|---|---|---|
| 手机上网址打不开 | 手机的 Tailscale 没连上，或者登录的不是同一个账号 | 打开手机上的 Tailscale，看开关是不是开着、列表里有没有那台 Mac |
| 输入 `go/hermes` 跳到了搜索页 | 浏览器把它当成了搜索词 | 输入完整的 `http://go/hermes`，或者 `go/hermes/` |
| 长网址能打开，`http://go/hermes` 打不开 | `go` 那台机器的登录过期了，或者短链接服务没在运行 | 在 Mac 上跑体检，看 `golink` 开头的几行；然后 `cd ~/hermes-portal && ./install/install.sh --only golinks` |
| 手机上能打开，但特别慢 | 手机和 Mac 没能直连，流量绕了境外的中继 | 在家里连同一个 Wi-Fi 会快很多；在外面时换个网络试试（比如从 Wi-Fi 换成流量） |
| 能打开，助手不回话 | 模型 key 没填、填错、欠费 | `cd ~/hermes-portal/litellm && uv run channels.py test` |
| 体检里 `model route` 是 FAIL | 同上，或者路由模式不对 | `cd ~/hermes-portal/litellm && uv run channels.py list` 看现在的模式和哪些 key 填了；然后 `uv run channels.py mode china` |
| 体检里 `router` 是 FAIL | 模型路由没在运行 | `cd ~/hermes-portal/litellm && uv run channels.py restart` |
| 体检里 `gateway` 是 FAIL | Hermes 没在运行 | `hermes gateway restart` |
| 体检里 `tailscale serve` 是 FAIL | 没在 Tailscale 后台打开 HTTPS | 做第五步的第一条 |
| 忘了网页登录密码 | 密码找不回，只能重设 | `hermes config unset dashboard.basic_auth`，然后 `cd ~/hermes-portal && ./install/install.sh --only signin` |
| 停电之后打不开了 | Mac 开机了但没人登录 | 去 Mac 上登录一次，然后打开自动登录（第五步） |
| 安装时装 Homebrew 卡住 | 网络连 GitHub 不顺，而脚本没判断出来 | 按 `Control + C` 中断，改用 `./install/install.sh --mirror cn` |
| 安装时 Tailscale 没装上 | 这个包没有国内镜像 | 手动去 <https://pkgs.tailscale.com/stable/#macos> 下载安装，再 `./install/install.sh --only tailscale` |
| 安装时提示 no source could serve commit | 几个源都没连上 | 过一会儿重跑：`./install/install.sh --from hermes` |
| 助手每跑一条命令都停下来等你点同意 | 这是默认的安全设置 | 正常现象。觉得太烦再问仓库主人怎么调 |

需要说明的是：安装脚本的主体（装 Hermes、接插件、装模型路由、建助手、装技能、设语言、设登录密码）都在一个隔离环境里实际跑通过；但下面这几步只做过演练，没有真正执行过：**装 Homebrew 等基础工具、国内镜像下的完整安装、把服务注册成开机自启、切到国内路由模式、Tailscale 的登录和转发、go 短链接节点的登录和启动（编译和建链接实际跑过）、不休眠设置、更新脚本**。而且所有测试都是在境外做的。所以你很可能是第一个在国内完整走一遍的人。哪一步卡住了，把终端里最后二三十行截图发给仓库主人；也可以用 `./install/install.sh --dry-run --only <步骤名>` 看那一步到底要执行哪些命令。

## 这些功能你用不了

提前说清楚，免得以为是自己装坏了。

**因为不是仓库主人本人：**

- **邮件页。** 它读的是 Gmail，需要在 Hermes 里登录 Google 账号。页面在，但打开会报错。
- **“机器”面板。** 项目看板里有一栏显示电脑的状态，在你这里只有当前这台 Mac。以后有了第二台常开的机器，可以写进 `~/.hermes/portal.yaml`。
- **仓库主人自己的 `go/` 短链接。** 你有自己的一套（`go/hermes`、`go/chat`、`go/projects`、`go/reminders`、`go/voice`、`go/email`），他另外加的那些是他自己网络里的，你这里没有。想加自己的，打开 `http://go/`。
- **提醒里的“打电话通知”。** 需要他的电话服务账号。你选了也不会真的打，报告里会写明没有拨出。
- **Discord 推送、论文笔记。** 依赖他自己的 Discord 机器人和私人网站。
- **模型列表里的“Claude Max 订阅”。** 那是他本人的 Claude 账号。请一直选 `auto`。
- **称呼。** 问候语和助手对你的称呼，用的是安装时你输入的名字，存在 `~/.hermes/portal.yaml` 里；想改就改这个文件里的 `owner_name`，然后执行 `hermes gateway restart`。只有 `hermes plugins list` 的“作者”一栏还写着仓库主人的名字，不影响使用。

**因为在国内：**

- **OpenAI 和 Claude 的模型。** 连不上，所以路由默认设成“国内模式”，用你买的国内模型。
- **语音。** 只有硅基流动、智谱（能听能说）和 MiniMax（只能说）支持。只买了 DeepSeek 的话，语音页用不了，其余页面正常。
- **“按意思”搜索过去的对话。** 这个功能目前只接了 OpenAI，国内不可用。按关键词搜索正常。
- **画图、联网搜索。** 默认依赖境外服务，当它们不可用。
- **助手自己操作浏览器。** 需要下载一个很大的 Chromium，国内很慢。安装时加 `--skip-browser` 可以跳过，以后网络好的时候再补。

## Tailscale 用不了怎么办

先确认是不是真的用不了。在 Mac 的终端里：

```sh
tailscale status
```

能列出你的设备，就说明连上了，只是可能慢。

如果确实连不上，或者慢到没法用，有这几条路，从易到难：

1. **只在家里用。** 手机和 Mac 连同一个 Wi-Fi 时，Tailscale 走局域网直连，不经过境外。
2. **自建 Headscale。** 这是 Tailscale 控制服务器的开源实现，客户端还是用 Tailscale 的。需要一台国内的云服务器和一个域名，属于进阶玩法，可以请仓库主人帮忙。
3. **换别的组网工具**（ZeroTier、EasyTier、蒲公英等）。能把设备连起来，但没有 Tailscale 那种一条命令就有 HTTPS 网址的功能，需要另外配置，这份指南不覆盖。

另外提醒一句：Tailscale 这类工具在国内的定位比较模糊。2017 年工信部有过一份清理规范跨境网络通道的通知（[相关报道](https://tech.ifeng.com/c/7eX0ifbe679)）。这里的用法是把自己的几台设备连在一起访问自己家里的电脑，不是用来访问境外网站；怎么判断、用不用，由你自己决定。
