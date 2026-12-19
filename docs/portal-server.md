# Portal server (lane 1)

`~/hermes-portal/server/` is an aiohttp service on **127.0.0.1:4810** that sits in front of the
Hermes API server (**127.0.0.1:8642**). It implements the frozen contract in
`specs/001-portal/SPEC.md`: login, model routing, sessions, SSE chat, voice, and the Drive
archive. Twilio/notify routes come from lane 4's `server/portal/channels.py`, which the app loads
automatically (it falls back to 501 stubs if that file is missing).

Nothing here listens on a non-loopback interface. `portal serve` refuses to bind anything else.

## Layout

| Path | What |
|---|---|
| `server/portal/app.py` | routes, CORS, auth middleware, `create_app(settings)` |
| `server/portal/agent.py` | **`run_turn(app, text, session_id=, model=, title=)`**: the helper for "ask Hermes, get the final text". Also `stream_turn`, `resolve_model`, page-context formatting, and model availability probes |
| `server/portal/hermes.py` | `HermesClient` (HTTP to 8642) + `EventTranslator` (Hermes SSE → contract SSE) |
| `server/portal/auth.py` | scrypt hashing, HMAC tokens, login limiter |
| `server/portal/voice.py` | `/api/voice` + `/api/voice/audio/{id}` |
| `server/portal/archive.py` | `portal archive` (JSONL → Google Drive) |
| `server/portal/config.py` | `load_settings()`: `config.toml` + `.env` files |
| `server/portal/keys.py` | typed `web.AppKey`s (`SETTINGS`, `HERMES`, `HTTP`, `SIGNER`, `LIMITER`) |
| `config.toml` | non-secret config, including the model map |
| `.env` (600) | `PORTAL_PASSWORD_HASH`, `PORTAL_TOKEN_SECRET` |
| `.secrets/initial-password.txt` (600, dir 700) | the generated initial password |
| `var/audio/` | TTS mp3 cache (24 h expiry, swept hourly) |
| `var/archive/` | local copies of archive exports + `manifest.jsonl` |
| `server/io.github.haoming.hermes-portal.plist` | launchd agent (copy installed in `~/Library/LaunchAgents/`) |

Secrets are read from `~/hermes-portal/.env` first, then `~/.hermes/.env` (`API_SERVER_KEY`,
`OPENAI_API_KEY`). Process env overrides both.

## Hermes side

The Hermes API server is enabled through `~/.hermes/.env` (backup of the original:
`~/.hermes/backups/env.20261112-191343.pre-portal`):

```
API_SERVER_ENABLED=true
API_SERVER_HOST=127.0.0.1
API_SERVER_PORT=8642
API_SERVER_KEY=<generated, 64 chars>
```

Hermes only starts the adapter when `API_SERVER_KEY` is present and at least 16 chars long. A
change here needs a gateway restart. Hermes is supervised by launchd (`ai.hermes.gateway`, which
runs an osascript wrapper around `hermes gateway run --external-supervisor`), so the proper restart
is:

```sh
~/.hermes/hermes-agent/.hermes/bin/hermes gateway restart
```

It refuses while a turn is running and lists the live session. Add `--yes` only if you mean to
interrupt it. Then check:

```sh
tail -f ~/.hermes/logs/gateway.log        # look for "discord reconnected" / "Connected as hermes#2084"
curl -s http://127.0.0.1:8642/health
```

### How model routing works

The portal never edits Hermes config. Each turn it sends
`{model, provider, require_model_lock: true}` to `POST /api/sessions/{id}/chat[/stream]`. That is
Hermes's "Browser model lock": the turn runs on exactly that provider/model, and if the provider
can't be resolved it **fails** instead of quietly falling back to the global default
(`openai-api / gpt-5.5`). If a chat request has no `model`, the portal reuses the session's
last model, and if there isn't one it uses `default_model`.

The mapping lives in `config.toml`:

| id | Hermes provider | model | credential |
|---|---|---|---|
| `claude` (default) | `anthropic` | `claude-opus-5-5` | Hermes resolves the anthropic token from the macOS Keychain (Claude Code credentials). `auth.json`'s pool entry points at `env:ANTHROPIC_API_KEY`, which is not actually set |
| `openai` | `openai-api` | `gpt-5.5` | `OPENAI_API_KEY` |
| `spark-deepseek` | `spark-deepseek` (lane 3's provider in `config.yaml`) | `deepseek-r1-tools:32b` | none; the endpoint is `127.0.0.1:11435` (lane 3's tunnel to the Spark) |

**Known Hermes quirk (spark-deepseek).** On Hermes's session-authority turn path, the model-lock
check compares the requested provider name (`spark-deepseek`) with the agent's runtime provider.
For any named custom provider, that runtime provider is the literal string `custom`. Every spark
turn therefore ends as `run.failed` ("confirmed model lock runtime mismatch" in
`gateway.log`), even though the reply was streamed and saved to the transcript. Models with
`hermes_custom_provider = true` work around this in the portal:
- a `run.failed` whose exit reason is a normal `text_response(...)`, after text was streamed,
  counts as `done`;
- `run_turn` takes the reply from the transcript when Hermes blanks it.

This is an upstream bug (`gateway/run_turn_runner.py::_settle_api_runtime_lock` →
`api_server.py::_turn_runtime_metadata`). Delete the flag once Hermes fixes it.

`available` in `/api/models` is true when Hermes `/health` answers **and** the model's
`probe_url` returns any HTTP status below 500 (results are cached for 30 s). Adding a model means
adding one `[models.<id>]` block and restarting the portal.

### SSE translation

| Hermes event | Portal event |
|---|---|
| (start) | `{type:"session", id}` |
| `assistant.delta` | `{type:"delta", text}` |
| `assistant.commentary` (not already streamed) | `delta` |
| `assistant.completed` when nothing was streamed | one `delta` with the full content |
| `tool.started` / `tool.completed` / `tool.failed` | `{type:"tool", name, status:"start"/"end", summary?}` |
| `approval.request` | `tool` named `approval` (approvals are off in this setup) |
| `run.completed` / `done` | `{type:"done", message_id}` |
| `run.failed` / `run.cancelled` / `error` / HTTP error / stream cut | `{type:"error", message}` |
| `: keepalive` | passed through as an SSE comment |

`page_context` is prepended to the user message as a `[Page context from the browser overlay]`
block, with title and URL, then selection and page text as `>`-quoted lines (page text is capped
at 20k chars).

If the client disconnects mid-stream, Hermes interrupts the run. This is Hermes's own behaviour.

## Auth

- The password is hashed with `hashlib.scrypt` (N=2^15, r=8, p=1, 16-byte salt) and stored as
  `PORTAL_PASSWORD_HASH` in `~/hermes-portal/.env`.
- Tokens are `base64url(claims).base64url(HMAC-SHA256)` signed with `PORTAL_TOKEN_SECRET` and
  expire after 30 days. Both the hash and the HMAC are compared with `hmac.compare_digest`.
- `audio_url` values carry a separate token that works only for that one clip
  (`scope: audio:<id>`, same 24 h lifetime as the file). Players that can't send headers use it,
  and the 30-day token never ends up in a URL. A full token in `?t=` is also accepted, as the
  spec says.
- Login limits:
  - 5 attempts per minute per IP. The 6th attempt locks that IP out for 15 minutes (HTTP 429
    with `Retry-After`).
  - Separately, 30 failed logins across all IPs within 10 minutes pause logins for everyone.
    Behind a tunnel, attackers can rotate IPs, and this cap stops that.
- Client IP: the TCP peer is always loopback once a tunnel is in front, so the portal trusts
  `CF-Connecting-IP` (setting `client_ip_header`), but **only** when the peer is loopback. Change
  this setting if you use a tunnel other than Cloudflare (for example `X-Forwarded-For` for
  Tailscale Funnel).
- CORS allows `https://haoming-chen2006.github.io`, `chrome-extension://<id>`, and
  `http://localhost:<port>`. In a pattern, `*` matches one `[A-Za-z0-9-]+` run, so
  `http://localhost.evil.com` does not match. Preflights from any other origin get 403. CORS
  headers are also set on SSE responses.
- `/health` and `/auth/login` are public. Everything under `/api/` needs a token.

## Ops

```sh
cd ~/hermes-portal/server
uv sync                                  # install deps into server/.venv
uv run portal init                       # first time only: generate the initial password
uv run portal set-password               # interactive; rotates the token secret (logs everyone out)
uv run portal serve                      # foreground, for debugging
uv run pytest -q                         # tests
uv run ruff check . && uv run ruff format --check .
```

launchd:

```sh
cp ~/hermes-portal/server/io.github.haoming.hermes-portal.plist ~/Library/LaunchAgents/
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.haoming.hermes-portal.plist
launchctl kickstart -k gui/$(id -u)/io.github.haoming.hermes-portal   # restart after code/config changes
launchctl bootout gui/$(id -u)/io.github.haoming.hermes-portal        # stop + unload
tail -f ~/Library/Logs/hermes-portal.log
curl -s http://127.0.0.1:4810/health
```

Archive (first real run on 2026-11-12: 376 sessions, 99 MB, Drive file
`hermes-sessions-20261113T033012Z-older-than-30d.jsonl`, md5 verified, nothing deleted):

```sh
uv run portal archive --older-than 30d --dry-run   # list matching sessions
uv run portal archive --older-than 30d             # export + upload + verify; deletes nothing
uv run portal archive --older-than 30d --prune     # ALSO deletes those sessions from Hermes after a verified upload
```

The export is a single JSONL file in which each line is `{"session": {...}, "messages": [...]}`.
It is written to `var/archive/` and uploaded with a resumable upload into the Drive folder
"Hermes Archive" (created in My Drive root if missing). The upload counts as verified when
Drive's `md5Checksum` and size match the local file, and every run appends a line to
`var/archive/manifest.jsonl`. The Google token is refreshed in memory only, because Hermes owns
`~/.hermes/google_token.json`. The archive talks to Hermes over the API server, so the gateway
must be up. It includes delegate/child sessions.

## Steps only Haoming can do

1. **Read the initial password** from `~/hermes-portal/.secrets/initial-password.txt`, then
   change it: `cd ~/hermes-portal/server && uv run portal set-password`. Changing it also
   deletes the initial-password file.
2. **Decide on public exposure.** Nothing is exposed right now (see the next section).
3. **Decide whether `--prune` should ever run.** Pruning deletes Discord history from Hermes.

## Public exposure: options (none executed)

The portal is effectively remote shell access, because Hermes has terminal tools with approvals
off. Whatever you choose, keep the portal bound to 127.0.0.1 and terminate TLS in the tunnel.

1. **Cloudflare named tunnel (recommended).** You get a stable hostname on a domain you control,
   TLS, and `CF-Connecting-IP`, which the limiter already trusts. You can also put Cloudflare
   Access (email OTP / GitHub SSO) in front as a second factor. That works for the browser page,
   but the Chrome extension and iOS Shortcut would then need service tokens, so it probably
   needs a bypass for `/api/voice`. Steps:
   ```sh
   brew install cloudflared
   cloudflared tunnel login                       # browser auth; needs a domain on Cloudflare
   cloudflared tunnel create hermes-portal
   cloudflared tunnel route dns hermes-portal portal.<your-domain>
   # ~/.cloudflared/config.yml:
   #   tunnel: hermes-portal
   #   credentials-file: ~/.cloudflared/<uuid>.json
   #   ingress:
   #     - hostname: portal.<your-domain>
   #       service: http://127.0.0.1:4810
   #     - service: http_status:404
   cloudflared service install                    # or a launchd agent like the portal's
   ```
   SSE works through Cloudflare tunnels. If anything buffers, the portal already sends
   `X-Accel-Buffering: no` and keepalive comments.
2. **Cloudflare quick tunnel** (`cloudflared tunnel --url http://127.0.0.1:4810`). It needs no
   account, but the random `*.trycloudflare.com` hostname changes on every restart, so clients
   would need re-configuring. Only good for a demo.
3. **Tailscale Funnel** (`tailscale funnel --bg 4810`). Tailscale is already installed, and this
   gives a `https://<mac>.<tailnet>.ts.net` hostname with no domain needed. Funnel does not set
   `CF-Connecting-IP`, so set `client_ip_header = "X-Forwarded-For"` in `config.toml`. Funnel
   ports are limited to 443/8443/10000.
4. **Tailscale only, no public exposure** (`tailscale serve`). This is the safest: only tailnet
   devices can reach it. It works for the iPhone with the Tailscale app on, but not for the
   GitHub Pages site on machines outside the tailnet.

The `https://haoming-chen2006.github.io/gateway/` page needs an HTTPS base URL (it can't make
mixed-content calls), so option 1 or 3 is needed for the hosted page.
