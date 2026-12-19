#!/bin/zsh
cd "${0:A:h}"
if [[ ! -f .env ]]; then
  # launchd restarts this job (KeepAlive); wait so a missing file is not a tight crash loop.
  print -u2 "run.sh: $PWD/.env is missing. Create it (install/install.sh --only router, or copy .env.example) and set LITELLM_MASTER_KEY."
  sleep 30
  exit 78
fi
set -a; source ./.env; set +a
export LITELLM_LOG=WARNING
# relay mode: the San Francisco router takes its own master key; reuse ours when they are the same.
export RELAY_API_KEY="${RELAY_API_KEY:-$LITELLM_MASTER_KEY}"
# channels.py writes var/config.yaml; without it the tracked home config runs.
config="${HERMES_LITELLM_CONFIG:-var/config.yaml}"
[[ -f "$config" ]] || config=config.yaml
# launchd gives a bare PATH, so look where `uv tool install` puts it before asking PATH.
litellm="${HERMES_LITELLM_BIN:-$HOME/.local/bin/litellm}"
[[ -x "$litellm" ]] || litellm="$(command -v litellm || true)"
if [[ -z "$litellm" ]]; then
  print -u2 "run.sh: litellm not found (looked at ~/.local/bin/litellm and PATH). Install it: uv tool install 'litellm[proxy]'"
  sleep 30
  exit 127
fi
exec "$litellm" --config "$config" --host 127.0.0.1 --port "${HERMES_LITELLM_PORT:-4820}"
