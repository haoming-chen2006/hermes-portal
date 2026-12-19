"""Backend actions for this workshop feature.

Each action is a plain function taking the args dict from the UI and returning JSON-able data.
It runs in a fresh Python process (30 s cap, no secrets in its environment), started from this
folder. Read-only helpers on PATH: `hub schedule`, `hub email`, `hub search <q>`, `hub recent` ...
No deleting files, no sending email/messages, no network calls unless __OWNER__ approved the host.
"""

from __future__ import annotations

import json
import subprocess
from typing import Any


def _hub(*args: str) -> Any:
    out = subprocess.run(["hub", *args], capture_output=True, text=True, timeout=20, check=True).stdout
    return json.loads(out)


def hello(args: dict[str, Any]) -> dict[str, Any]:
    return {"greeting": f"Hello, {args.get('name') or 'there'}!"}


ACTIONS = {"hello": hello}
