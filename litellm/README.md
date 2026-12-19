# Hermes model router

A LiteLLM proxy on `127.0.0.1:4820` that every Hermes profile and plugin calls as provider `custom:autoroute`. LiteLLM does the routing, retries and fallbacks; this folder only holds the provider catalog and a small CLI that turns it into LiteLLM's config.

| File | What it is |
|---|---|
| `catalog.toml` | Every provider: base URL, model ids per tier, key variable, source URL, date checked. The one file to edit. |
| `channels.py` | The CLI. Standard library only; run it with `uv run channels.py ...` from this folder. |
| `config.yaml` | Generated, tracked: home mode with only OpenAI and Anthropic. What runs when nothing else has been set up. |
| `var/config.yaml` | Generated, untracked: the config that is actually live on this machine (mode + the providers that have a key). |
| `.env` | Secrets, mode 600, never committed. `.env.example` lists every variable name. |
| `run.sh` | Launcher. The launchd job is rendered by `install/install.sh` from `install/templates/launchd/hermes-litellm.plist.template` as `io.github.<user>.hermes-litellm`; `channels.py` finds the job by the `run.sh` it starts, or by `HERMES_LITELLM_LABEL`. |
| `server/` | The two systemd user units that expose the San Francisco router to the tailnet. |

## The three commands

```sh
cd ~/hermes-portal/litellm
uv run channels.py add deepseek      # asks for the key with hidden input, writes .env, restarts
uv run channels.py test deepseek     # one tiny request per route: ok / error + latency
uv run channels.py mode china        # home | china | relay
```

`uv run channels.py list` shows the current mode, what `auto` maps to, and which providers have a key. `add` also reads the key from stdin (`uv run channels.py add deepseek < keyfile`), so a key never has to appear on a command line. `uv run channels.py primary zhipu` picks which Chinese provider backs the tiers. `uv run channels.py restart` restarts the proxy (launchd on macOS, `systemctl --user` on Linux).

Every change is rendered, loaded on spare port 4821 with the real launcher, and only then swapped in and restarted; a config that does not load never reaches the live proxy. The previous one is kept as `var/config.prev.yaml`.

## Names callers use

| Name | What answers |
|---|---|
| `auto` | Complexity router. Home/relay: OpenAI first, Claude as fallback. China: the primary Chinese provider. |
| `auto-claude` | Home/relay: Claude first. China: the primary provider's strongest model for every tier (there is no Claude in China, and profiles that ask for it want the strong model). |
| `auto-cn` | Complexity router over the primary Chinese/local provider, falling back to every other configured Chinese provider. Exists in every mode once one such provider has a key. |
| `fast` | Cheap, fast text model. |
| `vision` | Model that accepts images (screenshots, computer use). |
| `stt` / `tts` | Speech-to-text (`/v1/audio/transcriptions`) and text-to-speech (`/v1/audio/speech`). |

Roles are LiteLLM `model_group_alias` entries, so they follow the mode. In china mode the old hardcoded ids (`gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.2-astra`, `claude-*-5-5`) are aliased to the primary provider's model of the same class, so callers that have not moved to role names keep working.

## Modes

- **home**: today's behaviour. OpenAI and Anthropic are called directly.
- **china**: for a machine that cannot reach OpenAI or Anthropic. `auto` resolves to the primary Chinese (or local) provider, so no profile needs editing. Needs at least one provider added. OpenRouter is left out of this mode because it is not reliably reachable from the mainland.
- **relay**: for the owner's MacBook inside China. Routing still happens locally with the same tiers as home, but every OpenAI/Anthropic call (chat, TTS, STT) is forwarded over Tailscale to a second router that holds the real vendor keys (the owner's is in San Francisco). Its address has no default: set `RELAY_API_BASE` in `.env`, or `relay_api_base` in `~/.hermes/portal.yaml`. Needs Tailscale up; nothing else changes.

Relay authenticates with the server's `LITELLM_MASTER_KEY`. Today both machines have the same master key, and `run.sh` reuses the local one, so there is nothing to set. If the keys ever diverge, put the server's value in `RELAY_API_KEY` in `.env`. `RELAY_API_BASE` in `.env` wins over `relay_api_base` in `portal.yaml`.

Server side (already done): `server/hermes-litellm-tailnet.socket` listens on the Tailscale address only (put the server's own address in place of `TAILNET_IP` first) and `systemd-socket-proxyd` forwards to the loopback LiteLLM, which itself is unchanged. Install on a new server with:

```sh
cp server/hermes-litellm-tailnet.* ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now hermes-litellm-tailnet.socket
```

## Which provider for what

Prices are list prices per 1M tokens (input / output) read from the official pages on **2026-12-18**. Ids and prices move every few months; the source URL for each is in `catalog.toml`.

| Provider (`add` name) | Good for | Tiers (fast / mid / strong) | Price | Get a key |
|---|---|---|---|---|
| DeepSeek (`deepseek`) | Cheapest sensible default; `deepseek-flash` reads images | `deepseek-flash` / `deepseek-flash` / `deepseek-v4-pro` | ¥2 / ¥8 and ¥9 / ¥27 at peak, half off-peak | https://platform.deepseek.com/api_keys |
| SiliconFlow (`siliconflow`) | Speech (STT + TTS) and many open-weight models on one key | `zai-org/GLM-5.3-Flash` / `deepseek-ai/DeepSeek-V4.1-Flash` / `deepseek-ai/DeepSeek-V4-Pro`; STT `FunAudioLLM/SenseVoiceSmall`, TTS `FunAudioLLM/CosyVoice2-0.5B` | ¥0.8 / ¥2.8 up to ¥12 / ¥24; STT free; TTS ¥0.05 per 1k characters | https://cloud.siliconflow.cn/account/ak |
| Zhipu GLM (`zhipu`) | Strong vision flagship, plus STT and TTS | `glm-5.3-flash` / `glm-5.3` / `glm-5.4`; STT `glm-asr-2512`, TTS `glm-tts` | ¥0.8 / ¥2.8 and ¥8 / ¥28 | https://bigmodel.cn/usercenter/proj-mgmt/apikeys |
| Alibaba Bailian (`bailian`) | Qwen; every tier reads images | `qwen3.8-flash` / `qwen3.7-plus` / `qwen4-max` | ¥0.8 / ¥2.7, ¥2 / ¥8, ¥10 / ¥30 | https://bailian.console.aliyun.com/cn-beijing/model/settings/api-key |
| Volcengine Ark (`ark`) | Doubao; every tier reads images | `doubao-seed-2-1-lite-260915` / `doubao-seed-2-2-turbo-261215` / `doubao-seed-2-1-pro-260915` | ¥0.8 / ¥2.7, ¥3 / ¥15, ¥6 / ¥30 | https://ark.volcengine.com/region:cn-beijing/apikey |
| MiniMax (`minimax`) | TTS that accepts OpenAI voice names (`alloy`, `nova`, ...) | `MiniMax-M3.1-Flash` / `MiniMax-M4` / `MiniMax-M4`; TTS `speech-2.6-hd` | ¥1 / ¥4 and ¥5 / ¥20 | https://platform.minimax.cn/user-center/basic-information/interface-key |
| Kimi (`kimi`) | One flagship, expensive, no cheap tier | `kimi-k3.1-pro` for all | ¥13 / ¥68 | https://platform.kimi.com/console/api-keys |
| OpenRouter (`openrouter`) | Same Chinese models from outside China, one USD bill | `z-ai/glm-5.3-flash` / `deepseek/deepseek-v4.1-flash` / `qwen/qwen4-max` | $0.04 / $0.18 up to $1.43 / $4.28 | https://openrouter.ai/keys |
| Ollama (`ollama`) | Fully offline on the Mac itself | one tag for all tiers, default `qwen3.5:9b` (6.6 GB, text + image) | free | https://ollama.com/download then `ollama pull qwen3.5:9b` |
| Any OpenAI-compatible server (`local`) | LM Studio (`http://localhost:1234/v1`), vLLM (`http://localhost:8000/v1`) | whatever model id the server lists | free | none needed |

A sensible first setup for a machine in China is `deepseek` (text and screenshots) plus `siliconflow` (speech, and a second provider to fall back to).

Accounts on the Chinese consoles are topped up with Alipay or WeChat; Kimi and SiliconFlow state that real-name verification is required before topping up, the others did not say either way. The mainland and international sites of Kimi, MiniMax, Zhipu/Z.ai, Bailian and SiliconFlow are separate accounts with separate keys; the catalog defaults to the mainland endpoints, and the `*_API_BASE` variables in `.env.example` switch one to its international endpoint.

## Flat-rate plans

Each plan has its own key, and all but MiniMax a different base URL from pay-as-you-go, so each is its own channel. **Read the terms column first**: this router is a general agent backend, and most plans are sold for interactive use inside named coding tools.

| Plan (`add` name) | Price (2026-12-18) | Buy / key page | Terms that matter here |
|---|---|---|---|
| MiniMax M Plan (`minimax-plan`) | ¥49 / ¥119 / ¥469 a month | https://www.minimax.cn/m-plan, key at https://platform.minimax.cn/console/plan | Individual interactive use; any OpenAI-compatible tool, Hermes Agent named. The least restrictive. |
| Zhipu GLM Coding Plan (`zhipu-coding`) | Lite / Pro / Max, price on the purchase page | https://bigmodel.cn/glm-coding, key at https://bigmodel.cn/apikey/coding-plan-per | Only inside Zhipu's supported-tool list (Hermes Agent is listed). General API use from self-built apps, bots or backends is forbidden; so is forwarding or resale. |
| Volcengine Ark Coding Plan (`ark-coding`) | Lite / Pro, price on the purchase page | https://www.volcengine.com/activity/codingplan | Quota counts only in supported AI coding/agent tools (Hermes Agent is listed), "not for API calls"; other use may be treated as abuse. |
| Kimi Code (`kimi-coding`) | ¥99 / ¥199 / ¥699 / ¥1399 a month (Kimi membership) | https://www.kimi.com/membership/pricing, key at https://www.kimi.com/code/console | Personal interactive use only; scripted use, reverse-proxying the account for others and forged client identity are violations. |

Not wired, on purpose: Tencent Cloud Coding Plan, Baidu Qianfan Token Plan and iFlytek Astron Coding Plan all forbid API-style use in the same words as Alibaba. StepFun's Step Plan (¥99 / ¥199 / ¥399) states no such restriction and includes speech models, but its exact model ids were not confirmed, so it is not in the catalog yet.

`add` prints the plan's terms when a plan key is saved. A plan the owner uses alone, interactively, through Hermes is the case the tool lists have in mind; sharing one plan key between several people through this router is not.

## Known gaps

- **Speech in china mode** needs `siliconflow`, `zhipu` (STT + TTS) or `minimax` (TTS only). DeepSeek, Kimi, Bailian and Ark have no OpenAI-style audio endpoint that LiteLLM can call, so with only those keys `stt` and `tts` do not exist.
- **TTS voices are per provider.** MiniMax accepts the OpenAI names. SiliconFlow wants `FunAudioLLM/CosyVoice2-0.5B:anna` (alex, benjamin, charles, david, anna, bella, claire, diana). Zhipu wants `tongtong` and friends and returns wav/pcm, not mp3. A caller that sends `alloy` only works on OpenAI and MiniMax.
- **Zhipu STT** takes clips of at most 30 seconds.
- **Embeddings** (`text-embedding-3-small`, used by the memory plugin) have no role and no Chinese backing; switching embedding models would change vector dimensions.
- **Text-only strong models.** `deepseek-v4-pro` and `glm-5.3` cannot read images. `auto` handles this with LiteLLM's modality routing (image turns go to a tier that can), but calling those ids directly with an image fails.
- **Kimi** rejects public image URLs; send base64.
- **Ollama audio** (new in 0.40.8) is not wired: its TTS model lists no Chinese voice.
- Without keys, the Chinese routes were only checked for loading and for an authentication error from the right host. The first real key should be followed by `uv run channels.py test <provider>`.

## Changing the catalog

Edit `catalog.toml` (re-read the provider's `docs` URL first and update `checked`), then:

```sh
uv run channels.py sync        # regenerate config.yaml and .env.example
uv run channels.py mode home   # re-apply whichever mode this machine is in
```

Generation is deterministic: the same catalog, the same set of filled variables in `.env` and the same `var/state.json` always produce the same file. `uv run channels.py sync --check` fails if the tracked files are stale.
