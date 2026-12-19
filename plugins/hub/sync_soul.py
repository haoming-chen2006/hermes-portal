"""Write the managed hub block into every profile's SOUL.md, idempotently.

The block is ``soul_block.md`` beside this file with the owner's name filled in (``owner_name`` in
<Hermes root>/portal.yaml; "the user" without one). A machine that wants its own wording keeps the
whole block in <Hermes root>/hub/soul_block.md, which then replaces the generic one.

Run after adding a profile:  python3 ~/.hermes/plugins/hub/sync_soul.py
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
from pathlib import Path

ROOT = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
if ROOT.parent.name == "profiles":
    ROOT = ROOT.parent.parent
OWN_BLOCK = ROOT / "hub" / "soul_block.md"
PATTERN = re.compile(r"<!-- hermes-hub:begin.*?<!-- hermes-hub:end -->\n?", re.S)


def owner_name() -> str:
    """``owner_name`` from portal.yaml. Read as one plain line so this script needs no YAML
    library (the installer runs it on Hermes's bare interpreter)."""
    try:
        text = (ROOT / "portal.yaml").read_text(encoding="utf-8-sig")
    except OSError:
        return ""
    m = re.search(r"(?m)^owner_name:[ \t]*(.*?)[ \t]*$", text)
    value = m.group(1) if m else ""
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        value = value[1:-1]
    return value.strip()


def block() -> str:
    if OWN_BLOCK.is_file():
        return OWN_BLOCK.read_text(encoding="utf-8").strip() + "\n"
    text = (Path(__file__).resolve().parent / "soul_block.md").read_text(encoding="utf-8")
    return text.replace("{{OWNER_NAME}}", owner_name() or "the user").strip() + "\n"


def homes() -> list[Path]:
    out = [ROOT]
    if (ROOT / "profiles").is_dir():
        out += [p for p in sorted((ROOT / "profiles").iterdir()) if (p / "config.yaml").exists()]
    return out


def main() -> None:
    new_block = block()
    hermes = os.environ.get("HERMES_BIN") or shutil.which("hermes")
    for home in homes():
        soul = home / "SOUL.md"
        text = soul.read_text(encoding="utf-8") if soul.exists() else ""
        # A function as the replacement: the block is literal text, not a regex template.
        new = (
            PATTERN.sub(lambda _: new_block, text)
            if PATTERN.search(text)
            else text.rstrip() + ("\n\n" if text.strip() else "") + new_block
        )
        if new != text:
            soul.write_text(new, encoding="utf-8")
            print(f"updated {soul}")
            # Continuing sessions replay their stored prompt; ask them to rebuild once.
            prof = [] if home == ROOT else ["-p", home.name]
            if hermes:
                subprocess.run([hermes, *prof, "sessions", "refresh-prompts"], capture_output=True, check=False)


if __name__ == "__main__":
    main()
