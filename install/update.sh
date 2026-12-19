#!/usr/bin/env bash
# Update the Hermes portal: git pull, re-link, refresh skills and managed text,
# restart what the pull touched, then run the doctor.
#   install/update.sh            pull + re-link + restart
#   install/update.sh --no-pull  skip git pull (after pulling by hand)
#   install/update.sh --dry-run  print every action, change nothing
set -euo pipefail

# shellcheck source=install/lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/lib.sh"
lib_init_paths

PULL=true
for arg in "$@"; do
    case "$arg" in
        --no-pull) PULL=false ;;
        --dry-run) DRY_RUN=true ;;
        -h|--help) sed -n '2,6p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "未知参数 $arg" "unknown option: $arg" ;;
    esac
done

before="$(git -C "$REPO_REAL" rev-parse HEAD)"
if [ "$PULL" = true ]; then
    say "拉取最新代码" "pulling the latest code"
    run git -C "$REPO_REAL" pull --ff-only
fi
after="$(git -C "$REPO_REAL" rev-parse HEAD)"
changed="$(git -C "$REPO_REAL" diff --name-only "$before" "$after" 2>/dev/null || true)"
if [ "$before" = "$after" ]; then say "代码没有变化，仍会检查链接和服务" "no new commits; links and services are still checked"
else say "更新了这些部分" "updated: $(printf '%s\n' "$changed" | cut -d/ -f1-2 | sort -u | tr '\n' ' ')"; fi

# Re-link, re-apply config, profiles (existing ones keep their files), skills and language.
# install.sh is idempotent: each of these stages only changes what differs.
# The go-links service (stage golinks) is deliberately not in this list: an update never restarts
# golink or rewrites links. doctor.sh at the end still reports on it.
lang="$("$(find_hermes)" config get display.language 2>/dev/null || true)"
case "$lang" in zh|en) ;; *) lang=zh ;; esac
flags="--yes --mirror none --lang $lang --only plugins,profiles,skills"
[ "$DRY_RUN" = false ] || flags="$flags --dry-run"
workers="$(find "$HERMES_HOME/profiles" -maxdepth 1 -name 'team-worker-*' 2>/dev/null | wc -l | tr -d ' ')"
[ "${workers:-0}" -gt 0 ] || workers=3
# shellcheck disable=SC2086
"$REPO_REAL/install/install.sh" $flags --workers "$workers"

# The router re-reads its config only at start: restart it when litellm/ changed.
if grep -q '^litellm/' <<< "$changed"; then
    say "litellm/ 有改动：重新生成路由配置并重启" "litellm/ changed: regenerating the router config and restarting it"
    if [ -f "$REPO_REAL/litellm/var/state.json" ] && [ -f "$REPO_REAL/litellm/channels.py" ]; then
        mode="$(json_get mode < "$REPO_REAL/litellm/var/state.json" || true)"
        (cd "$REPO_REAL/litellm" && run "$(find_uv)" run channels.py mode "${mode:-china}") \
            || warn "路由没有切换成功，看上面的报错" "the router did not accept the new config; see the error above"
    elif launchd_loaded "$LITELLM_LABEL"; then
        run launchctl kickstart -k "gui/$(id -u)/$LITELLM_LABEL"
    fi
fi

# Plugin backends are Python modules loaded by the gateway: restart it when plugins/ changed.
# (UI-only changes need just a browser reload, but a restart is cheap and always right.)
if grep -q '^plugins/' <<< "$changed" || [ "$PULL" = false ]; then
    say "重启 Hermes 网关，让插件后端生效（正在运行的任务会被打断）" "restarting the Hermes gateway so plugin backends reload (running agent turns are interrupted)"
    run "$(find_hermes)" gateway restart
fi

if [ "$DRY_RUN" = true ]; then note_dry "$REPO_REAL/install/doctor.sh"; exit 0; fi
sleep 8
exec "$REPO_REAL/install/doctor.sh"
