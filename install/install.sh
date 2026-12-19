#!/usr/bin/env bash
# Hermes portal installer for macOS (Apple Silicon).
# Idempotent: safe to run again after `git pull`. Run `install/install.sh --help`.
set -euo pipefail

# shellcheck source=install/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"
lib_init_paths

STAGES="prereqs hermes plugins router config profiles skills language region signin tailscale golinks awake doctor"

MIRROR="auto"        # cn | none | auto (probe reachability)
LANG_CHOICE="zh"     # zh | en
REGION="china"       # china | home | relay
WORKERS=3
OWNER_NAME=""
ASSUME_YES=false     # never prompt; interactive stages are skipped and listed at the end
NO_SERVICES=false    # write files but do not load launchd jobs / restart the gateway (testing)
SKIP_BROWSER=false
FORCE_SKILLS=false
ONLY=""
SKIP=""
FROM=""
NEEDS_HUMAN=""

usage() {
    cat <<EOF
Hermes portal installer / Hermes 门户安装脚本

  install/install.sh [options]

  --mirror cn|none|auto   Package sources. cn = mainland mirrors; auto (default) tests
                          whether GitHub answers and picks. / 软件源，默认自动探测
  --lang zh|en            Interface language (default zh) / 界面语言
  --region china|home|relay
                          Model router mode (default china) / 模型路由模式
  --owner-name NAME       The name your agents call you (asked once otherwise) / 你的称呼
  --workers N             How many team-worker profiles (default 3) / 通用助手数量
  --only a,b              Run only these stages / 只运行这些步骤
  --skip a,b              Skip these stages / 跳过这些步骤
  --from STAGE            Start at this stage / 从这一步开始
  --list-stages           Print the stage names and exit / 列出步骤
  --dry-run               Print every action, change nothing / 只打印不执行
  --yes                   Never ask; interactive steps are skipped and listed / 不提问
  --skip-browser          Do not download Hermes's Chromium (slow in China) / 不下载浏览器
  --force-skills          Replace skills you edited (a backup is kept) / 覆盖你改过的技能
  --no-services           Do not load launchd jobs or restart anything (testing) / 不动后台服务
  -h, --help

Stages / 步骤: $STAGES
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --mirror|--lang|--region|--owner-name|--workers|--only|--skip|--from)
            [ $# -ge 2 ] || die "$1 需要一个值" "$1 needs a value"
            case "$1" in
                --mirror) MIRROR="$2" ;;
                --lang) LANG_CHOICE="$2" ;;
                --region) REGION="$2" ;;
                --owner-name) OWNER_NAME="$2" ;;
                --workers) WORKERS="$2" ;;
                --only) ONLY="$2" ;;
                --skip) SKIP="$2" ;;
                --from) FROM="$2" ;;
            esac
            shift 2 ;;
        --list-stages) printf '%s\n' $STAGES; exit 0 ;;
        --dry-run) DRY_RUN=true; shift ;;
        --yes) ASSUME_YES=true; shift ;;
        --skip-browser) SKIP_BROWSER=true; shift ;;
        --force-skills) FORCE_SKILLS=true; shift ;;
        --no-services) NO_SERVICES=true; shift ;;
        -h|--help) usage; exit 0 ;;
        --password*|--pass*) die "本脚本不接受密码参数，密码只在 Hermes 自己的提示里输入" "this script never takes a password as an argument; you type it at Hermes's own prompt" ;;
        *) usage >&2; die "未知参数 $1" "unknown option: $1" ;;
    esac
done

case "$MIRROR" in cn|none|auto) ;; *) die "--mirror 只能是 cn、none 或 auto" "--mirror must be cn, none or auto" ;; esac
case "$LANG_CHOICE" in zh|en) ;; *) die "--lang 只能是 zh 或 en" "--lang must be zh or en" ;; esac
case "$REGION" in china|home|relay) ;; *) die "--region 只能是 china、home 或 relay" "--region must be china, home or relay" ;; esac
case "$WORKERS" in ''|*[!0-9]*) die "--workers 必须是数字" "--workers must be a number" ;; esac
for _s in $(printf '%s' "$ONLY,$SKIP,$FROM" | tr ',' ' '); do
    case " $STAGES " in *" $_s "*) ;; *) die "没有这个步骤：$_s" "unknown stage: $_s (see --list-stages)" ;; esac
done

[ "$(uname -s)" = Darwin ] || die "这个脚本只支持 macOS" "this installer is for macOS only"
[ "$(uname -m)" = arm64 ] || warn "这台 Mac 不是 Apple 芯片，脚本没有在 Intel 上测试过" "not Apple Silicon: untested on Intel Macs"
[ "$(id -u)" -ne 0 ] || die "不要用 sudo 运行；需要管理员密码时脚本会先说明" "do not run with sudo; the script explains before anything asks for your password"

BACKUP_DIR="$HERMES_HOME/backups/portal-install-$(date +%Y%m%d-%H%M%S)"
interactive() { [ "$ASSUME_YES" = false ] && [ "$DRY_RUN" = false ] && [ -t 0 ] && [ -t 1 ]; }
needs_human() { NEEDS_HUMAN="$NEEDS_HUMAN$1"$'\n'; }
need_hermes() {
    HERMES_CMD="$(find_hermes || true)"
    if [ -z "$HERMES_CMD" ]; then
        [ "$DRY_RUN" = true ] || die "找不到 hermes 命令，请先运行 hermes 步骤" "hermes is not installed; run the hermes stage first"
        HERMES_CMD="$HOME/.local/bin/hermes"
    fi
}
# cfg KEY VALUE [PROFILE]: set one Hermes config value, only when it differs.
cfg() {
    local key="$1" value="$2" profile="${3:-}" current
    if [ -n "$profile" ]; then
        current="$("$HERMES_CMD" -p "$profile" config get "$key" 2>/dev/null || true)"
        [ "$current" = "$value" ] || run "$HERMES_CMD" -p "$profile" config set "$key" "$value"
    else
        current="$("$HERMES_CMD" config get "$key" 2>/dev/null || true)"
        [ "$current" = "$value" ] || run "$HERMES_CMD" config set "$key" "$value"
    fi
}
restart_gateway() {
    if [ "$NO_SERVICES" = true ]; then say "已跳过重启网关（--no-services）" "gateway restart skipped (--no-services)"; return 0; fi
    if launchd_loaded "$GATEWAY_LABEL"; then run "$HERMES_CMD" gateway restart
    else run "$HERMES_CMD" gateway install --if-missing --start-now --start-on-login; fi
}

# ---------------------------------------------------------------- mirrors
# Sources (checked 2026-12-18, see README): TUNA Homebrew help
# https://mirrors.tuna.tsinghua.edu.cn/help/homebrew/ , uv environment reference
# https://docs.astral.sh/uv/reference/environment/ , https://npmmirror.com/ .
probe() { [ "$(http_code "$1" -L)" != 000 ]; }
resolve_mirror() {
    if [ "$MIRROR" = auto ]; then
        say "正在探测网络：GitHub 能不能直连" "probing the network: can this Mac reach GitHub directly"
        local gh=ok raw=ok
        HTTP_TIMEOUT=8 probe "https://github.com/NousResearch/hermes-agent.git/info/refs?service=git-upload-pack" || gh=fail
        HTTP_TIMEOUT=8 probe "https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh" || raw=fail
        printf '    github.com: %s    raw.githubusercontent.com: %s\n' "$gh" "$raw"
        if [ "$gh" = ok ] && [ "$raw" = ok ]; then MIRROR=none; else MIRROR=cn; fi
    fi
    if [ "$MIRROR" = cn ]; then
        say "使用国内镜像（清华 Homebrew / PyPI、npmmirror、南京大学 Python）" "using mainland mirrors (TUNA Homebrew + PyPI, npmmirror, NJU Python builds)"
        export HOMEBREW_BREW_GIT_REMOTE="https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/brew.git"
        export HOMEBREW_API_DOMAIN="https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles/api"
        export HOMEBREW_BOTTLE_DOMAIN="https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles"
        export HOMEBREW_PIP_INDEX_URL="https://pypi.tuna.tsinghua.edu.cn/simple"
        export UV_DEFAULT_INDEX="https://pypi.tuna.tsinghua.edu.cn/simple"
        export UV_PYTHON_INSTALL_MIRROR="https://mirror.nju.edu.cn/github-release/astral-sh/python-build-standalone"
        export UV_HTTP_TIMEOUT=120
        export npm_config_registry="https://registry.npmmirror.com"
        export PLAYWRIGHT_DOWNLOAD_HOST="https://npmmirror.com/mirrors/playwright/"
        export ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
    else
        say "使用默认软件源（不走镜像）" "using the default sources (no mirrors)"
    fi
    export HOMEBREW_NO_AUTO_UPDATE=1
}

# ---------------------------------------------------------------- stages
stage_prereqs() {
    say "检查基础工具：Homebrew、git、uv、node、Tailscale" "checking prerequisites: Homebrew, git, uv, node, Tailscale"
    if ! xcode-select -p >/dev/null 2>&1; then
        say "需要 Apple 命令行工具（自带 git）：请在弹出的窗口里点“安装”，装完再运行本脚本" "Apple's Command Line Tools (git) are needed: click Install in the dialog, then run this script again"
        run xcode-select --install || true
        [ "$DRY_RUN" = true ] || die "等命令行工具装完后重新运行" "re-run this installer when the Command Line Tools have finished installing"
    fi
    if ! have brew && [ -x /opt/homebrew/bin/brew ]; then eval "$(/opt/homebrew/bin/brew shellenv)"; fi
    if ! have brew; then
        say "安装 Homebrew。它会要一次本机登录密码（sudo），用来创建 /opt/homebrew；这是整个安装里除“保持唤醒”外唯一需要管理员密码的地方" \
            "installing Homebrew. It asks for this Mac's login password once (sudo) to create /opt/homebrew; apart from the keep-awake step this is the only place that needs an administrator password"
        local tmp; tmp="$(mktemp -d)"
        if [ "$MIRROR" = cn ]; then
            run git clone --depth=1 https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/install.git "$tmp/brew-install"
            run /bin/bash "$tmp/brew-install/install.sh"
        else
            run curl -fsSL -o "$tmp/install.sh" https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh
            run /bin/bash "$tmp/install.sh"
        fi
        [ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
        if [ "$DRY_RUN" = false ] && ! grep -q 'brew shellenv' "$HOME/.zprofile" 2>/dev/null; then
            printf '\neval "$(/opt/homebrew/bin/brew shellenv)"\n' >> "$HOME/.zprofile"
            ok "已把 Homebrew 加进 ~/.zprofile" "added Homebrew to ~/.zprofile"
        fi
    fi
    if [ "$MIRROR" = cn ] && [ "$DRY_RUN" = false ] && ! grep -q 'HOMEBREW_API_DOMAIN' "$HOME/.zprofile" 2>/dev/null; then
        {
            printf '\n# Homebrew mainland mirror (added by hermes-portal install.sh; delete these lines to undo)\n'
            printf 'export HOMEBREW_BREW_GIT_REMOTE="%s"\nexport HOMEBREW_API_DOMAIN="%s"\nexport HOMEBREW_BOTTLE_DOMAIN="%s"\n' \
                "$HOMEBREW_BREW_GIT_REMOTE" "$HOMEBREW_API_DOMAIN" "$HOMEBREW_BOTTLE_DOMAIN"
        } >> "$HOME/.zprofile"
        ok "已把 Homebrew 镜像设置写进 ~/.zprofile" "saved the Homebrew mirror settings in ~/.zprofile"
    fi
    local tool
    for tool in git uv node; do
        if have "$tool"; then ok "$tool 已安装" "$tool present: $(command -v "$tool")"
        else run brew install "$tool"; fi
    done
    if [ "$MIRROR" = cn ] && have npm && [ "$(npm config get registry 2>/dev/null)" != "https://registry.npmmirror.com" ] \
        && [ "$(npm config get registry 2>/dev/null)" != "https://registry.npmmirror.com/" ]; then
        run npm config set registry https://registry.npmmirror.com
    fi
    if find_tailscale >/dev/null; then ok "Tailscale 已安装" "Tailscale present: $(find_tailscale)"
    else
        say "安装 Tailscale（官网的独立版，不需要 App Store；安装包会要一次登录密码）" \
            "installing Tailscale (the Standalone build, no App Store needed; its package asks for your login password once)"
        run brew install --cask tailscale-app || {
            warn "Homebrew 没装上 Tailscale" "Homebrew could not install Tailscale"
            needs_human "Download Tailscale-*-macos.pkg from https://pkgs.tailscale.com/stable/#macos, open it, then run: install/install.sh --only tailscale / 从 pkgs.tailscale.com 下载 macOS 安装包，装好后运行 install/install.sh --only tailscale"
        }
    fi
}

# pick_hermes_source DIR: find a source that can serve the pinned commit, leave
# the official install.sh of that commit in DIR, set HERMES_SOURCE.
# A proxy cannot alter the code: the commit id is a hash of the whole tree.
pick_hermes_source() {
    local dir="$1" url candidates
    candidates="${HERMES_REPO_URL:-}"
    if [ "$MIRROR" = cn ]; then
        candidates="$candidates https://gh-proxy.com/$HERMES_OFFICIAL_REPO https://gitcode.com/GitHub_Trending/he/hermes-agent.git $HERMES_OFFICIAL_REPO"
    else
        candidates="$candidates $HERMES_OFFICIAL_REPO"
    fi
    git -C "$dir" init -q
    for url in $candidates; do
        say "试试从这里取 Hermes 源码：$url" "trying Hermes source: $url"
        if GIT_TERMINAL_PROMPT=0 git -C "$dir" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=30 fetch -q --depth 1 "$url" "$HERMES_PIN_COMMIT" 2>"$dir/fetch.err" \
            && [ "$(git -C "$dir" rev-parse FETCH_HEAD)" = "$HERMES_PIN_COMMIT" ] \
            && git -C "$dir" show "FETCH_HEAD:scripts/install.sh" > "$dir/hermes-install.sh"; then
            HERMES_SOURCE="$url"
            return 0
        fi
        warn "这个源不行" "not usable: $(tail -1 "$dir/fetch.err" 2>/dev/null)"
    done
    return 1
}

stage_hermes() {
    say "安装 Hermes Agent，固定在 ${HERMES_PIN_LABEL}（${HERMES_PIN_COMMIT:0:10}）" "installing Hermes Agent pinned at $HERMES_PIN_LABEL (${HERMES_PIN_COMMIT:0:10})"
    local dir="$HERMES_HOME/hermes-agent" head=""
    [ -d "$dir/.git" ] && head="$(git -C "$dir" rev-parse HEAD 2>/dev/null || true)"
    if [ "$head" = "$HERMES_PIN_COMMIT" ] && [ -n "$(find_hermes || true)" ]; then
        ok "Hermes 已经在固定版本上" "Hermes is already at the pinned commit"
    elif [ -n "$head" ] && [ "$head" != "$HERMES_PIN_COMMIT" ] && [ -z "${HERMES_REPIN:-}" ]; then
        warn "这台机器已有另一个版本的 Hermes（${head:0:10}），没有动它" "a different Hermes version is installed (${head:0:10}); left as it is"
        needs_human "Hermes is at ${head:0:10}, not the tested pin ${HERMES_PIN_COMMIT:0:10}. To move it: HERMES_REPIN=1 install/install.sh --only hermes / 想换到测试过的版本就运行这条命令"
    else
        local tmp args
        tmp="$(mktemp -d)"
        if [ "$DRY_RUN" = true ]; then
            note_dry "git fetch --depth 1 <first reachable source> $HERMES_PIN_COMMIT   # sources tried in order: \$HERMES_REPO_URL, $( [ "$MIRROR" = cn ] && printf 'gh-proxy.com, gitcode.com, ' )github.com"
            note_dry "git show FETCH_HEAD:scripts/install.sh > $tmp/hermes-install.sh   # the official installer of that exact commit"
            HERMES_SOURCE="<source>"
        else
            pick_hermes_source "$tmp" || die "所有源都取不到 Hermes 源码" "no source could serve commit $HERMES_PIN_COMMIT; set HERMES_REPO_URL=<git url of a mirror> and re-run"
            ok "使用源：$HERMES_SOURCE" "source: $HERMES_SOURCE"
        fi
        args="--commit $HERMES_PIN_COMMIT --hermes-home $HERMES_HOME --non-interactive"
        [ "$SKIP_BROWSER" = false ] || args="$args --skip-browser"
        # shellcheck disable=SC2086
        HERMES_REPO_URL="$HERMES_SOURCE" run /bin/bash "$tmp/hermes-install.sh" $args
    fi
    need_hermes
    run "$HERMES_CMD" --version
}

stage_plugins() {
    say "把插件和界面链接进 Hermes，并启用" "linking the plugins and their Webapp UIs into Hermes and enabling them"
    need_hermes
    link_portal_plugins
    local name enabled
    enabled="$("$HERMES_CMD" config get plugins.enabled 2>/dev/null || true)"
    for name in $PORTAL_PLUGINS; do
        case "$enabled" in
            *"'$name'"*|*"\"$name\""*|*"- $name"*) ;;
            *) run "$HERMES_CMD" plugins enable "$name" --no-allow-tool-override ;;
        esac
    done
    ok "插件已链接并启用" "plugins linked and enabled"
}

stage_router() {
    say "安装模型路由 LiteLLM（本机 127.0.0.1:${ROUTER_PORT}）" "setting up the LiteLLM model router (127.0.0.1:$ROUTER_PORT)"
    local uv env="$REPO_REAL/litellm/.env" plist="$LAUNCH_AGENTS/$LITELLM_LABEL.plist" tmp
    uv="$(find_uv || true)"; [ -n "$uv" ] || { [ "$DRY_RUN" = true ] && uv=uv || die "找不到 uv" "uv not found; run the prereqs stage"; }
    if [ -x "$HOME/.local/bin/litellm" ] && contains "$("$HOME/.local/bin/litellm" --version 2>/dev/null || true)" "$LITELLM_PIN"; then
        ok "LiteLLM $LITELLM_PIN 已安装" "LiteLLM $LITELLM_PIN present"
    else
        run "$uv" tool install --force "litellm[proxy]==$LITELLM_PIN"
    fi
    if [ -f "$env" ] && grep -q '^LITELLM_MASTER_KEY=..*' "$env"; then
        ok "litellm/.env 已存在，保留原样" "litellm/.env exists; keeping it"
    elif [ "$DRY_RUN" = true ]; then
        note_dry "create $env from .env.example with a new random LITELLM_MASTER_KEY, chmod 600 (value not shown)"
    else
        ( umask 077
          tmp="$(mktemp "$env.XXXXXX")"
          if [ -f "$env" ]; then grep -v '^LITELLM_MASTER_KEY=' "$env" > "$tmp" || true
          elif [ -f "$REPO_REAL/litellm/.env.example" ]; then grep -v '^LITELLM_MASTER_KEY=' "$REPO_REAL/litellm/.env.example" > "$tmp" || true
          fi
          printf 'LITELLM_MASTER_KEY=sk-%s\n' "$(openssl rand -hex 24)" >> "$tmp"
          mv "$tmp" "$env"; chmod 600 "$env" )
        ok "已生成 litellm/.env（权限 600，含一把新的路由密钥）" "created litellm/.env (mode 600) with a fresh router key"
    fi
    # LiteLLM fetches its price table from raw.githubusercontent.com at start-up; use the bundled copy.
    if [ "$MIRROR" = cn ] && [ "$DRY_RUN" = false ] && ! grep -q '^LITELLM_LOCAL_MODEL_COST_MAP=' "$env"; then
        printf 'LITELLM_LOCAL_MODEL_COST_MAP=True\n' >> "$env"
    fi
    run mkdir -p "$REPO_REAL/litellm/var" "$LAUNCH_AGENTS"
    if [ "$DRY_RUN" = true ]; then
        note_dry "render install/templates/launchd/hermes-litellm.plist.template -> $plist (REPO=$PORTAL)"
    else
        tmp="$(mktemp)"
        sed -e "s|{{LABEL}}|$LITELLM_LABEL|g" -e "s|{{REPO}}|$PORTAL|g" "$REPO_REAL/install/templates/launchd/hermes-litellm.plist.template" > "$tmp"
        if [ -f "$plist" ] && cmp -s "$tmp" "$plist"; then rm -f "$tmp"; else mv "$tmp" "$plist"; PLIST_CHANGED=true; fi
    fi
    if [ "$NO_SERVICES" = true ]; then
        say "已跳过加载后台服务（--no-services）" "launchd load skipped (--no-services)"
    elif launchd_loaded "$LITELLM_LABEL" && [ "${PLIST_CHANGED:-false}" = false ]; then
        ok "路由服务已在运行" "router job already loaded"
    else
        launchd_loaded "$LITELLM_LABEL" && run launchctl bootout "gui/$(id -u)/$LITELLM_LABEL"
        run launchctl bootstrap "gui/$(id -u)" "$plist"
    fi
    if [ -f "$REPO_REAL/litellm/channels.py" ] && [ -f "$REPO_REAL/litellm/catalog.toml" ]; then
        (cd "$REPO_REAL/litellm" && "$uv" run channels.py list 2>/dev/null) || true
        if interactive; then
            say "现在可以添加模型服务商的密钥（看 litellm/README.zh-CN.md）。输入上面列表里的服务商名字，直接回车跳过；密钥由 channels.py 自己隐藏输入" \
                "add a model provider key now (see litellm/README.zh-CN.md). Type a provider name from the list above, or press Enter to skip; channels.py itself prompts for the key, hidden"
            local provider
            while :; do
                printf '  provider / 服务商> '; read -r provider || provider=""
                [ -n "$provider" ] || break
                (cd "$REPO_REAL/litellm" && "$uv" run channels.py add "$provider" --no-restart) || warn "没有保存 $provider" "$provider was not saved"
            done
        fi
        # `channels.py list` prints: provider, key (set or -), region, label.
        local want_region='.'; [ "$REGION" != china ] || want_region='^(cn|local)$'
        if ! (cd "$REPO_REAL/litellm" && "$uv" run channels.py list 2>/dev/null | awk -v r="$want_region" '$2 == "set" && $3 ~ r {found=1} END {exit !found}'); then
            needs_human "Add a model key: cd $REPO_REAL/litellm && uv run channels.py add <provider>   (then: uv run channels.py mode $REGION) / 添加模型密钥，见 litellm/README.zh-CN.md"
        fi
    else
        needs_human "litellm/channels.py or catalog.toml is missing in this checkout: put provider keys in $REPO_REAL/litellm/.env by hand, then: launchctl kickstart -k gui/\$(id -u)/$LITELLM_LABEL / 仓库里还没有 channels 工具，需手动把密钥写进 litellm/.env"
    fi
}

stage_config() {
    say "让 Hermes 走本机路由，并打开 Webapp" "pointing Hermes at the local router and switching the Webapp on"
    need_hermes
    cfg model.default auto
    cfg model.provider custom:autoroute
    cfg providers.autoroute.name "Auto Router (LiteLLM)"
    cfg providers.autoroute.api "http://127.0.0.1:$ROUTER_PORT/v1"
    cfg providers.autoroute.key_env LITELLM_MASTER_KEY
    cfg providers.autoroute.transport chat_completions
    cfg providers.autoroute.default_model auto
    cfg providers.autoroute.context_length 400000
    cfg providers.autoroute.session_affinity_header X-Session-Id
    cfg gateway.multiplex_profiles true
    cfg webapp.enabled true
    sync_router_key "$HERMES_HOME/.env"
    run "$HERMES_CMD" webapp --build-only
    restart_gateway
}

# make_profile NAME TEMPLATE
make_profile() {
    local name="$1" tpl="$REPO_REAL/install/templates/profiles/$2" home="$HERMES_HOME/profiles/$1" desc fresh=false
    desc="$(render_template "$tpl/description.txt")"
    if [ ! -f "$home/config.yaml" ]; then
        run "$HERMES_CMD" profile create "$name" --no-alias --description "$desc"
        fresh=true
    fi
    if [ "$fresh" = true ]; then
        if [ "$DRY_RUN" = true ]; then
            note_dry "write $home/config.yaml and SOUL.md from install/templates/profiles/$2 (owner name filled in)"
        else
            cp "$tpl/config.yaml" "$home/config.yaml"; chmod 600 "$home/config.yaml"
            render_template "$tpl/SOUL.md" > "$home/SOUL.md"
        fi
    else
        say "档案 $name 已存在：保留你的 config.yaml 和 SOUL.md，只刷新共享记忆段落" "profile $name exists: keeping its config.yaml and SOUL.md, refreshing only the managed hub block"
    fi
    sync_router_key "$home/.env"
    link_dir "$home/plugins/hub" "$HERMES_HOME/plugins/hub"
    # One shared memory folder, as on the owner's Mac. Only an empty folder is replaced.
    if [ ! -L "$home/memories" ] && { [ ! -e "$home/memories" ] || [ -z "$(ls -A "$home/memories" 2>/dev/null)" ]; }; then
        [ -d "$home/memories" ] && run rmdir "$home/memories"
        run ln -s "$HERMES_HOME/memories" "$home/memories"
    fi
    if [ "$fresh" = false ] && [ "$DRY_RUN" = false ] && ! grep -q '^[[:space:]]*- hub[[:space:]]*$' "$home/config.yaml"; then
        run "$HERMES_CMD" -p "$name" plugins enable hub --no-allow-tool-override
    fi
}

stage_profiles() {
    say "创建助手档案：assistant、manager、phone-manager、模板、$WORKERS 个 team-worker、team-reviewer" \
        "creating the agent profiles: assistant, manager, phone-manager, templates, $WORKERS team-workers, team-reviewer"
    need_hermes
    run mkdir -p "$STATE_DIR" "$HERMES_HOME/memories"
    if [ -z "$OWNER_NAME" ] && [ -f "$STATE_DIR/owner-name" ]; then OWNER_NAME="$(cat "$STATE_DIR/owner-name")"; fi
    if [ -z "$OWNER_NAME" ]; then
        local default; default="$(id -F 2>/dev/null || id -un)"
        if interactive; then
            say "助手们怎么称呼你？（只问这一次，会写进它们的角色说明）" "what should your agents call you? (asked once; it goes into their role notes)"
            printf '  name / 称呼 [%s]> ' "$default"; read -r OWNER_NAME || OWNER_NAME=""
        fi
        OWNER_NAME="${OWNER_NAME:-$default}"
    fi
    case "$OWNER_NAME" in *[\&\\/\|\"]*|*$'\n'*) die "称呼里不能有 & \\ / | \" 这些符号" "the name cannot contain & \\ / | \"" ;; esac
    [ "$DRY_RUN" = true ] || printf '%s\n' "$OWNER_NAME" > "$STATE_DIR/owner-name"
    write_portal_settings
    local p i
    for p in assistant manager phone-manager template-manager template-worker team-reviewer; do make_profile "$p" "$p"; done
    i=1; while [ "$i" -le "$WORKERS" ]; do make_profile "team-worker-$i" team-worker; i=$((i + 1)); done
    sync_hub_blocks
    ok "档案就绪" "profiles ready"
}

stage_skills() {
    say "安装本门户自带的技能（你改过的不会被覆盖）" "installing the portal's own skills (ones you edited are not overwritten)"
    local manifest="$STATE_DIR/skills.manifest" src rel dest new old recorded
    run mkdir -p "$STATE_DIR" "$HERMES_HOME/skills"
    [ -f "$manifest" ] || { [ "$DRY_RUN" = true ] || : > "$manifest"; }
    for src in "$REPO_REAL"/skills/*/*/; do
        [ -f "$src/SKILL.md" ] || continue
        src="${src%/}"; rel="${src#"$REPO_REAL"/skills/}"; dest="$HERMES_HOME/skills/$rel"
        new="$(tree_hash "$src")"
        recorded="$(grep "^$rel " "$manifest" 2>/dev/null | tail -1 | cut -d' ' -f2 || true)"
        if [ ! -e "$dest" ]; then
            run mkdir -p "$(dirname "$dest")"; run cp -R "$src" "$dest"
            ok "已安装 $rel" "installed $rel"
        else
            old="$(tree_hash "$dest")"
            if [ "$old" = "$new" ]; then ok "$rel 已是最新" "$rel is up to date"
            elif [ "$old" = "$recorded" ] || [ "$FORCE_SKILLS" = true ]; then
                run mkdir -p "$BACKUP_DIR/skills/$(dirname "$rel")"
                run mv "$dest" "$BACKUP_DIR/skills/$rel"; run cp -R "$src" "$dest"
                ok "已更新 ${rel}（旧版本在 $BACKUP_DIR/skills/${rel}）" "updated $rel (previous copy kept in $BACKUP_DIR/skills/$rel)"
            else
                warn "$rel 被你改过，保留你的版本；新版本在 $src" "$rel differs from what this installer put there: kept yours. New version: $src (use --force-skills to replace; a backup is made)"
                continue
            fi
        fi
        if [ "$DRY_RUN" = false ]; then
            { grep -v "^$rel " "$manifest" || true; printf '%s %s\n' "$rel" "$new"; } > "$manifest.tmp" && mv "$manifest.tmp" "$manifest"
        fi
    done
}

stage_language() {
    say "把界面语言设为 ${LANG_CHOICE}（Hermes 和各插件都看 display.language）" "setting the interface language to $LANG_CHOICE (Hermes and the plugins read display.language)"
    need_hermes
    cfg display.language "$LANG_CHOICE"
    local p
    for p in "$HERMES_HOME"/profiles/*/; do
        [ -f "$p/config.yaml" ] || continue
        cfg display.language "$LANG_CHOICE" "$(basename "$p")"
    done
    [ "${IN_LADDER:-false}" = true ] || restart_gateway
}

stage_region() {
    say "把模型路由切到 $REGION 模式" "switching the model router to $REGION mode"
    local uv; uv="$(find_uv || true)"
    if [ ! -f "$REPO_REAL/litellm/channels.py" ] || [ ! -f "$REPO_REAL/litellm/catalog.toml" ]; then
        warn "仓库里没有 channels.py / catalog.toml，路由保持默认配置" "channels.py or catalog.toml not present; the router keeps its tracked config"
        needs_human "Router mode was not set (no channels CLI in this checkout). After pulling a version that has it: cd $REPO_REAL/litellm && uv run channels.py mode $REGION / 路由模式未设置"
        return 0
    fi
    if [ "$NO_SERVICES" = true ]; then say "已跳过（--no-services）" "skipped (--no-services): channels.py restarts the router"; return 0; fi
    if [ "$DRY_RUN" = true ]; then note_dry "(cd $REPO_REAL/litellm && uv run channels.py mode $REGION)"; return 0; fi
    if (cd "$REPO_REAL/litellm" && "$uv" run channels.py mode "$REGION"); then
        ok "路由模式：$REGION" "router mode: $REGION"
    else
        warn "模式没有切换成功（多半是还没添加可用的模型密钥）" "the mode was not applied (usually: no usable provider key yet)"
        needs_human "cd $REPO_REAL/litellm && uv run channels.py add <provider> && uv run channels.py mode $REGION / 先添加模型密钥，再切换模式"
    fi
}

stage_signin() {
    say "设置 Webapp 的登录用户名和密码（由 Hermes 自己提问，本脚本看不到也不保存密码）" \
        "setting the Webapp sign-in (Hermes itself asks; this script never sees or stores the password)"
    need_hermes
    if [ -n "$("$HERMES_CMD" config get dashboard.basic_auth.password_hash 2>/dev/null || true)" ]; then
        ok "已经设置过登录密码（要改：hermes config unset dashboard.basic_auth.password_hash 后重跑这一步）" \
           "a sign-in password is already set (to change it: hermes config unset dashboard.basic_auth.password_hash, then re-run this stage)"
    elif ! interactive; then
        [ "$DRY_RUN" = false ] || note_dry "<Hermes's own Python> -c '<Hermes dashboard sign-in prompt>'   # Hermes asks: Username, Password, Confirm password"
        needs_human "Set the Webapp sign-in: install/install.sh --only signin   (you type the username and password at Hermes's prompt) / 设置 Webapp 登录密码"
        return 0
    else
        say "选 1（用户名和密码），然后输入用户名、密码、再输一次密码" "choose 1 (username & password), then type a username, a password, and the password again"
        # Hermes's own prompt (hermes_cli/main_dashboard.py), the same one `hermes dashboard --host 0.0.0.0`
        # shows, called directly so that no dashboard gets bound to a public address.
        local py; py="$(hermes_python)" || die "找不到 Hermes 的 Python" "cannot find Hermes's Python interpreter under $HERMES_HOME/hermes-agent"
        "$py" -I -c 'import sys, argparse
sys.path.insert(0, sys.argv[1])
try:
    import hermes_bootstrap
except ImportError:
    pass
import hermes_cli.dashboard_auth as auth
# Hermes skips its prompt when any sign-in provider exists, and the phone plugin registers one
# (phone-siri). No password is set yet (checked above), so ask anyway.
auth.list_providers = lambda: []
from hermes_cli.main_dashboard import _maybe_setup_dashboard_auth_interactively as ask
ask(argparse.Namespace(host="0.0.0.0"))' "$HERMES_HOME/hermes-agent"
        [ -n "$("$HERMES_CMD" config get dashboard.basic_auth.password_hash 2>/dev/null || true)" ] \
            || { needs_human "The Webapp sign-in was not set. Run: install/install.sh --only signin / 登录密码没有设置成功，重跑这一步"; return 0; }
    fi
    cfg dashboard.basic_auth.session_ttl_seconds 2592000
    [ "${IN_LADDER:-false}" = true ] || restart_gateway
}

stage_tailscale() {
    say "Tailscale：登录你自己的账号，然后把 Webapp 只开放给你自己的设备" "Tailscale: sign in to your OWN account, then serve the Webapp to your own devices only"
    need_hermes
    local ts state dns
    ts="$(find_tailscale || true)"
    if [ -z "$ts" ]; then
        if [ -d /Applications/Tailscale.app ]; then
            needs_human "Open Tailscale.app, then menu bar icon > Settings > CLI integration > Install Now; then: install/install.sh --only tailscale / 打开 Tailscale，在设置里安装命令行工具，再重跑这一步"
        else
            needs_human "Install Tailscale (https://pkgs.tailscale.com/stable/#macos), then: install/install.sh --only tailscale / 安装 Tailscale 后重跑这一步"
        fi
        [ "$DRY_RUN" = true ] && ts=tailscale || { warn "还没有 tailscale 命令" "the tailscale command is not available yet"; return 0; }
    fi
    if [ "$NO_SERVICES" = true ]; then say "已跳过（--no-services）" "skipped (--no-services)"; return 0; fi
    state="$("$ts" status --json 2>/dev/null | json_get BackendState || true)"
    if [ "$state" != Running ]; then
        [ -d /Applications/Tailscale.app ] && run open -g -a Tailscale
        say "浏览器会打开登录页：用你自己的账号登录（国内建议用微软或 Apple 账号）" "a browser sign-in page opens: use your own account (Microsoft or Apple work best from mainland China)"
        if interactive || [ "$DRY_RUN" = true ]; then run "$ts" up
        else needs_human "Sign this Mac in to Tailscale: tailscale up ; then install/install.sh --only tailscale / 登录 Tailscale"; return 0; fi
    fi
    if contains "$("$ts" serve status 2>/dev/null || true)" "127.0.0.1:$WEBAPP_PORT"; then
        ok "tailscale serve 已经在转发 Webapp" "tailscale serve already proxies the Webapp"
    elif ! run "$ts" serve --bg "$WEBAPP_PORT"; then
        warn "tailscale serve 没有成功，多半是还没在管理后台打开 HTTPS" "tailscale serve failed, usually because HTTPS is not enabled for the tailnet yet"
        needs_human "In https://login.tailscale.com/admin/dns enable MagicDNS, then HTTPS Certificates > Enable HTTPS; then: install/install.sh --only tailscale / 在 Tailscale 管理后台的 DNS 页打开 MagicDNS 和 HTTPS 证书，再重跑"
        return 0
    fi
    dns="$("$ts" status --json 2>/dev/null | json_get Self.DNSName || true)"; dns="${dns%.}"
    if [ -z "$dns" ]; then
        [ "$DRY_RUN" = true ] && dns="<this-mac>.<your-tailnet>.ts.net" || { warn "读不到这台机器的 Tailscale 名字" "could not read this machine's Tailscale name"; return 0; }
    fi
    cfg webapp.public_url "https://$dns"
    [ "${IN_LADDER:-false}" = true ] || restart_gateway
    ok "Webapp 地址：https://$dns" "Webapp address: https://$dns"
}

# golink_install BIN: build golink at the pinned version into BIN. Upstream ships no binaries.
# Mainland route (checked 2026-12-18 from outside China): modules through goproxy.cn, then Aliyun's
# proxy, checksums from sum.golang.google.cn; all three are documented at https://goproxy.cn/ ,
# https://developer.aliyun.com/mirror/goproxy and https://go.dev/ref/mod#checksum-database .
golink_install() {
    local bin="$1" go
    if golink_bin_ok "$bin"; then ok "golink $GOLINK_PIN 已安装" "golink $GOLINK_PIN present: $bin"; return 0; fi
    go="$(find_go || true)"
    if [ -z "$go" ]; then
        say "golink 没有现成的安装包，要用 Go 编译；先装 Go" "golink has no ready-made download and is built with Go; installing Go first"
        run brew install go
        go="$(find_go || true)"
        if [ -z "$go" ]; then
            [ "$DRY_RUN" = true ] || die "找不到 go 命令" "go not found after brew install go"
            go=go
        fi
    fi
    say "编译 golink ${GOLINK_PIN}（下载约 200 MB 源码，一般 2 到 5 分钟）" "building golink $GOLINK_PIN (about 200 MB of modules; usually 2 to 5 minutes)"
    run mkdir -p "$(dirname "$bin")"
    if [ "$MIRROR" = cn ]; then
        run env GOBIN="$(dirname "$bin")" GOPROXY="https://goproxy.cn|https://mirrors.aliyun.com/goproxy/|direct" GOSUMDB=sum.golang.google.cn \
            "$go" install "$GOLINK_PKG@$GOLINK_PIN"
    else
        run env GOBIN="$(dirname "$bin")" "$go" install "$GOLINK_PKG@$GOLINK_PIN"
    fi
    [ "$DRY_RUN" = true ] || golink_bin_ok "$bin" \
        || die "编译出来的 golink 不是固定的版本" "the golink that was built is not $GOLINK_PIN $GOLINK_PIN_SUM (check: go version -m $bin)"
}

stage_golinks() {
    say "go 短链接：在你的 tailnet 里加一个叫 go 的节点，之后任何设备都能用 http://go/hermes 打开看板" \
        "go-links: one more node named go in your tailnet, so every device can open the board at http://go/hermes"
    local bin="$HOME/.local/bin/golink" data="$REPO_REAL/golink" plist="$LAUNCH_AGENTS/$GOLINK_LABEL.plist"
    local log tmp ts ts_json state dns changed=false skip=0 waited=0 st url="" names code links failed=0 ip whois expiry
    log="$data/golink.log"

    golink_install "$bin"

    # The data folder holds this node's private key and the link database. It is git-ignored.
    run mkdir -p "$data" "$LAUNCH_AGENTS"
    run chmod 700 "$data"
    # golink exits at start when the -snapshot file is missing; an empty one is valid.
    [ -f "$data/links.snapshot.json" ] || run touch "$data/links.snapshot.json"
    tmp="$(mktemp)"
    sed -e "s|{{LABEL}}|$GOLINK_LABEL|g" -e "s|{{BIN}}|$bin|g" -e "s|{{DATA}}|$data|g" "$REPO_REAL/install/templates/launchd/golink.plist.template" > "$tmp"
    if [ -f "$plist" ] && cmp -s "$tmp" "$plist"; then rm -f "$tmp"
    elif [ "$DRY_RUN" = true ]; then
        rm -f "$tmp"; changed=true
        note_dry "render install/templates/launchd/golink.plist.template -> $plist (LABEL=$GOLINK_LABEL BIN=$bin DATA=$data)"
    else
        mv "$tmp" "$plist"; changed=true
        ok "已写入 launchd 配置" "wrote $plist"
    fi
    if [ "$DRY_RUN" = false ]; then mkdir -p "$STATE_DIR"; : > "$STATE_DIR/golinks"; fi
    if [ "$NO_SERVICES" = true ]; then say "已跳过加载后台服务（--no-services）" "launchd load, sign-in and links skipped (--no-services)"; return 0; fi

    # --- what golink needs from the tailnet
    ts="$(find_tailscale || true)"
    if [ -z "$ts" ]; then
        needs_human "go-links need Tailscale on this Mac first: install/install.sh --only tailscale ; then install/install.sh --only golinks / go 短链接要先装好并登录 Tailscale，再重跑 golinks 这一步"
        if [ "$DRY_RUN" = false ]; then warn "还没有 tailscale 命令" "the tailscale command is not available yet"; return 0; fi
        ts=tailscale
    fi
    ts_json="$("$ts" status --json 2>/dev/null || true)"
    state="$(printf '%s' "$ts_json" | json_get BackendState || true)"
    if [ "$state" != Running ] && [ "$DRY_RUN" = false ]; then
        warn "这台 Mac 还没登录 Tailscale" "this Mac is not signed in to Tailscale (state: ${state:-not running})"
        needs_human "Sign this Mac in to Tailscale first (install/install.sh --only tailscale), then: install/install.sh --only golinks / 先登录 Tailscale，再重跑 golinks 这一步"
        return 0
    fi
    if [ "$(printf '%s' "$ts_json" | json_get CurrentTailnet.MagicDNSEnabled || true)" != true ] && [ "$DRY_RUN" = false ]; then
        warn "你的 tailnet 没有打开 MagicDNS：没有它，设备认不出 go 这个名字，http://go/ 打不开" \
             "MagicDNS is off for this tailnet: without it no device can resolve the name go, so http://go/ cannot work"
        needs_human "In https://login.tailscale.com/admin/dns enable MagicDNS, then: install/install.sh --only golinks / 在 Tailscale 管理后台的 DNS 页打开 MagicDNS，再重跑 golinks 这一步"
        return 0
    fi
    say "MagicDNS 已打开。go 链接走 tailnet 里的普通 HTTP（http://go/），不需要 HTTPS 证书" \
        "MagicDNS is on. go-links use plain HTTP inside the tailnet (http://go/); no HTTPS certificate is needed for them"
    dns="$(printf '%s' "$ts_json" | json_get Self.DNSName || true)"; dns="${dns%.}"
    if [ -z "$dns" ]; then
        if [ "$DRY_RUN" = false ]; then warn "读不到这台机器的 Tailscale 名字" "could not read this machine's Tailscale name"; return 0; fi
        dns="<this-mac>.<your-tailnet>.ts.net"
    fi
    contains "$("$ts" serve status 2>/dev/null || true)" "127.0.0.1:$WEBAPP_PORT" \
        || warn "tailscale serve 还没有转发 Webapp，链接会先建好，但要等 tailscale 这一步成功后才打得开" \
                "tailscale serve is not proxying the Webapp yet: the links are created now but open only after the tailscale stage succeeds"

    # --- start the service
    if launchd_loaded "$GOLINK_LABEL" && [ "$changed" = false ]; then
        ok "golink 服务已加载" "golink job already loaded"
    else
        names="$(tailnet_go_names "$ts_json")"
        if ! launchd_loaded "$GOLINK_LABEL" && [ ! -s "$data/links.db" ] && [ -n "$names" ]; then
            warn "你的 tailnet 里已经有一台叫 go 的机器，新节点会被改名成 go-1，http://go/ 就到不了它" \
                 "a machine named go already exists in this tailnet ($(printf '%s' "$names" | tr '\n' ' ')): a new node would be renamed go-1 and http://go/ would not reach it"
            needs_human "In https://login.tailscale.com/admin/machines remove the old machine named go (menu ... > Remove), then: install/install.sh --only golinks / 在 Tailscale 管理后台的 Machines 页删掉旧的 go 机器，再重跑 golinks 这一步"
            [ "$DRY_RUN" = true ] || return 0
        fi
        [ -f "$log" ] && skip="$(wc -l < "$log" | tr -d ' ')"
        launchd_loaded "$GOLINK_LABEL" && run launchctl bootout "gui/$(id -u)/$GOLINK_LABEL"
        run launchctl bootstrap "gui/$(id -u)" "$plist"
    fi

    # --- first run: a person adds the node to the tailnet by opening a link. No key is typed anywhere.
    if [ "$DRY_RUN" = true ]; then
        note_dry "wait for golink to start; on first run show the sign-in link from $log (line: To start this tsnet server, restart with TS_AUTHKEY set, or go to: https://login.tailscale.com/a/...), open it in the browser, wait for: Serving http://go/"
    else
        local limit="${HERMES_GOLINK_WAIT:-600}"
        interactive || limit=40
        while :; do
            st="$(golink_log_state "$log" "$skip")"
            [ "$st" != up ] || break
            if [ "${st%% *}" = url ] && [ "${st#url }" != "$url" ]; then
                url="${st#url }"
                printf '\n%s  把 go 节点加进你的 Tailscale：打开下面的链接，用登录这台 Mac 的同一个账号登录，点 Connect%s\n' "$C_BOLD" "$C_NC"
                printf '  Add the go node to your Tailscale: open this link, sign in with the SAME account as this Mac, click Connect\n\n'
                printf '      %s%s%s\n\n' "$C_BOLD" "$url" "$C_NC"
                if interactive; then open "$url" 2>/dev/null || true; say "已在浏览器里打开，脚本会等你点完（最多 $((limit / 60)) 分钟）" "opened in the browser; waiting for you (up to $((limit / 60)) minutes)"; fi
            fi
            if [ "$waited" -ge "$limit" ]; then
                if [ -n "$url" ]; then
                    needs_human "Open $url , sign in with the same Tailscale account as this Mac and click Connect; then: install/install.sh --only golinks / 打开这个链接，用同一个 Tailscale 账号登录并点 Connect，然后重跑 golinks 这一步"
                else
                    warn "golink 没有启动起来" "golink did not start; last lines of $log: $(tail -3 "$log" 2>/dev/null | tr '\n' ' ')"
                    needs_human "golink did not start (log: $log). After fixing: install/install.sh --only golinks / golink 没启动，看日志，修好后重跑 golinks 这一步"
                fi
                return 0
            fi
            sleep 2; waited=$((waited + 2))
        done
        ok "go 节点已连上 tailnet" "the go node is up in the tailnet"

        # --- the name must be exactly "go", and this Mac must resolve it
        waited=0
        while :; do
            code="$(HTTP_TIMEOUT=4 http_code "$GOLINK_URL/.help")"
            [ "$code" != 200 ] || break
            if [ "$waited" -ge 60 ]; then
                names="$(tailnet_go_names "$("$ts" status --json 2>/dev/null || true)" | tr '\n' ' ')"
                warn "$GOLINK_URL/ 没有回应（HTTP ${code}）" "$GOLINK_URL/ does not answer (HTTP $code). Machines named go in the tailnet: ${names:-none}"
                case " $names " in
                    *" go-"*) needs_human "The golink node was renamed (${names}) because the name go was taken. In https://login.tailscale.com/admin/machines remove the stale machine named go, then rename the new one to go (menu ... > Edit machine name); then: install/install.sh --only golinks / go 这个名字被占用了：在 Machines 页删掉旧的 go，把新的改名为 go，再重跑" ;;
                    *" go "*) needs_human "The go node exists but this Mac cannot open $GOLINK_URL/ . In the Tailscale menu bar icon > Settings, turn on 'Use Tailscale DNS settings'; then: install/install.sh --only golinks / go 节点在，但这台 Mac 解析不了 go：在 Tailscale 设置里打开 Use Tailscale DNS settings 这一项，再重跑" ;;
                    *) needs_human "The go node is not visible from this Mac yet (log: $log). Wait a minute, then: install/install.sh --only golinks / 这台 Mac 还看不到 go 节点，等一分钟后重跑 golinks 这一步" ;;
                esac
                return 0
            fi
            sleep 3; waited=$((waited + 3))
        done
        ok "$GOLINK_URL/ 能打开" "$GOLINK_URL/ answers"
    fi

    # --- default links, all pointing at this Mac's own Webapp address
    golink_sync_links "$dns" || failed=$?
    [ "$failed" -eq 0 ] || needs_human "$failed go-link(s) were not saved; re-run: install/install.sh --only golinks / 有 $failed 个短链接没建成，重跑 golinks 这一步"
    # Keep golink's own backup file current: it restores missing links when the database is lost.
    if [ "$DRY_RUN" = true ]; then note_dry "save $GOLINK_URL/.export to $data/links.snapshot.json (golink's backup format)"
    else
        links="$(golink_export || true)"
        case "$links" in '{'*) printf '%s\n' "$links" > "$data/links.snapshot.json" ;; esac
    fi
    # A node signed in by a person gets a key that expires (https://tailscale.com/kb/1028/key-expiry).
    ip="$("$ts" ip -4 go 2>/dev/null || true)"; ip="${ip%%[!0-9.]*}"
    whois=""; [ -z "$ip" ] || whois="$("$ts" whois --json "$ip" 2>/dev/null || true)"
    expiry="$(printf '%s' "$whois" | json_get Node.KeyExpiry || true)"
    # whois leaves KeyExpiry out (or prints year 0001) for a node whose key does not expire.
    if [ -n "$(printf '%s' "$whois" | json_get Node.Name || true)" ] && { [ -z "$expiry" ] || [ "${expiry#0001-}" != "$expiry" ]; }; then
        ok "go 节点的密钥不会过期" "key expiry is disabled for the go node"
    else
        needs_human "Stop the go node from expiring${expiry:+ (its key ends on ${expiry%%T*})}: https://login.tailscale.com/admin/machines > machine 'go' > menu ... > Disable key expiry. Otherwise go-links stop about 180 days after sign-in until someone signs the node in again / 在 Tailscale 管理后台的 Machines 页，给名叫 go 的机器点 ... > Disable key expiry，否则登录约 180 天后短链接会失效"
    fi
}

stage_awake() {
    say "让这台 Mac 不休眠、断电后自动开机（需要一次管理员密码，用于 pmset）" \
        "keeping this Mac awake and restarting it after a power cut (asks for the administrator password once, for pmset)"
    local want="sleep 0 disksleep 0 womp 1 autorestart 1 tcpkeepalive 1" cur
    cur="$(pmset -g custom 2>/dev/null | awk '/^AC Power:/ {ac=1; next} /^[A-Z]/ {ac=0} ac && ($1=="sleep" || $1=="autorestart" || $1=="disksleep") {printf "%s=%s ", $1, $2}')"
    case "$cur" in
        *"sleep=0"*) case "$cur" in *"autorestart=1"*) ok "已经是常开设置" "already set: $cur"; return 0 ;; esac ;;
    esac
    printf '    will run: sudo pmset -a %s\n    current (AC): %s\n    undo / 撤销: sudo pmset -a sleep 1 disksleep 10 autorestart 0   (or: sudo pmset restoredefaults)\n' "$want" "$cur"
    if [ "$DRY_RUN" = false ]; then mkdir -p "$STATE_DIR"; [ -f "$STATE_DIR/pmset-before.txt" ] || pmset -g custom > "$STATE_DIR/pmset-before.txt"; fi
    if interactive || [ "$DRY_RUN" = true ]; then
        # shellcheck disable=SC2086
        run sudo pmset -a $want
    else
        needs_human "Keep the Mac awake: sudo pmset -a $want / 设置不休眠"
    fi
    needs_human "System Settings > Users & Groups > 'Automatically log in as' = this user (FileVault must be off): the agents start at login, so without it a reboot leaves the board down until someone signs in / 系统设置 > 用户与群组 > 打开自动登录（需关闭文件保险箱），否则重启后要有人登录才会恢复"
}

stage_doctor() {
    say "总检查" "final health check"
    if [ "$DRY_RUN" = true ]; then note_dry "$REPO_REAL/install/doctor.sh"; return 0; fi
    [ "$NO_SERVICES" = true ] || sleep 5
    "$REPO_REAL/install/doctor.sh" || DOCTOR_FAILED=true
}

# ---------------------------------------------------------------- ladder
wanted() {
    local s="$1"
    case ",$SKIP," in *",$s,"*) return 1 ;; esac
    if [ -n "$ONLY" ]; then case ",$ONLY," in *",$s,"*) return 0 ;; *) return 1 ;; esac; fi
    if [ -n "$FROM" ] && [ "$STARTED" = false ]; then
        [ "$s" = "$FROM" ] || return 1
        STARTED=true
    fi
    return 0
}

printf '%sHermes portal installer%s   repo %s   HERMES_HOME %s%s\n' "$C_BOLD" "$C_NC" "$REPO_REAL" "$HERMES_HOME" "$( [ "$DRY_RUN" = true ] && printf '   [dry-run: nothing is changed]' )"
resolve_mirror
STARTED=false
CURRENT=""
IN_LADDER=false
[ -n "$ONLY" ] || IN_LADDER=true
trap 'code=$?; [ $code -eq 0 ] || [ -z "$CURRENT" ] || printf "\n%s✗%s 步骤 %s 失败（退出码 %s）。修好后从这一步继续： install/install.sh --from %s\n  stage %s failed (exit %s). Fix the cause, then continue with: install/install.sh --from %s\n" "$C_RED" "$C_NC" "$CURRENT" "$code" "$CURRENT" "$CURRENT" "$code" "$CURRENT" >&2' EXIT
n=0; total=$(printf '%s\n' $STAGES | wc -l | tr -d ' ')
for stage in $STAGES; do
    n=$((n + 1))
    if wanted "$stage"; then
        printf '\n%s[%s/%s] %s%s\n' "$C_BOLD" "$n" "$total" "$stage" "$C_NC"
        CURRENT="$stage"
        "stage_${stage}"
    else
        printf '\n%s[%s/%s] %s — 跳过 / skipped%s\n' "$C_DIM" "$n" "$total" "$stage" "$C_NC"
    fi
done
CURRENT=""

if [ -n "$NEEDS_HUMAN" ]; then
    printf '\n%s还需要你动手的事 / Still needs you:%s\n' "$C_BOLD" "$C_NC"
    printf '%s' "$NEEDS_HUMAN" | sed 's/^/  • /'
fi
[ "${DOCTOR_FAILED:-false}" = false ] || exit 1
