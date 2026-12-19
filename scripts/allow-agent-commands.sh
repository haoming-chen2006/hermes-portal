#!/bin/sh
# Let Haoming's Hermes agents run any terminal command without an approval prompt, including
# unattended runs (project chats, Kanban workers, cron). Hermes's hard floor still applies
# (no root wipe, raw disk writes, shutdown/reboot). Backs up every config first.
# Undo: restore the *.bak.approvals.<epoch> files next to each config.yaml.
set -e
PY="$HOME/.hermes/hermes-agent/venv/bin/python"
"$PY" - <<'PYEOF'
import shutil, sys, time
from pathlib import Path
sys.path.insert(0, str(Path.home() / ".hermes/hermes-agent"))
from utils import atomic_yaml_write
import hermes_yaml as yaml
root = Path.home() / ".hermes"; ts = int(time.time())
homes = [root] + [p for p in sorted((root / "profiles").iterdir()) if (p / "config.yaml").exists()]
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
