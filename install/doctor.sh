#!/usr/bin/env bash
# Health check for the Hermes portal. Read-only: changes nothing.
#   install/doctor.sh            every check, exit 1 if any fails
#   install/doctor.sh --no-model skip the one tiny model request
set -uo pipefail

# shellcheck source=install/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"
lib_init_paths

TEST_MODEL=true
for arg in "$@"; do
    case "$arg" in
        --no-model) TEST_MODEL=false ;;
        -h|--help) sed -n '2,4p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) printf 'unknown option: %s\n' "$arg" >&2; exit 2 ;;
    esac
done

PASS=0; FAIL=0; WARN=0
pass() { PASS=$((PASS + 1)); printf '%s PASS %s %-22s %s\n' "$C_GREEN" "$C_NC" "$1" "$2"; }
fail() { FAIL=$((FAIL + 1)); printf '%s FAIL %s %-22s %s\n' "$C_RED" "$C_NC" "$1" "$2"; }
note() { WARN=$((WARN + 1)); printf '%s WARN %s %-22s %s\n' "$C_YELLOW" "$C_NC" "$1" "$2"; }

printf '%sHermes portal doctor / 体检%s   %s   HERMES_HOME=%s\n' "$C_BOLD" "$C_NC" "$(date '+%Y-%m-%d %H:%M')" "$HERMES_HOME"

# ---- Hermes version
HERMES_CMD="$(find_hermes || true)"
AGENT_DIR="$HERMES_HOME/hermes-agent"
if [ -z "$HERMES_CMD" ]; then
    fail "hermes" "command not found / 找不到 hermes 命令 (install/install.sh --only hermes)"
else
    head="$(git -C "$AGENT_DIR" rev-parse HEAD 2>/dev/null || true)"
    version="$("$HERMES_CMD" --version 2>/dev/null | head -1)"
    if [ "$head" = "$HERMES_PIN_COMMIT" ]; then pass "hermes version" "$version (pinned $HERMES_PIN_LABEL)"
    elif [ -z "$head" ]; then note "hermes version" "$version; no git checkout at $AGENT_DIR, cannot compare with the pin"
    else note "hermes version" "$version; commit ${head:0:10} is not the tested pin ${HERMES_PIN_COMMIT:0:10} / 不是测试过的版本"; fi
fi

# ---- gateway + Webapp
status_json="$(curl -s -m 8 "http://127.0.0.1:$WEBAPP_PORT/api/status" 2>/dev/null || true)"
if [ -n "$status_json" ] && [ "$(printf '%s' "$status_json" | json_get gateway_running)" = true ]; then
    pass "gateway" "running, Webapp on 127.0.0.1:$WEBAPP_PORT (Hermes $(printf '%s' "$status_json" | json_get version))"
    if [ "$(printf '%s' "$status_json" | json_get auth_required)" = true ]; then pass "webapp sign-in" "required / 需要登录"
    else note "webapp sign-in" "not required: fine on loopback only; set a password before serving it (install/install.sh --only signin)"; fi
    GATEWAY_UP=true
else
    fail "gateway" "nothing answers on 127.0.0.1:$WEBAPP_PORT / 网关没有运行 (hermes gateway restart; log: $HERMES_HOME/logs/gateway.log)"
    GATEWAY_UP=false
fi

# ---- plugins: linked, enabled, API mounted
enabled=""
[ -z "$HERMES_CMD" ] || enabled="$("$HERMES_CMD" config get plugins.enabled 2>/dev/null || true)"
for name in $PORTAL_PLUGINS; do
    link="$HERMES_HOME/plugins/$name"
    want="$(real_path "$REPO_REAL/plugins/$name")"
    if [ ! -L "$link" ]; then fail "plugin $name" "$link is not a symlink / 不是链接 (install/install.sh --only plugins)"; continue; fi
    if [ "$(real_path "$link")" != "$want" ]; then fail "plugin $name" "$link points outside this repo: $(readlink "$link")"; continue; fi
    case "$enabled" in *"$name"*) ;; *) fail "plugin $name" "linked but not in plugins.enabled / 未启用 (hermes plugins enable $name)"; continue ;; esac
    if [ "$name" = hub ]; then pass "plugin hub" "linked, enabled (tool plugin, no API)"; continue; fi
    if [ "$GATEWAY_UP" = false ]; then note "plugin $name" "linked, enabled; API not checked (gateway down)"; continue; fi
    # /api/plugins/* answers 401 before routing, so the unauthenticated proof of a mount is the
    # plugin's manifest route (404 for an unknown plugin) plus the gateway's own mount log line.
    code="$(http_code "http://127.0.0.1:$WEBAPP_PORT/dashboard-plugins/$name/manifest.json")"
    if [ "$code" != 200 ]; then fail "plugin $name" "linked, enabled, but the gateway does not serve it (manifest HTTP $code) / 网关没有加载 (hermes gateway restart)"; continue; fi
    if grep -q "Mounted plugin API routes.*/api/plugins/$name/" "$HERMES_HOME/logs/agent.log" 2>/dev/null; then
        pass "plugin $name" "linked, enabled, API mounted at /api/plugins/$name/"
    else
        note "plugin $name" "linked, enabled, served; no mount line in agent.log (rotated?)"
    fi
done

# ---- Webapp UIs: each must be a symlink that resolves into this repo
for pair in $PORTAL_UIS; do
    name="${pair%%:*}"; sub="${pair##*:}"; link="$HERMES_HOME/desktop-plugins/$name"
    if [ -L "$link" ] && [ "$(real_path "$link")" = "$(real_path "$REPO_REAL/plugins/$name/$sub")" ] && [ -f "$link/plugin.js" ]; then
        pass "ui $name" "symlink into the repo ($sub/plugin.js)"
    elif [ -d "$link" ] && [ ! -L "$link" ]; then
        fail "ui $name" "$link is a real directory: a stale copy the Webapp will keep serving / 是旧副本 (install/install.sh --only plugins)"
    else
        fail "ui $name" "$link missing or pointing elsewhere / 链接缺失 (install/install.sh --only plugins)"
    fi
done

# ---- profiles the plugins call by name
for p in assistant phone-manager manager template-manager template-worker; do
    if [ -f "$HERMES_HOME/profiles/$p/config.yaml" ]; then pass "profile $p" "present"
    else fail "profile $p" "missing / 缺少档案 (install/install.sh --only profiles)"; fi
done

# ---- LiteLLM router
ENV_FILE="$PORTAL/litellm/.env"
ROUTER_UP=false
code="$(http_code "http://127.0.0.1:$ROUTER_PORT/health/liveliness")"
if [ "$code" = 200 ]; then
    mode="home (tracked config.yaml)"
    [ -f "$PORTAL/litellm/var/state.json" ] && mode="$(json_get mode < "$PORTAL/litellm/var/state.json" || true)"
    [ -f "$PORTAL/litellm/var/config.yaml" ] || mode="$mode, no generated config yet"
    pass "router" "LiteLLM up on 127.0.0.1:$ROUTER_PORT, mode: ${mode:-unknown}"
    ROUTER_UP=true
else
    fail "router" "LiteLLM not answering on 127.0.0.1:$ROUTER_PORT (HTTP $code) / 路由没有运行 (log: $PORTAL/litellm/var/litellm.log)"
fi
if [ -f "$ENV_FILE" ]; then
    perm="$(stat -f '%Lp' "$ENV_FILE")"
    if [ "$perm" = 600 ]; then pass "router .env" "mode 600"; else fail "router .env" "mode $perm, should be 600 (chmod 600 $ENV_FILE)"; fi
else
    fail "router .env" "$ENV_FILE missing (install/install.sh --only router)"
fi

# ---- one model route answers (a few tokens; the key goes to curl through a config on stdin, never argv)
if [ "$TEST_MODEL" = false ]; then
    note "model route" "skipped (--no-model)"
elif [ "$ROUTER_UP" = true ] && [ -f "$ENV_FILE" ]; then
    reply="$(sed -n 's/^LITELLM_MASTER_KEY=//p' "$ENV_FILE" | head -1 | tr -d "\"'" | awk '{printf "header = \"Authorization: Bearer %s\"\n", $0}' \
        | curl -s -m 90 -K - -H 'Content-Type: application/json' \
            -d '{"model":"auto","messages":[{"role":"user","content":"Reply with the single word: ok"}],"max_tokens":16}' \
            "http://127.0.0.1:$ROUTER_PORT/v1/chat/completions" 2>/dev/null || true)"
    model="$(printf '%s' "$reply" | json_get model || true)"
    if [ -n "$model" ] && contains "$reply" '"choices"'; then pass "model route" "auto answered (model: $model)"
    else
        err="$(printf '%s' "$reply" | json_get error.message | head -1 | cut -c1-140 || true)"
        fail "model route" "auto did not answer / 模型没有回应: ${err:-no reply} (add a key: cd $PORTAL/litellm && uv run channels.py add <provider>)"
    fi
else
    fail "model route" "not tested: router down"
fi

# ---- Tailscale
TS="$(find_tailscale || true)"
if [ -z "$TS" ]; then
    fail "tailscale" "CLI not found / 没有 tailscale 命令 (install/install.sh --only tailscale)"
else
    ts_json="$("$TS" status --json 2>/dev/null || true)"
    state="$(printf '%s' "$ts_json" | json_get BackendState || true)"
    dns="$(printf '%s' "$ts_json" | json_get Self.DNSName || true)"; dns="${dns%.}"
    if [ "$state" = Running ]; then pass "tailscale" "up as $dns"
    else fail "tailscale" "state: ${state:-not running} / 未登录 (tailscale up)"; fi
    serve_status="$("$TS" serve status 2>/dev/null || true)"
    if contains "$serve_status" "127.0.0.1:$WEBAPP_PORT"; then
        SERVE_OK=true
        pass "tailscale serve" "https://$dns -> 127.0.0.1:$WEBAPP_PORT $(contains "$serve_status" "tailnet only" && printf '(tailnet only)')"
    else
        fail "tailscale serve" "not proxying the Webapp / 没有转发 Webapp (tailscale serve --bg $WEBAPP_PORT)"
    fi
    if [ -n "$HERMES_CMD" ]; then
        url="$("$HERMES_CMD" config get webapp.public_url 2>/dev/null || true)"
        if [ -n "$dns" ] && [ "$url" = "https://$dns" ]; then pass "webapp.public_url" "$url"
        else fail "webapp.public_url" "is '${url:-unset}', expected https://${dns:-<tailscale name>} (install/install.sh --only tailscale)"; fi
    fi
fi

# ---- go-links (golink). FAIL only where install.sh's golinks stage ran (it leaves a marker);
# a golink set up by hand, or none at all, is reported as WARN.
GOLINK_PLIST="$LAUNCH_AGENTS/$GOLINK_LABEL.plist"
if [ ! -f "$STATE_DIR/golinks" ] && [ ! -f "$GOLINK_PLIST" ]; then
    note "golink" "not installed / 没有安装 go 短链接 (install/install.sh --only golinks)"
else
    if [ -f "$STATE_DIR/golinks" ]; then bad=fail; else bad=note; fi
    if contains "$(launchctl print "gui/$(id -u)/$GOLINK_LABEL" 2>/dev/null || true)" 'state = running'; then
        pass "golink service" "launchd job $GOLINK_LABEL running"
    else
        $bad "golink service" "launchd job $GOLINK_LABEL not running / 服务没有运行 (install/install.sh --only golinks; log: $REPO_REAL/golink/golink.log)"
    fi
    code="$(http_code "$GOLINK_URL/.help")"
    if [ "$code" = 200 ]; then
        pass "golink http" "$GOLINK_URL/ answers"
        links="$(golink_export)"
        for pair in $GOLINK_LINKS; do
            short="${pair%%=*}"; got="$(golink_long "$links" "$short")"
            if [ -z "${dns:-}" ]; then note "link go/$short" "-> ${got:-missing}; not compared (no Tailscale name for this Mac)"
            elif [ "$got" = "https://$dns${pair#*=}" ]; then pass "link go/$short" "-> $got"
            else $bad "link go/$short" "is '${got:-missing}', expected https://$dns${pair#*=} / 短链接没有指向这台机器 (install/install.sh --only golinks)"; fi
        done
    else
        $bad "golink http" "$GOLINK_URL/ does not answer (HTTP $code) / 打不开: is Tailscale connected, MagicDNS on, the node named go? (install/install.sh --only golinks)"
    fi
fi

# ---- language
if [ -n "$HERMES_CMD" ]; then
    lang="$("$HERMES_CMD" config get display.language 2>/dev/null || true)"
    case "$lang" in
        zh|en) pass "language" "display.language = $lang" ;;
        "") note "language" "display.language unset (Hermes default: en) / 未设置语言 (install/install.sh --only language --lang zh)" ;;
        *) note "language" "display.language = $lang (the plugins translate zh and en)" ;;
    esac
fi

printf '\n%s%s passed, %s failed, %s warnings%s / 通过 %s，失败 %s，提醒 %s\n' "$C_BOLD" "$PASS" "$FAIL" "$WARN" "$C_NC" "$PASS" "$FAIL" "$WARN"
if [ "${SERVE_OK:-false}" = true ]; then
    printf 'Open / 打开: %shttps://%s%s  (phone and laptop must be signed in to the same Tailscale account / 手机和电脑要登录同一个 Tailscale 账号)\n' "$C_BOLD" "$dns" "$C_NC"
else
    printf 'Open on this Mac / 本机打开: http://127.0.0.1:%s\n' "$WEBAPP_PORT"
fi
[ "$FAIL" -eq 0 ]
