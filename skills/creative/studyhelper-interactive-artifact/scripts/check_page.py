#!/usr/bin/env python3
"""Smoke-test a self-contained HTML artifact in headless Chromium before publishing it.

  check_page.py PAGE.html [--width 1280 --height 800] [--click "#start"] [--mobile]

Loads the page from disk (re-executes itself under ~/.hermes/envs/manim, which has Playwright;
the browser is Hermes' bundled Chromium), waits for scripts/CDN libraries, optionally clicks a
selector, and prints JSON:
  {"ok", "errors": [uncaught exceptions / console errors / failed requests], "warnings": [lint],
   "text_chars", "screenshot": PNG path — look at it}
ok is false if the page threw, logged errors, rendered almost no text, or uses something the Studio
sandbox blocks (storage, alert/confirm/prompt, Hermes /api calls, relative scripts).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
import tempfile
from pathlib import Path

ENV_PY = Path.home() / ".hermes/envs/manim/bin/python"
CDN_OK = (
    "cdnjs.cloudflare.com",
    "cdn.jsdelivr.net",
    "unpkg.com",
    "esm.sh",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
)
LINT = [
    (
        r"\b(localStorage|sessionStorage|indexedDB)\b",
        "uses browser storage: the Studio sandbox has an opaque origin, so storage access throws — keep state in memory",
    ),
    (
        r"(?<![\w.])(alert|confirm|prompt)\s*\(",
        "uses alert/confirm/prompt: blocked in the in-chat overlay — show messages in the page instead",
    ),
    (r"document\.cookie", "uses document.cookie: unavailable in the sandbox"),
    (
        r"/api/(?!plugins/studio)",
        "calls a Hermes /api/ path: artifacts must not talk to the Webapp backend",
    ),
    (r"window\.(top|parent)\.location", "navigates the parent window: blocked"),
]
BLOCKING = ("uses browser storage", "uses alert", "calls a Hermes", "relative script")


def chromium() -> str | None:
    found = sorted(
        glob.glob(
            str(
                Path.home()
                / ".hermes/tools/chromium-*/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
            )
        )
        + glob.glob(str(Path.home() / ".hermes/tools/chromium-*/chrome-linux*/chrome"))
    )
    return found[-1] if found else None


def lint(html: str) -> list[str]:
    out = [msg for pat, msg in LINT if re.search(pat, html)]
    if not re.match(r"\s*<!doctype html", html, re.IGNORECASE):
        out.append("missing <!doctype html> (quirks mode)")
    if 'name="viewport"' not in html:
        out.append('missing <meta name="viewport" …> (bad on phones)')
    for src in re.findall(r"""<script[^>]+src=["']([^"']+)""", html, re.IGNORECASE):
        if src.startswith("http") and not any(h in src for h in CDN_OK):
            out.append(
                f"script from an unusual host: {src} (prefer cdnjs/jsdelivr/unpkg)"
            )
        elif not src.startswith(("http", "data:")):
            out.append(
                f"relative script {src}: artifacts must be one self-contained file"
            )
    return out


def main() -> int:
    # Compare venv prefixes, not interpreter paths: a venv's python is a symlink to its base Python.
    if (
        Path(sys.prefix).resolve() != ENV_PY.parent.parent.resolve()
        and ENV_PY.exists()
        and not os.environ.get("CHECK_PAGE_REEXEC")
    ):
        os.environ["CHECK_PAGE_REEXEC"] = "1"
        os.execv(str(ENV_PY), [str(ENV_PY), "-W", "ignore", __file__, *sys.argv[1:]])

    ap = argparse.ArgumentParser()
    ap.add_argument("page")
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--height", type=int, default=800)
    ap.add_argument(
        "--click", help="CSS selector to click once after load (e.g. a Start button)"
    )
    ap.add_argument("--mobile", action="store_true", help="390x844 phone viewport")
    args = ap.parse_args()

    page_path = Path(args.page).expanduser().resolve()
    html = page_path.read_text(encoding="utf-8", errors="replace")
    warnings = lint(html)
    shot_dir = Path(tempfile.gettempdir()) / "studyhelper-checks"
    shot_dir.mkdir(parents=True, exist_ok=True)
    shot = shot_dir / f"{page_path.stem}{'-mobile' if args.mobile else ''}.png"

    try:
        from playwright.sync_api import sync_playwright
    except (
        ImportError
    ):  # e.g. a host with no ~/.hermes/envs/manim — static checks only
        blocking = [w for w in warnings if w.startswith(BLOCKING)]
        print(
            json.dumps(
                {
                    "ok": not blocking,
                    "errors": [],
                    "warnings": warnings,
                    "screenshot": None,
                    "note": "browser check skipped (Playwright not installed here); open the page in your browser tool to look at it",
                },
                indent=2,
            )
        )
        return 0 if not blocking else 1

    errors: list[str] = []
    with sync_playwright() as pw:
        exe = chromium()
        browser = (
            pw.chromium.launch(executable_path=exe) if exe else pw.chromium.launch()
        )
        size = (
            {"width": 390, "height": 844}
            if args.mobile
            else {"width": args.width, "height": args.height}
        )
        page = browser.new_page(viewport=size)
        page.on("pageerror", lambda e: errors.append(f"uncaught: {e}"[:300]))
        page.on(
            "console",
            lambda m: (
                m.type == "error" and errors.append(f"console.error: {m.text}"[:300])
            ),
        )
        page.on(
            "requestfailed",
            lambda r: errors.append(f"request failed: {r.url[:120]} ({r.failure})"),
        )
        try:
            page.goto(page_path.as_uri(), wait_until="networkidle", timeout=30000)
        except Exception as exc:  # noqa: BLE001
            errors.append(f"load: {str(exc)[:200]}")
        page.wait_for_timeout(1200)
        if args.click:
            try:
                page.click(args.click, timeout=5000)
                page.wait_for_timeout(800)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"click {args.click!r}: {str(exc)[:160]}")
        text = page.evaluate("document.body ? document.body.innerText : ''") or ""
        overflow = page.evaluate(
            "document.documentElement.scrollWidth > window.innerWidth + 4"
        )
        page.screenshot(path=str(shot), full_page=False)
        browser.close()
    if overflow:
        warnings.append("page scrolls horizontally at this width")
    blocking = [w for w in warnings if w.startswith(BLOCKING)]
    ok = not errors and not blocking and len(text.strip()) > 20
    print(
        json.dumps(
            {
                "ok": ok,
                "errors": errors[:12],
                "warnings": warnings,
                "text_chars": len(text.strip()),
                "screenshot": str(shot),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
