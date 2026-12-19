# Hermes Portal — spec 001 (functionality pass)

Goal: reach Haoming's existing Hermes agent gateway from anywhere other than Discord —
a login-protected web page + browser overlay, a phone voice path, and new outbound
channels (email-me, call-me). This pass is FUNCTIONALITY ONLY; scenario policy (when to
call, wake-word behaviour, etc.) comes later from Haoming.

## Existing system (do not rebuild)
- Hermes agent (NousResearch hermes-agent) at `~/.hermes/hermes-agent`, home `~/.hermes`,
  config `~/.hermes/config.yaml`, secrets `~/.hermes/.env`, provider creds `~/.hermes/auth.json`
  (has `anthropic` + `openai`). Gateway runs under an external supervisor (osascript wrapper →
  `hermes gateway run --external-supervisor`), logs `~/.hermes/logs/gateway.log`.
- Hermes ships an OpenAI-compatible **API server** platform
  (`gateway/platforms/api_server*.py`), currently DISABLED. Env: `API_SERVER_ENABLED`,
  `API_SERVER_HOST`, `API_SERVER_PORT` (default 8642), `API_SERVER_KEY`,
  `API_SERVER_CORS_ORIGINS`. Routes include `/api/sessions`, `/api/sessions/{id}/messages`,
  `/api/sessions/{id}/chat/stream`, `/api/model/options`, `/v1/chat/completions`, `/v1/runs`.
  Read the module docstrings + `_http_route_table` for the real shapes.
- Google OAuth token `~/.hermes/google_token.json` has gmail.send/readonly/modify, drive,
  calendar, docs, sheets scopes (client secret `~/.hermes/google_client_secret.json`).
- Hermes skills live in `~/.hermes/skills/<category>/<name>/` (see existing ones for format).
- Spark: `ssh spark` (GB10, 128 GB unified). Ollama on 127.0.0.1:11434 (Qwen models only —
  NO DeepSeek yet). Tailscale is on both machines.
- **Hermes upstream repo must not be edited.** All new code lives in `~/hermes-portal`
  (git, never commit/push without Haoming asking — leave changes unstaged-or-staged, uncommitted)
  or in `~/.hermes/skills/` / `~/.hermes/config.yaml` / `~/.hermes/.env`.
- Gateway restarts kill running agents (Discord users may be mid-task). Restart only when
  needed, check `~/.hermes/logs/gateway.log` afterwards, never leave it down.

## Architecture
```
 browser page (/gateway)  ┐
 Chrome side-panel ext    ├─HTTPS→  public tunnel → hermes-portal (127.0.0.1:4810, Mac)
 iPhone Shortcut / PWA    ┘                         │ auth, model routing, voice, Twilio, archive
                                                    └→ Hermes API server (127.0.0.1:8642, key)
                                                          ├ Claude (anthropic)   [default]
                                                          ├ OpenAI (gpt-5.5)
                                                          └ Spark DeepSeek (OpenAI-compat via tailnet)
```
The portal is the ONLY publicly reachable thing. Hermes stays on localhost. Hermes has
terminal tools with approvals off, so the portal is effectively remote shell access:
auth must be strong.

## Portal API contract (FROZEN seam between lanes — change only via this file)
Base URL is configurable in every client (stored client-side), e.g. `https://<tunnel-host>`.
All `/api/*` require `Authorization: Bearer <token>`. JSON unless stated. CORS allows
`https://haoming-chen2006.github.io`, `chrome-extension://*`, `http://localhost:*`.

| Method | Path | Body / query | Response |
|---|---|---|---|
| GET | `/health` | – | `{ok:true, hermes:bool, version}` (no auth) |
| POST | `/auth/login` | `{password}` | `{token, expires_at}` (ISO). 401 on bad pw; rate-limited (5/min/IP, then lockout) |
| GET | `/api/models` | – | `{default:"claude", models:[{id,label,provider,available:bool}]}` ids: `claude`, `openai`, `spark-deepseek` |
| GET | `/api/sessions` | `?limit=&before=` | `{sessions:[{id,title,source,updated_at,message_count,model}]}` (all Hermes sessions incl. Discord) |
| POST | `/api/sessions` | `{title?, model?}` | `{id, ...session}` |
| GET | `/api/sessions/{id}/messages` | – | `{messages:[{role,content,created_at,tool_calls?}]}` |
| DELETE | `/api/sessions/{id}` | – | `{ok:true}` |
| POST | `/api/sessions/{id}/chat` | `{message, model?, page_context?}` | **SSE** stream, events below |
| POST | `/api/voice` | multipart `audio` (m4a/webm/wav) + fields `session_id?`, `model?`, `tts` ("1" default) | `{session_id, transcript, reply, audio_url?}` |
| GET | `/api/voice/audio/{id}` | – | `audio/mpeg` (token may also be passed as `?t=` for players that can't set headers) |
| POST | `/api/notify/email` | `{subject, body, html?}` | `{ok, message_id}` (sends to Haoming's own address) |
| POST | `/api/notify/call` | `{message, interactive?:bool}` | `{ok, call_sid}` |
| * | `/twilio/*` | Twilio webhooks, validated by `X-Twilio-Signature` | TwiML |

SSE events (`data: <json>\n\n`): `{type:"session", id}`, `{type:"delta", text}`,
`{type:"tool", name, status:"start"|"end", summary?}`, `{type:"done", message_id?}`,
`{type:"error", message}`. `page_context` = `{url,title,selection?,text?}` from the overlay;
the portal prepends it to the user message as quoted context.

## Lanes
1. **portal-server** — `~/hermes-portal/server/` (Python 3.14, uv, aiohttp, ruff, type hints).
   Enable Hermes API server (localhost only, generated key in `.env`), implement the contract,
   model routing (map ids → Hermes provider/model per request), auth (scrypt-hashed password in
   `~/hermes-portal/.env`, HMAC-signed expiring tokens), voice (Whisper via OpenAI
   `whisper-1` → agent → OpenAI TTS mp3), notify/email (Gmail API with existing token),
   Drive archive of old sessions, launchd agent, public tunnel. Tests with pytest.
2. **web-overlay** — `~/hermes-portal/web/` static app (deployable at
   `haoming-chen2006.github.io/gateway/` via its OWN Pages repo, like /paper — the main site repo
   is at the 1 GB limit) + `~/hermes-portal/extension/` Chrome MV3 side panel sharing the same UI
   code. Login, model picker, session history sidebar, streaming markdown chat, page-context
   button in the extension, push-to-talk mic. Clean, minimal overlay feel.
3. **spark-model** — DeepSeek on the Spark, reachable from the Mac, registered so Hermes can use
   it as a provider (`spark-deepseek`).
4. **channels** — Hermes skills `email-me` and `call-me` (+ Twilio webhook handlers inside the
   portal, coordinated with lane 1 via the contract), phone voice path (iOS Vocal Shortcut →
   Shortcut → `/api/voice`, plus a PWA push-to-talk page), setup docs for anything only Haoming
   can do (Twilio account, phone settings).

## Definition of done (this pass)
Each lane verifies end to end with real output (curl/pytest/Playwright), documents setup in
`~/hermes-portal/docs/<lane>.md`, and lists any step only Haoming can perform.
