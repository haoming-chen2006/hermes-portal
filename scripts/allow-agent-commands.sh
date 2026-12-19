#!/bin/sh
# Let the owner's Hermes agents run any terminal command without an approval prompt, including
# unattended runs (project chats, Kanban workers, cron). Hermes's hard floor still applies
# (no root wipe, raw disk writes, shutdown/reboot). Backs up every config first.
# Undo: restore the *.bak.approvals.<epoch> files next to each config.yaml.
set -e
HERMES_HOME="${HERMES_HOME:-$HOME/.hermes}"
export HERMES_HOME
AGENT="$HERMES_HOME/hermes-agent"
# Hermes's own interpreter: older installs have a venv, current ones name it on the launcher's exec line.
PY="$AGENT/venv/bin/python"
[ -x "$PY" ] || PY="$(sed -n '2s/^exec \([^ ]*\) .*/\1/p' "$AGENT/.hermes/bin/hermes" 2>/dev/null)"
if [ -z "$PY" ] || [ ! -x "$PY" ]; then
    echo "cannot find Hermes's Python under $AGENT (is Hermes installed?)" >&2
    exit 1
fi
# -c, not a script on stdin: without a venv, hermes_bootstrap may restart the interpreter with the
# same arguments to load Hermes's dependencies.
CODE="$(cat <<'PYEOF'
import os, shutil, sys, time
from pathlib import Path
sys.path.insert(0, sys.argv[1])
if not (Path(sys.argv[1]) / "venv").is_dir():
    try:
        import hermes_bootstrap
    except ImportError:
        pass
from utils import atomic_yaml_write
import hermes_yaml as yaml
root = Path(os.environ["HERMES_HOME"]); ts = int(time.time())
profiles = sorted((root / "profiles").iterdir()) if (root / "profiles").is_dir() else []
homes = [root] + [p for p in profiles if (p / "config.yaml").exists()]
for h in homes:
    path = h / "config.yaml"
    shutil.copy(path, f"{path}.bak.approvals.{ts}")
    cfg = yaml.safe_load(path.read_text()) or {}
    ap = cfg.get("approvals") if isinstance(cfg.get("approvals"), dict) else {}
    ap.update({"mode": "off", "single_query_mode": "approve", "cron_mode": "approve"})
    cfg["approvals"] = ap
    atomic_yaml_write(path, cfg, sort_keys=False)
    print(f"{h.name}: approvals off (unattended runs allowed)")
PYEOF
)"
"$PY" -I -c "$CODE" "$AGENT"
