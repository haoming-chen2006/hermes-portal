# shellcheck shell=bash
# shellcheck disable=SC2034  # variables here are used by the scripts that source this file
# Shared by install.sh, doctor.sh and update.sh. Sourced, never executed.
# macOS ships bash 3.2: no associative arrays, no ${var,,}, no mapfile.

# ---------------------------------------------------------------- pins
# Hermes Agent commit the plugins are known to work with: it is the commit the
# owner's Mac runs (v0.22.6 + 432 commits on main, 2026-11-02), where doctor.sh
# shows every plugin API mounted. Newer releases (v1.0.x) are untested with
# these plugins; bump only after running install/doctor.sh against them.
HERMES_PIN_COMMIT="2dbeda872f36798186bb13987329fe23135ce188"
HERMES_PIN_LABEL="v0.22.6+432"
HERMES_OFFICIAL_REPO="https://github.com/NousResearch/hermes-agent.git"
# LiteLLM version the tracked router config was written against (owner's Mac).
LITELLM_PIN="1.112.1"

PORTAL_PLUGINS="chat hub inbox mission-control phone reminders studio workshop"
# name:subfolder that holds the Webapp UI (plugin.js); hub has no UI.
PORTAL_UIS="chat:webapp inbox:webapp mission-control:desktop phone:webapp reminders:webapp studio:webapp workshop:webapp"
# The router's launchd job, named after the installing user. litellm/channels.py finds the job by
# the run.sh it starts, so HERMES_LITELLM_LABEL may rename it.
LITELLM_LABEL="${HERMES_LITELLM_LABEL:-io.github.$(id -un).hermes-litellm}"
GATEWAY_LABEL="ai.hermes.gateway"
ROUTER_PORT="${HERMES_LITELLM_PORT:-4820}"
WEBAPP_PORT="${HERMES_WEBAPP_PORT:-9120}"   # override only for testing; Hermes itself reads webapp.port

# golink (https://github.com/tailscale/golink): the go/ short links, served by one more node in the
# tailnet named "go". v1.0.0 is the only tagged release and what the owner's Mac runs. Upstream
# publishes no binaries (only a container image), so the installer builds it with Go; the sum is the
# module hash `go version -m` prints for a correct build of that tag.
GOLINK_PIN="v1.0.0"
GOLINK_PIN_SUM="h1:r68Kppvobl82vNRTrJgQ3LmL6KYBVSXS+9MwAk2oCRo="
GOLINK_PKG="github.com/tailscale/golink/cmd/golink"
GOLINK_LABEL="${HERMES_GOLINK_LABEL:-io.github.$(id -un).golink}"
GOLINK_URL="${HERMES_GOLINK_URL:-http://go}"   # override only for testing
# short=path on this machine's Webapp address. The Webapp uses hash routes; the paths are the PATH
# constants the plugins register (plugins/*/webapp/plugin.js, mission-control/desktop/plugin.js) and
# the standalone voice page the phone plugin serves.
GOLINK_LINKS="hermes=/ chat=/#/chat projects=/#/projects email=/#/email reminders=/#/reminders voice=/dashboard-plugins/phone/app/index.html?talk=1"

# ---------------------------------------------------------------- paths
# REPO_REAL: where this checkout really is. The plugins find the repo from their
# own location, so it can live anywhere; PORTAL is the same path under its older name.
lib_init_paths() {
    local here
    here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
    REPO_REAL="$(cd "$here/.." && pwd -P)"
    PORTAL="$REPO_REAL"
    HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
    export HERMES_HOME
    STATE_DIR="$HERMES_HOME/portal-install"
    LAUNCH_AGENTS="$HOME/Library/LaunchAgents"
}

# ---------------------------------------------------------------- output
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    C_RED=$'\033[0;31m' C_GREEN=$'\033[0;32m' C_YELLOW=$'\033[0;33m' C_CYAN=$'\033[0;36m' C_BOLD=$'\033[1m' C_DIM=$'\033[2m' C_NC=$'\033[0m'
else
    C_RED="" C_GREEN="" C_YELLOW="" C_CYAN="" C_BOLD="" C_DIM="" C_NC=""
fi

# say ZH EN: every message in both languages, Chinese first.
say()  { printf '%s→%s %s\n  %s%s%s\n' "$C_CYAN" "$C_NC" "$1" "$C_DIM" "$2" "$C_NC"; }
ok()   { printf '%s✓%s %s\n  %s%s%s\n' "$C_GREEN" "$C_NC" "$1" "$C_DIM" "$2" "$C_NC"; }
warn() { printf '%s!%s %s\n  %s%s%s\n' "$C_YELLOW" "$C_NC" "$1" "$C_DIM" "$2" "$C_NC" >&2; }
die()  { printf '%s✗%s %s\n  %s\n' "$C_RED" "$C_NC" "$1" "$2" >&2; exit 1; }

DRY_RUN="${DRY_RUN:-false}"

# show CMD...: print a command the way it could be pasted.
show() {
    local out="" arg
    for arg in "$@"; do
        case "$arg" in
            *[!A-Za-z0-9_./:=@%+,-]*|"") out="$out '$(printf '%s' "$arg" | sed "s/'/'\\\\''/g")'" ;;
            *) out="$out $arg" ;;
        esac
    done
    printf '%s' "${out# }"
}

# run CMD...: the only way a stage changes the machine. --dry-run prints instead.
run() {
    if [ "$DRY_RUN" = true ]; then
        printf '  %s[dry-run]%s %s\n' "$C_YELLOW" "$C_NC" "$(show "$@")"
        return 0
    fi
    printf '  %s$ %s%s\n' "$C_DIM" "$(show "$@")" "$C_NC"
    "$@"
}

# note_dry TEXT: a file write or other non-command action, for --dry-run output.
note_dry() { printf '  %s[dry-run]%s %s\n' "$C_YELLOW" "$C_NC" "$1"; }

have() { command -v "$1" >/dev/null 2>&1; }
# contains TEXT NEEDLE (no pipe: `cmd | grep -q` misreports under pipefail when grep exits early)
contains() { case "$1" in *"$2"*) return 0 ;; esac; return 1; }

# ---------------------------------------------------------------- tools
find_hermes() {
    if [ -n "${HERMES_BIN:-}" ] && [ -x "$HERMES_BIN" ]; then printf '%s' "$HERMES_BIN"; return 0; fi
    local c
    for c in "$HOME/.local/bin/hermes" "$HERMES_HOME/hermes-agent/.hermes/bin/hermes"; do
        [ -x "$c" ] && { printf '%s' "$c"; return 0; }
    done
    command -v hermes 2>/dev/null
}

# hermes_python: the interpreter Hermes itself runs on (it holds Hermes's dependencies).
# Older installs have a venv; current ones name the interpreter in the launcher's exec line.
hermes_python() {
    local agent="$HERMES_HOME/hermes-agent" py
    if [ -x "$agent/venv/bin/python" ]; then printf '%s' "$agent/venv/bin/python"; return 0; fi
    py="$(sed -n '2s/^exec \([^ ]*\) .*/\1/p' "$agent/.hermes/bin/hermes" 2>/dev/null)"
    [ -n "$py" ] && [ -x "$py" ] && { printf '%s' "$py"; return 0; }
    return 1
}

find_tailscale() {
    local c
    if have tailscale; then command -v tailscale; return 0; fi
    for c in /usr/local/bin/tailscale /opt/homebrew/bin/tailscale /Applications/Tailscale.app/Contents/MacOS/Tailscale; do
        [ -x "$c" ] && { printf '%s' "$c"; return 0; }
    done
    return 1
}

find_uv() {
    local c
    if have uv; then command -v uv; return 0; fi
    for c in "$HOME/.local/bin/uv" /opt/homebrew/bin/uv "$HERMES_HOME/bin/uv"; do
        [ -x "$c" ] && { printf '%s' "$c"; return 0; }
    done
    return 1
}

find_go() {
    local c
    if have go; then command -v go; return 0; fi
    for c in /opt/homebrew/bin/go /usr/local/go/bin/go /usr/local/bin/go; do
        [ -x "$c" ] && { printf '%s' "$c"; return 0; }
    done
    return 1
}

# json_get KEYPATH: read JSON on stdin, print one scalar (plutil ships with macOS).
json_get() { /usr/bin/plutil -extract "$1" raw -o - - 2>/dev/null; }

# http_code URL [curl args...]: status code, 000 when unreachable.
http_code() {
    local url="$1" code; shift
    code="$(curl -s -o /dev/null -m "${HTTP_TIMEOUT:-8}" -w '%{http_code}' "$@" "$url" 2>/dev/null)" || true
    printf '%s' "${code:-000}"
}

# real_path PATH: physical path of an existing file or directory ("" if missing).
real_path() {
    if [ -d "$1" ]; then (cd "$1" 2>/dev/null && pwd -P)
    elif [ -e "$1" ]; then printf '%s/%s' "$(cd "$(dirname "$1")" && pwd -P)" "$(basename "$1")"
    fi
}

# tree_hash DIR: content hash of a skill folder, ignoring caches.
tree_hash() {
    (cd "$1" && find . -type f ! -name '*.pyc' ! -path '*/__pycache__/*' ! -path '*/.ruff_cache/*' ! -name '.DS_Store' -print0 \
        | LC_ALL=C sort -z | xargs -0 shasum -a 256 2>/dev/null | shasum -a 256 | cut -d' ' -f1)
}

launchd_loaded() { launchctl print "gui/$(id -u)/$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------- go-links
# golink_bin_ok BIN: BIN is golink built from the pinned module version (needs Go to read it).
golink_bin_ok() {
    local go got
    [ -x "$1" ] || return 1
    go="$(find_go)" || return 1
    got="$("$go" version -m "$1" 2>/dev/null | awk '$1 == "mod" && $2 == "github.com/tailscale/golink" {print $3, $4}')"
    [ "$got" = "$GOLINK_PIN $GOLINK_PIN_SUM" ]
}

# golink_log_state LOG [SKIP_LINES]: what the newest start of golink in LOG has reached.
# Prints "up", or "url <sign-in URL>" while the node waits to be added to a tailnet, or nothing.
golink_log_state() {
    [ -f "$1" ] || return 0
    awk -v skip="${2:-0}" 'NR <= skip {next}
        /tsnet starting with hostname/ {state = ""; url = ""}
        /or go to: https:/ {url = $NF; state = "url"}
        /Serving http:/ {state = "up"}
        END {if (state == "up") print "up"; else if (state == "url") print "url " url}' "$1"
}

# tailnet_go_names STATUS_JSON: MagicDNS labels of machines called go, go-1, go-2 ... in the tailnet
# (`tailscale status --json`), one per line. Tailscale appends -N when a name is already taken, and
# http://go/ only ever reaches the machine whose label is exactly "go".
tailnet_go_names() {
    printf '%s\n' "$1" | tr ',' '\n' | sed -n -E 's/.*"DNSName"[[:space:]]*:[[:space:]]*"(go(-[0-9]+)?)\..*/\1/p' | sort -u
}

# golink_export: every link as JSON lines (golink's own backup format). Reading it counts no clicks.
golink_export() { curl -s -L -m "${HTTP_TIMEOUT:-8}" "$GOLINK_URL/.export" 2>/dev/null; }

# golink_long EXPORT SHORT: where SHORT points ("" when there is no such link).
golink_long() {
    printf '%s\n' "$1" | grep -F "\"Short\":\"$2\"," | head -1 | json_get Long || true
}

# golink_put SHORT LONG: create or repoint one link through golink's HTTP API. The Sec-Golink header
# is golink's documented way for a non-browser client to save a link; the tailnet identifies the caller.
golink_put() {
    run curl -fsS -m 20 -o /dev/null -L --post301 --post302 -H 'Sec-Golink: 1' \
        --data-urlencode "short=$1" --data-urlencode "long=$2" "$GOLINK_URL/"
}

# golink_sync_links HOST: make every default link point at https://HOST<path>. A link that already
# does is left alone, so re-running changes nothing. Returns the number of links that failed.
golink_sync_links() {
    local host="$1" links pair short want got failed=0
    links="$(golink_export || true)"
    for pair in $GOLINK_LINKS; do
        short="${pair%%=*}"; want="https://$host${pair#*=}"
        got="$(golink_long "$links" "$short")"
        if [ "$got" = "$want" ]; then ok "go/$short 已存在" "go/$short -> $want"
        elif golink_put "$short" "$want"; then
            [ "$DRY_RUN" = true ] || ok "go/$short 已设置" "go/$short -> $want${got:+ (was $got)}"
        else
            failed=$((failed + 1))
            warn "go/$short 没有保存成功" "go/$short was not saved (if it belongs to another user, edit it at $GOLINK_URL/.detail/$short)"
        fi
    done
    return "$failed"
}

# ---------------------------------------------------------------- linking
# link_dir LINK TARGET: make LINK a symlink to TARGET. A real directory or a
# wrong link in the way is moved into BACKUP_DIR, never deleted.
link_dir() {
    local link="$1" target="$2" current
    if [ -L "$link" ]; then
        current="$(readlink "$link")"
        if [ "$current" = "$target" ]; then return 0; fi
        run rm "$link"
    elif [ -e "$link" ]; then
        warn "$link 是一个真实目录（旧副本），移到备份后改为链接" "$link is a real directory (stale copy); moving it to the backup folder and linking instead"
        run mkdir -p "$BACKUP_DIR"
        run mv "$link" "$BACKUP_DIR/$(basename "$(dirname "$link")")-$(basename "$link")"
    fi
    run mkdir -p "$(dirname "$link")"
    run ln -s "$target" "$link"
}

# Link the eight plugins and the seven Webapp UIs exactly as on the owner's Mac:
#   ~/.hermes/plugins/<name>          -> <this checkout>/plugins/<name>
#   ~/.hermes/desktop-plugins/<name>  -> ~/.hermes/plugins/<name>/<ui folder>
link_portal_plugins() {
    local name pair sub
    for name in $PORTAL_PLUGINS; do
        [ -d "$REPO_REAL/plugins/$name" ] || die "仓库里缺少插件 $name" "plugin $name is missing from $REPO_REAL/plugins"
        link_dir "$HERMES_HOME/plugins/$name" "$PORTAL/plugins/$name"
    done
    for pair in $PORTAL_UIS; do
        name="${pair%%:*}"; sub="${pair##*:}"
        link_dir "$HERMES_HOME/desktop-plugins/$name" "$HERMES_HOME/plugins/$name/$sub"
    done
    # The CLIs the skills call.
    run mkdir -p "$HOME/.local/bin"
    link_dir "$HOME/.local/bin/hub" "$HERMES_HOME/plugins/hub/bin/hub"
    link_dir "$HOME/.local/bin/workshop" "$HERMES_HOME/plugins/workshop/bin/workshop"
}

# render_template FILE: print FILE with {{OWNER_NAME}} filled in.
render_template() {
    local text
    text="$(cat "$1")"
    printf '%s\n' "${text//\{\{OWNER_NAME\}\}/$OWNER_NAME}"
}

# write_portal_settings: create $HERMES_HOME/portal.yaml (the owner settings the plugins read)
# from the template with the owner's name. An existing file is the user's and is never touched.
write_portal_settings() {
    local file="$HERMES_HOME/portal.yaml"
    if [ -f "$file" ]; then
        ok "portal.yaml 已存在，保留原样" "portal.yaml exists; keeping it ($file)"
        return 0
    fi
    if [ "$DRY_RUN" = true ]; then note_dry "write $file from install/templates/portal.yaml.example (owner_name filled in)"; return 0; fi
    ( umask 077; render_template "$REPO_REAL/install/templates/portal.yaml.example" > "$file" )
    ok "已写入 portal.yaml（称呼、常驻机器、语音词表都在这里改）" "wrote $file (your name; machines and voice vocabulary can be added there)"
}

# sync_hub_blocks: write the managed hermes-hub block into SOUL.md of the root and of every
# profile with plugins/hub/sync_soul.py, the same script the owner's Mac uses. Everything outside
# the markers is left as the user wrote it.
sync_hub_blocks() {
    local py
    if [ "$DRY_RUN" = true ]; then note_dry "$(show python3 "$REPO_REAL/plugins/hub/sync_soul.py")   # the managed hermes-hub block in every SOUL.md"; return 0; fi
    py="$(hermes_python || command -v python3 || true)"
    [ -n "$py" ] || die "找不到 Python" "no Python interpreter found to run plugins/hub/sync_soul.py"
    HERMES_BIN="${HERMES_CMD:-}" "$py" "$REPO_REAL/plugins/hub/sync_soul.py"
}

# sync_router_key ENV_FILE: copy LITELLM_MASTER_KEY from the router's .env into a
# Hermes .env (0600). The value is never printed and never passed as an argument.
sync_router_key() {
    local target="$1" source="$REPO_REAL/litellm/.env" tmp
    if [ "$DRY_RUN" = true ]; then note_dry "copy LITELLM_MASTER_KEY from $source into $target (0600, value not shown)"; return 0; fi
    grep -q '^LITELLM_MASTER_KEY=..*' "$source" 2>/dev/null || die "$source 里没有 LITELLM_MASTER_KEY" "LITELLM_MASTER_KEY is not set in $source (run the router stage first)"
    ( umask 077
      tmp="$(mktemp "${target}.XXXXXX")"
      [ -f "$target" ] && grep -v '^LITELLM_MASTER_KEY=' "$target" > "$tmp"
      grep -m1 '^LITELLM_MASTER_KEY=' "$source" >> "$tmp"
      if [ -f "$target" ] && cmp -s "$tmp" "$target"; then rm -f "$tmp"; else mv "$tmp" "$target"; fi
      chmod 600 "$target" )
}
