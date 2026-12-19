#!/bin/zsh
cd "${0:A:h}"
set -a; source ./.env; set +a
export LITELLM_LOG=WARNING
exec "$HOME/.local/bin/litellm" --config config.yaml --host 127.0.0.1 --port 4820
