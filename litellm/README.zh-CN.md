# Hermes 模型路由（国内使用说明）

这台 Mac 上跑着一个 LiteLLM 代理（`127.0.0.1:4820`），Hermes 的所有对话、截图识别、语音都通过它去调模型。国内连不上 OpenAI 和 Claude，所以这里换成国内的模型服务，或者直接用本机的开源模型。你只需要做一件事：去买一个 key，粘进来。

## 只用记三条命令

先打开「终端」，进入目录：

```sh
cd ~/hermes-portal/litellm
```

**1. 填 key**（以 DeepSeek 为例）

```sh
uv run channels.py add deepseek
```

回车后会让你粘贴 key。粘贴时屏幕上什么都不显示，这是正常的，粘完直接回车。它会自己保存、检查配置、重启服务。

**2. 测试**

```sh
uv run channels.py test deepseek
```

每个模型发一句很短的话，显示 `ok` 就是通了；显示 `ERROR` 后面会带原因（最常见的是 key 填错了，或者账户里没充值）。

**3. 切换到国内模式**

```sh
uv run channels.py mode china
```

之后 Hermes 里原来的设置一个都不用改，`auto` 会自动用国内模型。想看现在是什么状态：

```sh
uv run channels.py list
```

## 买哪家

价格是 2026 年 12 月 18 日在各家官网查到的标价（每百万 token，输入 / 输出），之后可能调整，以官网为准。充值基本都支持支付宝或微信，部分平台（如 Kimi、硅基流动）充值前要先做实名认证。

| 服务（命令里的名字） | 适合什么 | 价格 | 在哪儿拿 key |
|---|---|---|---|
| DeepSeek（`deepseek`） | 首选。便宜、够聪明，`deepseek-flash` 能看图（截图识别用得上） | flash：¥2 / ¥8；v4-pro：¥9 / ¥27；工作日白天以外的时段半价 | https://platform.deepseek.com/api_keys |
| 硅基流动（`siliconflow`） | 语音：听写免费，朗读很便宜。一个 key 还能用很多开源模型，适合当备用 | 聊天模型 ¥0.8 / ¥2.8 起；语音识别免费；语音合成每千字符 ¥0.05 | https://cloud.siliconflow.cn/account/ak |
| 智谱 GLM（`zhipu`） | 旗舰 `glm-5.4` 看图能力强，也带语音识别和朗读 | flash：¥0.8 / ¥2.8；glm-5.4：¥8 / ¥28 | https://bigmodel.cn/usercenter/proj-mgmt/apikeys |
| 阿里云百炼（`bailian`） | 通义千问，三档都能看图 | ¥0.8 / ¥2.7 到 ¥10 / ¥30 | https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key |
| 火山方舟（`ark`） | 豆包，三档都能看图。模型要先在控制台点一下「开通」 | ¥0.8 / ¥2.7 到 ¥6 / ¥30 | https://ark.volcengine.com/region:cn-beijing/apikey |
| MiniMax（`minimax`） | 朗读效果好，声音名字和 OpenAI 的通用 | ¥1 / ¥4 和 ¥5 / ¥20 | https://platform.minimax.cn/user-center/basic-information/interface-key |
| Kimi（`kimi`） | 只有一个旗舰模型，贵，不建议当主力 | ¥13 / ¥68 | https://platform.kimi.com/console/api-keys |
| 本机 Ollama（`ollama`） | 完全离线、不花钱，但比云端模型弱不少 | 免费 | 见下面「不想花钱」 |

**最省事的搭配：DeepSeek + 硅基流动。** 前者负责聊天和看图，后者负责语音，同时互为备用——一家出问题时会自动换另一家。两家各充几十块钱能用很久。

填了不止一家以后，可以指定谁当主力：

```sh
uv run channels.py primary zhipu
```

## 包月套餐要不要买

几家都有「Coding Plan」之类的包月套餐，看着划算，但**大多数只允许在指定的编程工具里用**，条款里写明不能当普通 API 接到自己的程序上。Hermes 是个通用助手，不完全算在里面，买之前请看清楚：

| 套餐（命令里的名字） | 价格 | 购买 / 取 key | 限制 |
|---|---|---|---|
| MiniMax M Plan（`minimax-plan`） | ¥49 / ¥119 / ¥469 每月 | https://www.minimax.cn/m-plan ，key 在 https://platform.minimax.cn/console/plan | 面向个人交互式使用，官方点名支持 Hermes Agent。限制最少，想包月首选这个 |
| 智谱 GLM Coding Plan（`zhipu-coding`） | Lite / Pro / Max，价格见购买页 | https://bigmodel.cn/glm-coding ，key 在 https://bigmodel.cn/apikey/coding-plan-per | 只能在官方支持的工具里用（列表里有 Hermes Agent）；禁止接到自建应用、机器人、后台，禁止转发转售，多次违规会封号 |
| 火山方舟 Coding Plan（`ark-coding`） | Lite / Pro，价格见购买页 | https://www.volcengine.com/activity/codingplan | 额度只在支持的 AI 编程 / 智能体工具里生效（列表里有 Hermes Agent），「不可用于 API 调用」，否则可能被判定滥用 |
| Kimi Code（`kimi-coding`） | Kimi 会员 Plus ¥99 起 | https://www.kimi.com/membership/pricing ，key 在 https://www.kimi.com/code/console | 仅限个人交互式使用；脚本批量调用、把账号转给别人用都算违规 |

腾讯云、百度千帆、讯飞的同类套餐限制和阿里一样严，这里没有接入。

套餐的 key 和按量付费的 key 是两套，不能混用。填套餐 key 时命令会把限制条款再显示一遍。一个套餐 key 只给自己用，不要几个人共用。

## 不想花钱：用本机模型

Mac mini 上已经可以装 Ollama（https://ollama.com/download ）。装好后：

```sh
ollama pull qwen3.5:9b
uv run channels.py add ollama
```

`add` 时会问地址和模型名，两次都直接回车用默认值即可。`qwen3.5:9b` 下载约 6.6 GB，16 GB 内存的机器能跑，能看图。32 GB 内存可以换成更强的 `qwen3.8:27b`（约 18 GB）。国内直接下载模型可能很慢。

本机模型和云端的可以同时配：云端当主力，断网时自动退回本机。

## 目前做不到的事

- **语音**只有硅基流动、智谱（听写 + 朗读）和 MiniMax（只有朗读）支持。只填了 DeepSeek 的话，语音输入和朗读用不了。
- **朗读的声音名字**各家不一样：MiniMax 可以直接用 `alloy` 这类名字；硅基流动要写成 `FunAudioLLM/CosyVoice2-0.5B:anna`；智谱用 `tongtong` 等，而且只出 wav 不出 mp3。
- 智谱的语音识别一次最多 30 秒。
- **长期记忆的向量检索**（embedding）目前没有国内替代，国内模式下这部分不可用。
- `deepseek-v4-pro` 和 `glm-5.3` 不能看图。用 `auto` 时带图的请求会自动换到能看图的模型，不用管。
- OpenRouter 在国内通常连不上，国内模式不会用它。

## 出问题了

```sh
uv run channels.py list       # 现在是什么模式、哪些 key 填了
uv run channels.py test       # 全部测一遍
uv run channels.py restart    # 重启服务
```

- `Authentication` / `invalid` / `令牌` 字样：key 不对，重新 `add` 一次即可覆盖。
- `余额` / `balance` / `quota`：账户没钱了，去官网充值。
- 智谱、Kimi、MiniMax、百炼、硅基流动都分国内站和国际站，两边账号和 key 不通用。这里默认连国内站，请在上面表格里的网址注册。
- 想回到原来的状态：`uv run channels.py mode home`（需要能连上 OpenAI，国内不行）。

日志在 `~/hermes-portal/litellm/var/litellm.log`。
