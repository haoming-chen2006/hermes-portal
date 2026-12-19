"""Run one action of a workshop feature backend, out of the gateway process.

stdin: {"action": "...", "args": {...}}  ->  stdout (last line): {"ok": true, "result": ...}
Invoked as ``python -I runner.py <feature>/backend.py`` with a timeout and a scrubbed env.
"""

from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import sys
import traceback

MAX_OUT = 1_000_000


def main() -> int:
    path = sys.argv[1]
    try:
        req = json.loads(sys.stdin.read() or "{}")
        action = str(req.get("action") or "")
        args = req.get("args") or {}
        spec = importlib.util.spec_from_file_location("workshop_feature_backend", path)
        if spec is None or spec.loader is None:
            raise RuntimeError("cannot load backend.py")
        mod = importlib.util.module_from_spec(spec)
        noise = io.StringIO()
        with contextlib.redirect_stdout(noise):
            spec.loader.exec_module(mod)
            actions = getattr(mod, "ACTIONS", None)
            if not isinstance(actions, dict) or action not in actions:
                known = (
                    ", ".join(sorted(actions)) if isinstance(actions, dict) else "none"
                )
                raise KeyError(f"unknown action {action!r} (ACTIONS: {known})")
            result = actions[action](args if isinstance(args, dict) else {})
        text = json.dumps({"ok": True, "result": result}, default=str)
        if len(text) > MAX_OUT:
            raise ValueError(f"result too large ({len(text)} bytes, cap {MAX_OUT})")
        print(text)
        return 0
    except Exception as exc:  # noqa: BLE001 -- report every failure as JSON for the caller
        tb = traceback.format_exc(limit=3)
        print(
            json.dumps(
                {
                    "ok": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "trace": tb[-1500:],
                }
            )
        )
        return 1


if __name__ == "__main__":
    sys.exit(main())
