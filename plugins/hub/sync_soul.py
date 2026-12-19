"""Write the managed hub block (soul_block.md) into every profile's SOUL.md, idempotently.

Run after adding a profile:  python3 ~/.hermes/plugins/hub/sync_soul.py
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path

ROOT = Path.home() / ".hermes"
BLOCK = (Path(__file__).resolve().parent / "soul_block.md").read_text(encoding="utf-8").strip() + "\n"
PATTERN = re.compile(r"<!-- hermes-hub:begin.*?<!-- hermes-hub:end -->\n?", re.S)


def homes() -> list[Path]:
    out = [ROOT]
    if (ROOT / "profiles").is_dir():
        out += [p for p in sorted((ROOT / "profiles").iterdir()) if (p / "config.yaml").exists()]
    return out


def main() -> None:
    for home in homes():
        soul = home / "SOUL.md"
        text = soul.read_text(encoding="utf-8") if soul.exists() else ""
        new = PATTERN.sub(BLOCK, text) if PATTERN.search(text) else text.rstrip() + ("\n\n" if text.strip() else "") + BLOCK
        if new != text:
            soul.write_text(new, encoding="utf-8")
            print(f"updated {soul}")
            # Continuing sessions replay their stored prompt; ask them to rebuild once.
            prof = [] if home == ROOT else ["-p", home.name]
            subprocess.run(["hermes", *prof, "sessions", "refresh-prompts"], capture_output=True, check=False)


if __name__ == "__main__":
    main()
