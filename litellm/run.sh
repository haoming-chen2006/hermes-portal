#!/bin/zsh
cd "${0:A:h}"
set -a; source ./.env; set +a
export LITELLM_LOG=WARNING
# relay mode: the San Francisco router takes its own master key; reuse ours when they are the same.
export RELAY_API_KEY="${RELAY_API_KEY:-$LITELLM_MASTER_KEY}"
# channels.py writes var/config.yaml; without it the tracked home config runs.
config="${HERMES_LITELLM_CONFIG:-var/config.yaml}"
[[ -f "$config" ]] || config=config.yaml
exec "$HOME/.local/bin/litellm" --config "$config" --host 127.0.0.1 --port "${HERMES_LITELLM_PORT:-4820}"
