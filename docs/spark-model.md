# Spark model (lane 3): `spark-deepseek`

## What the portal should request

| Field | Value |
|---|---|
| Portal model id | `spark-deepseek` |
| Hermes provider | `spark-deepseek` (named custom provider in `~/.hermes/config.yaml` → `providers:`) |
| Hermes model id | `deepseek-r1-tools:32b` |
| Endpoint on the Mac | `http://127.0.0.1:11435/v1` (OpenAI-compatible, no API key) |
| `/model` syntax inside Hermes | `/model custom:spark-deepseek:deepseek-r1-tools:32b` |

Pass both to the Hermes API server per request: `{"provider": "spark-deepseek", "model": "deepseek-r1-tools:32b", ...}`.
Hermes' usage reports show `provider: "custom"` for this route. That's expected, because named providers resolve to the custom runtime.

The default model was **not** changed (`model.default: gpt-5.5`, `provider: openai-api`).

## Model chosen and why

`deepseek-r1-tools:32b` is DeepSeek-R1-Distill-Qwen-32B (Q4_K_M, the `deepseek-r1:32b` weights from the Ollama library) wrapped in a custom Modelfile (`~/spark-llm/Modelfile.deepseek-r1-tools` on the Spark) that adds:

- **a tool-calling template.** None of Ollama's DeepSeek tags that fit in 128 GB ship one (8b, 14b, 32b and 70b all lack `.Tools`, and so do deepseek-v2, coder-v2 and v2.5). Only the 671b R1/V3.1 tags have one, and those are 376 GiB. The V4 models are cloud-only.
- **`num_ctx 65536`.** Hermes refuses a context window under 64k.

Making the template work took two attempts that failed first:
1. DeepSeek's native `<｜tool▁calls▁begin｜>` tokens are **not in the distill's vocab**. The model improvised `<｜toolCallsBegin｜>`, so Hermes received plain text instead of a tool call.
2. Qwen's `<tool_call>` is a special token (id 151657) that Ollama strips from the output, so the tool-call parser never saw it.
3. A plain-text `<function_call>{"name":…,"arguments":…}</function_call>` format (Qwen-style JSON) works. The model emits it reliably, and Ollama parses it into structured `tool_calls`.

Why the 32b and not the alternatives:
- **70b (Llama distill).** It's 39 GiB of weights plus about 21 GB of KV at 64k, so about 60 GB, and decode would be about 5 tok/s. It couldn't coexist with the other user's 75 GB `qwen3.5:122b`, and it has no tool template either.
- **8b/14b.** Noticeably weaker for agent work, and they have the same template problem.
- **671b R1 / V3 / V3.1.** Don't fit.

**Caveat.** The R1 distills were never trained on tool use. Single tool calls and round trips work in testing, but multi-step tool chains will be less reliable than with Claude or GPT, and the model sometimes formats its answers sloppily. Treat it as the "local / private / free" option, not a peer of the default.

## Measured performance (Mac → tunnel → Spark)

- Decode: **~10 tok/s** (10.4 on 801 tokens, 9.5 on a short reply).
- Prefill: **~586 tok/s** (13,136-token uncached prompt in 22.4 s).
- A Hermes agent turn sends a ~15.5k-token prompt (system prompt plus tool schemas). A simple one-tool turn took **~2 min end to end**: 2 API calls, 30,959 input tokens, 673 output tokens, mostly R1 reasoning. Later calls in a session reuse Ollama's prefix cache.
- Cold load is ~20–30 s. Ollama unloads the model after 5 min idle (default keep_alive).
- Resident size when loaded: **42 GB** (100% GPU, ctx 65536). The Spark has 119 GB. If another user loads `qwen3.5:122b`/`qwen-frontier` (75 GB each) at the same time, Ollama may have to evict one of them. Nothing is pinned, so there are no keep_alive overrides.

The portal UI should set expectations: show a "thinking…" state, and expect minutes rather than seconds per turn.

## Reachability: SSH tunnel (not exposed on the tailnet)

Ollama on the Spark stays bound to `127.0.0.1:11434`. The Mac reaches it through a launchd-managed SSH local forward:

- Agent: `~/Library/LaunchAgents/io.github.haoming.spark-llm-tunnel.plist`
- Command: `/usr/bin/ssh -N -T -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -L 127.0.0.1:11435:127.0.0.1:11434 spark`
- `RunAtLoad`, `KeepAlive`, `ThrottleInterval 10`. If ssh dies, launchd restarts it within ~10 s (tested by killing the process).
- Log: `~/Library/Logs/spark-llm-tunnel/tunnel.log`
- Auth is Tailscale SSH, so no key or agent is needed.

Check it:
```sh
curl -s http://127.0.0.1:11435/v1/models
launchctl print gui/$(id -u)/io.github.haoming.spark-llm-tunnel | grep -E 'state|pid'
```

Restart it:
```sh
launchctl kickstart -k gui/$(id -u)/io.github.haoming.spark-llm-tunnel
```

Unload or reload it (after editing the plist):
```sh
launchctl bootout gui/$(id -u)/io.github.haoming.spark-llm-tunnel
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.haoming.spark-llm-tunnel.plist
```

## Hermes config added

Backup: `~/.hermes/backups/config.yaml.20261112-192016.pre-spark-deepseek`. This block was appended to `~/.hermes/config.yaml`:

```yaml
providers:
  spark-deepseek:
    name: Spark DeepSeek
    api: http://127.0.0.1:11435/v1
    transport: chat_completions
    default_model: deepseek-r1-tools:32b
    models:
      deepseek-r1-tools:32b:
        context_length: 65536
    context_length: 65536
    discover_models: false
```

## Gateway restart?

**Not needed for the provider itself.** Hermes' `load_config()` cache is keyed on file mtime, and the API server resolves an explicit `provider` per request through `resolve_runtime_provider`. I confirmed in-process that `_resolve_request_runtime_agent_kwargs("spark-deepseek", …)` returns `base_url=http://127.0.0.1:11435/v1, api_mode=chat_completions`. I have not tested this against the live gateway, because the API server platform is still disabled, and enabling it is lane 1's restart anyway. After lane 1's restart, the provider is definitely visible.

## Recreating the model on the Spark

```sh
ssh spark 'ollama pull deepseek-r1:32b && ollama create deepseek-r1-tools:32b -f ~/spark-llm/Modelfile.deepseek-r1-tools'
```

Quick tool-call check from the Mac:
```sh
curl -s http://127.0.0.1:11435/v1/chat/completions -H 'Content-Type: application/json' -d '{"model":"deepseek-r1-tools:32b","messages":[{"role":"user","content":"Weather in Berkeley? Use the tool."}],"tools":[{"type":"function","function":{"name":"get_weather","description":"Get weather","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}]}'
```
Expect `finish_reason: "tool_calls"` with `get_weather {"city":"Berkeley"}`.

Hermes one-shot check:
```sh
hermes -z "Use the terminal tool to run: uname -sm . Reply with only its output." --provider spark-deepseek --model deepseek-r1-tools:32b
```
