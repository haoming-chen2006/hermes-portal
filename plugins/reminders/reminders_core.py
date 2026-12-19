"""Reminders: shared core for the dashboard backend, the watch fetcher and the upkeep job.

A reminder IS a Hermes cron job. This module only adds what cron does not have:

* a small registry (``data/reminders.json``) mapping cron job id -> how the reminder was authored
  (kind, the user's own prompt, URL/condition, notify choices), so the page can edit it later;
* the prompt framing that turns a cron agent run into a readable report (or ``[SILENT]``);
* a durable archive of each reminder's run docs (``data/<job>/runs.json`` + ``reports/``), because
  cron keeps only ``cron.output_retention`` docs per job and silent watch ticks count toward it;
* the watch fetcher used as the job's ``monitor_script`` (cron's own hash gate decides whether the
  agent wakes); and
* the generated ``claude-code-rules`` skill that carries ~/.claude rules + memory index into runs.

Standard library only: the fetcher and upkeep scripts run under Hermes' bare Python.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

PLUGIN_ROOT = Path(__file__).resolve().parent
DATA_DIR = PLUGIN_ROOT / "data"
REGISTRY_PATH = DATA_DIR / "reminders.json"
HERMES_HOME = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
SCRIPTS_DIR = HERMES_HOME / "scripts"
CRON_OUTPUT_DIR = HERMES_HOME / "cron" / "output"

WATCH_SCRIPT = "reminders_watch.py"
UPKEEP_SCRIPT = "reminders_upkeep.py"
JOB_PREFIX = "Reminder: "
UPKEEP_JOB_NAME = "Reminders upkeep (archive reports, sync Claude rules)"

RULES_SKILL = "claude-code-rules"
RULES_SKILL_DIR = HERMES_HOME / "skills" / "productivity" / RULES_SKILL
CLAUDE_DIR = Path.home() / ".claude"
CLAUDE_MD = CLAUDE_DIR / "CLAUDE.md"
# Claude Code keeps the memory of a session started in the home folder under the home path with
# every separator turned into "-" (/Users/name -> -Users-name).
CLAUDE_MEMORY_DIR = (
    CLAUDE_DIR / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(Path.home())) / "memory"
)
CALL_SKILL = "call-me"
# The old portal server in this repo (the plugin is linked from it; resolve() follows the link).
PORTAL_SERVER = (
    Path(os.environ.get("HERMES_PORTAL_ROOT") or PLUGIN_ROOT.parent.parent) / "server"
)
if not PORTAL_SERVER.is_dir():  # a copied plugin folder: the usual checkout location
    PORTAL_SERVER = Path.home() / "hermes-portal" / "server"
CALL_CMD = (
    "uv run --directory "
    + str(PORTAL_SERVER).replace(str(Path.home()), "$HOME", 1)
    + " python -m portal.channels"
)

KINDS = ("scheduled", "watch")
MAX_SNAPSHOTS = 20
MAX_CHECK_LINES = 5000
FETCH_TIMEOUT = 30
FETCH_MAX_BYTES = 3_000_000
WATCH_MAX_CHARS = 100_000
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0 Safari/537.36 HermesReminders/1.0"
)


# ---------------------------------------------------------------- small io helpers


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def write_json(path: Path, data: Any) -> None:
    write_text(path, json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def write_text(path: Path, text: str, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


# ---------------------------------------------------------------- registry


def load_registry() -> dict[str, Any]:
    reg = read_json(REGISTRY_PATH, {})
    reg.setdefault("version", 1)
    reg.setdefault("reminders", {})
    return reg


def save_registry(reg: dict[str, Any]) -> None:
    write_json(REGISTRY_PATH, reg)


def reminder_dir(rid: str) -> Path:
    if not re.fullmatch(r"[A-Za-z0-9_-]{4,64}", rid):
        raise ValueError(f"bad reminder id {rid!r}")
    return DATA_DIR / rid


def new_reminder_id() -> str:
    return (
        "r" + hashlib.sha1(f"{time.time_ns()}-{os.getpid()}".encode()).hexdigest()[:11]
    )


# ---------------------------------------------------------------- schedules


_UNIT_WORD = {"minutes": "minute", "hours": "hour", "days": "day"}


def _clock(at: str) -> tuple[int, int]:
    m = re.fullmatch(r"([01]?\d|2[0-3]):([0-5]\d)", (at or "").strip())
    if not m:
        raise ValueError("Time must look like 08:30.")
    return int(m.group(1)), int(m.group(2))


def schedule_string(s: dict[str, Any]) -> str:
    """The reminder's schedule as a string Hermes cron parses."""
    mode = s.get("mode")
    if mode in ("minutes", "hours", "days"):
        n = int(s.get("every") or 0)
        limits = {"minutes": (5, 1440), "hours": (1, 168), "days": (1, 60)}[mode]
        if not limits[0] <= n <= limits[1]:
            raise ValueError(
                f"Every N {mode}: N must be between {limits[0]} and {limits[1]}."
            )
        return f"every {n}{mode[0]}"
    if mode in ("daily", "weekdays"):
        hh, mm = _clock(s.get("at", ""))
        return f"{mm} {hh} * * {'*' if mode == 'daily' else '1-5'}"
    if mode == "cron":
        expr = " ".join(str(s.get("expr") or "").split())
        if len(expr.split(" ")) != 5:
            raise ValueError("A cron expression has five fields, e.g. 0 9 * * 1.")
        return expr
    raise ValueError(f"Unknown schedule mode {mode!r}.")


def _fmt_clock(at: str) -> str:
    hh, mm = _clock(at)
    suffix = "AM" if hh < 12 else "PM"
    return f"{(hh % 12) or 12}:{mm:02d} {suffix}"


def schedule_label(s: dict[str, Any]) -> str:
    mode = s.get("mode")
    if mode in _UNIT_WORD:
        n = int(s.get("every") or 0)
        return f"Every {_UNIT_WORD[mode]}" if n == 1 else f"Every {n} {mode}"
    if mode == "daily":
        return f"Daily at {_fmt_clock(s.get('at', ''))}"
    if mode == "weekdays":
        return f"Weekdays at {_fmt_clock(s.get('at', ''))}"
    return f"Cron {s.get('expr')}"


# ---------------------------------------------------------------- owner


def portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    root = HERMES_HOME.parent.parent if HERMES_HOME.parent.name == "profiles" else HERMES_HOME
    try:
        try:
            import hermes_yaml as yaml
        except ImportError:
            import yaml
        data = yaml.safe_load((root / "portal.yaml").read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001 - a missing or broken settings file means "no settings"
        return {}
    return data if isinstance(data, dict) else {}


def owner() -> dict[str, str]:
    """How prompts refer to the person these agents work for: ``name`` ("the user" when
    ``owner_name`` is unset), ``names`` (possessive) and the pronouns from ``owner_pronouns``
    ("he/him/his"; they/them/their by default). ``s`` is the verb ending after the subject pronoun."""
    cfg = portal_settings()
    name = str(cfg.get("owner_name") or "").strip()
    parts = [w.strip().lower() for w in str(cfg.get("owner_pronouns") or "").split("/")]
    they, them, their = parts if len(parts) == 3 and all(parts) else ("they", "them", "their")
    return {
        "name": name or "the user",
        "names": f"{name}'s" if name else "the user's",
        "they": they,
        "them": them,
        "their": their,
        "s": "" if they == "they" else "s",
    }


# ---------------------------------------------------------------- prompt framing


def _call_block() -> str:
    return (
        f"\n\nPhone call: when (and only when) you write a report, also phone {owner()['name']} with the call-me "
        f'skill: run `{CALL_CMD} call "<spoken summary>"` — under 40 words, written the way you\'d say '
        "it, no URLs, no markdown. Then end the report with exactly one line. If the JSON says "
        '`"dry_run": true` (its call_sid then starts with DRYRUN), write `Call: not placed — Twilio isn\'t '
        "configured yet (dry run).` Only when dry_run is false and there is a real call_sid (starting with "
        "CA) write `Call: placed (<call_sid>)`. If the command fails, write `Call: failed — <reason>`. "
        "Never say a call was placed otherwise."
    )


def _reply_language_line() -> str:
    """'' for English; an instruction line when display.language is Chinese."""
    try:
        import hermes_yaml as yaml
    except ImportError:
        return ""
    try:
        config = yaml.safe_load((HERMES_HOME / "config.yaml").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, yaml.YAMLError):
        return ""
    display = config.get("display") if isinstance(config, dict) else None
    language = str(display.get("language") or "") if isinstance(display, dict) else ""
    if not language.strip().lower().startswith(("zh", "chinese")):
        return ""
    return (
        "\n\nWrite the report in Simplified Chinese (简体中文). Control tokens such as [SILENT] and the "
        "final `Call:` line stay exactly as specified above."
    )


def compose_prompt(r: dict[str, Any]) -> str:
    """The stored cron prompt: the user's words plus the reminder framing."""
    name = r["name"]
    label = schedule_label(r["schedule"])
    o = owner()
    where = f"{o['their']} Reminders timeline" + (
        " and Discord" if r["notify"].get("discord") else ""
    )
    rules = (
        f"Follow {o['names']} standing rules and memory in the claude-code-rules skill."
        if rules_available()
        else ""
    )
    call = (_call_block() if r["notify"].get("call") else "") + _reply_language_line()
    if r["kind"] == "scheduled":
        return (
            f"{r['prompt'].strip()}\n\n---\n"
            f'Reminder context: this is {o["names"]} scheduled reminder "{name}" ({label.lower()}). '
            f"Your final answer is the report {o['they']} read{o['s']} in {where}.\n"
            "- Write Markdown that reads well on a phone: open with the answer in one or two sentences, "
            "then the details (short bullets, small tables, links).\n"
            "- No preamble about being a scheduled job and no sign-off."
            + (f"\n- {rules}" if rules else "")
            + call
        )
    condition = (r.get("condition") or "").strip()
    report_when = condition or "the page's meaningful content changes"
    baseline = (
        "report only if the condition is already met right now; otherwise reply [SILENT]."
        if condition
        else "reply [SILENT] (there is nothing to compare against yet)."
    )
    extra = (
        f"\nExtra instructions from {o['name']}: {r['prompt'].strip()}\n"
        if r.get("prompt", "").strip()
        else ""
    )
    return (
        f'Watch reminder "{name}" for {o["name"]}.\n'
        f"Page: {r['url']}\n"
        f"Report when: {report_when}.\n{extra}\n"
        f"How this works: a lightweight fetcher reads the page's visible text on every check ({label.lower()}). "
        "You are only woken when that text changed; the monitor block below holds the diff, or the "
        "baseline on the first check.\n\n"
        "Answer in exactly one of two ways:\n"
        f"1. A report, when {report_when}. Markdown: a one-line headline saying what changed or what you "
        "found, then the key specifics quoted from the page (prices, names, dates, stock), then the link. "
        f"Keep it short; it goes to {where}.\n"
        "2. Otherwise reply with exactly [SILENT] and nothing else. Cosmetic churn (timestamps, counters, "
        "ads, rotating banners, the same items reordered) is never worth a report.\n\n"
        f'On the first check (a "Monitor Baseline" block instead of a diff): {baseline}\n'
        "If the diff alone is ambiguous, open the page with your web or browser tools before deciding.\n"
        f"{rules}{call}"
    )


def job_skills(r: dict[str, Any]) -> list[str]:
    skills = [s for s in r.get("skills", []) if s not in (RULES_SKILL, CALL_SKILL)]
    if rules_available():
        skills.append(RULES_SKILL)
    if r["notify"].get("call"):
        skills.append(CALL_SKILL)
    return skills


# ---------------------------------------------------------------- run docs


_RESPONSE_FRAME_RE = re.compile(
    r"(?m)^\*\*Response Characters:\*\* (\d+)\n## Response\n\n"
)
_SILENT_TOKENS = {"[SILENT]", "SILENT", "NO_REPLY", "NO REPLY", "[NO_REPLY]"}


def is_silence(text: str) -> bool:
    try:
        from gateway.response_filters import is_autonomous_silence_response
    except Exception:  # noqa: BLE001 - scripts run without the Hermes package on sys.path
        stripped = (text or "").strip()
        if not stripped:
            return False
        lines = [ln.strip() for ln in stripped.splitlines() if ln.strip()]
        norm = {c.strip().strip(".!").upper() for c in (stripped, lines[0], lines[-1])}
        return stripped.upper().startswith("[SILENT]") or bool(norm & _SILENT_TOKENS)
    return is_autonomous_silence_response(text)


def _doc_time(name: str) -> str | None:
    try:
        return (
            datetime.strptime(name[:19], "%Y-%m-%d_%H-%M-%S")
            .astimezone()
            .isoformat(timespec="seconds")
        )
    except ValueError:
        return None


def parse_run_doc(text: str) -> dict[str, Any]:
    """Classify one cron run doc as report / quiet / error and pull out what the page shows."""
    first = text.split("\n", 1)[0]
    status = re.search(r"(?m)^\*\*Status:\*\* (.+)$", text)
    if "(FAILED)" in first:
        err = (
            text.rpartition("## Error")[2].strip()
            if "## Error" in text
            else "The run failed."
        )
        return {"kind": "error", "body": err[:6000]}
    if status:
        s = status.group(1).strip()
        if s.startswith(("no_change", "silent")):
            return {
                "kind": "quiet",
                "reason": "no_change" if s.startswith("no_change") else "silent",
            }
        detail = text[status.end() :].strip()
        return {"kind": "error", "body": f"**{s}**\n\n{detail}"[:6000]}
    frames = list(_RESPONSE_FRAME_RE.finditer(text))
    if frames:
        answer = text[frames[-1].end() :].rstrip("\n")
    elif "## Response" in text:
        answer = text.rpartition("## Response")[2]
    elif first.startswith("# Cron Job:") and "\n---\n" in text:
        answer = text.partition("\n---\n")[2]
    else:
        answer = text
    answer = answer.strip()
    if not answer or is_silence(answer):
        return {"kind": "quiet", "reason": "silent"}
    if answer.splitlines()[0].strip() == "[CRON_FAILURE]":
        return {
            "kind": "error",
            "body": answer.partition("\n")[2].strip()
            or "The agent reported a failure.",
        }
    return {"kind": "report", "body": answer}


def headline(body: str) -> str:
    for line in body.splitlines():
        clean = re.sub(r"^[#>\-*\s]+|\*\*|__|`", "", line).strip()
        if clean:
            return clean[:160]
    return ""


def harvest(rid: str, job_id: str, output_dir: Path | None = None) -> dict[str, Any]:
    """Copy every new run doc of ``job_id`` into the reminder's archive. Idempotent and cheap:
    docs already indexed are skipped by filename."""
    rdir = reminder_dir(rid)
    index_path = rdir / "runs.json"
    index: dict[str, Any] = read_json(index_path, {})
    src = (output_dir or CRON_OUTPUT_DIR) / job_id
    changed = False
    try:
        names = sorted(p.name for p in src.glob("*.md"))
    except OSError:
        names = []
    for name in names:
        if name in index:
            continue
        try:
            parsed = parse_run_doc(
                (src / name).read_text(encoding="utf-8", errors="replace")
            )
        except OSError:
            continue
        entry: dict[str, Any] = {
            "at": _doc_time(name) or now_iso(),
            "kind": parsed["kind"],
        }
        if parsed["kind"] == "quiet":
            entry["reason"] = parsed.get("reason")
        else:
            write_text(rdir / "reports" / name, parsed["body"])
            entry["headline"] = headline(parsed["body"])
        index[name] = entry
        changed = True
    if changed:
        write_json(index_path, index)
    return index


# ---------------------------------------------------------------- watch fetcher (monitor_script)


_SKIP_TAGS = {
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "iframe",
    "canvas",
    "head",
    "object",
}
_BLOCK_TAGS = {
    "p",
    "div",
    "br",
    "li",
    "tr",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "section",
    "article",
    "header",
    "footer",
    "nav",
    "ul",
    "ol",
    "table",
    "thead",
    "tbody",
    "dd",
    "dt",
    "dl",
    "pre",
    "blockquote",
    "form",
    "main",
    "aside",
    "figure",
    "figcaption",
    "hr",
    "option",
    "label",
    "button",
    "summary",
}


class _TextExtractor(HTMLParser):
    """Visible text of an HTML page, one block per line; stable across cosmetic markup changes."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skip = 0
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "title":
            self._in_title = True
        if tag in _SKIP_TAGS:
            self.skip += 1
        elif tag in _BLOCK_TAGS:
            self.parts.append("\n- " if tag == "li" else "\n")
        elif tag in ("td", "th"):
            self.parts.append(" | ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("br", "hr"):
            self.parts.append("\n")
        elif tag == "img" and not self.skip:
            alt = dict(attrs).get("alt")
            if alt and alt.strip():
                self.parts.append(f" [{alt.strip()}] ")

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        if tag in _SKIP_TAGS:
            self.skip = max(0, self.skip - 1)
        elif tag in _BLOCK_TAGS:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        if not self.skip:
            self.parts.append(data)


def page_text(raw: bytes, content_type: str) -> tuple[str, str]:
    """(title, visible text) of a fetched page."""
    m = re.search(r"charset=([\w-]+)", content_type or "", re.IGNORECASE)
    text = raw.decode(m.group(1) if m else "utf-8", errors="replace")
    ctype = (content_type or "").lower()
    if "json" in ctype:
        try:
            return "", json.dumps(
                json.loads(text), indent=1, sort_keys=True, ensure_ascii=False
            )
        except ValueError:
            return "", text
    if "html" not in ctype and not re.search(
        r"<(html|body|div|p)\b", text[:4000], re.IGNORECASE
    ):
        return "", "\n".join(
            " ".join(ln.split()) for ln in text.splitlines() if ln.strip()
        )
    parser = _TextExtractor()
    parser.feed(text)
    parser.close()
    lines: list[str] = []
    for line in "".join(parser.parts).splitlines():
        clean = " ".join(line.split())
        if clean and clean != "-" and (not lines or lines[-1] != clean):
            lines.append(clean)
    return " ".join(parser.title.split()), "\n".join(lines)


def fetch(url: str) -> tuple[int, str, bytes]:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept-Language": "en-US,en;q=0.9",
            "Accept": "text/html,*/*;q=0.8",
        },
    )
    with urllib.request.urlopen(req, timeout=FETCH_TIMEOUT) as resp:
        return (
            resp.status,
            resp.headers.get("Content-Type", ""),
            resp.read(FETCH_MAX_BYTES),
        )


def _append_check(rdir: Path, entry: dict[str, Any]) -> None:
    path = rdir / "checks.jsonl"
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry) + "\n")
    try:
        if path.stat().st_size > MAX_CHECK_LINES * 120:
            lines = path.read_text(encoding="utf-8").splitlines()[
                -MAX_CHECK_LINES // 2 :
            ]
            write_text(path, "\n".join(lines) + "\n")
    except OSError:
        pass


def watch_main(rdir: Path | None = None) -> int:
    """Entry point of the ``reminders_watch.py`` monitor script. Cron runs it with the reminder's
    data dir as cwd (the job's workdir), hashes stdout and wakes the agent only when it changed.
    stdout must therefore be stable: title, URL and the page's visible text, nothing else."""
    import sys

    rdir = rdir or Path.cwd()
    cfg = read_json(rdir / "watch.json", None)
    if not cfg or not str(cfg.get("url", "")).lower().startswith(
        ("http://", "https://")
    ):
        print(f"Reminders watch: no valid watch.json in {rdir}", file=sys.stderr)
        return 2
    url = cfg["url"]
    at = now_iso()
    try:
        status, ctype, raw = fetch(url)
        title, text = page_text(raw, ctype)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        reason = getattr(exc, "reason", None) or exc
        write_json(
            rdir / "status.json",
            {"checked_at": at, "ok": False, "error": str(reason)[:300]},
        )
        _append_check(rdir, {"at": at, "ok": False})
        print(f"Could not fetch {url}: {reason}", file=sys.stderr)
        return 1
    out = f"{title}\n{url}\n\n{text}".strip()[:WATCH_MAX_CHARS]
    last = rdir / "last.txt"
    previous = last.read_text(encoding="utf-8") if last.exists() else None
    changed = previous != out
    if changed:
        write_text(last, out)
        snaps = rdir / "snapshots"
        write_text(
            snaps / f"{datetime.now().astimezone().strftime('%Y-%m-%d_%H-%M-%S')}.txt",
            out,
        )
        for old in sorted(snaps.glob("*.txt"))[:-MAX_SNAPSHOTS]:
            old.unlink(missing_ok=True)
    write_json(
        rdir / "status.json",
        {
            "checked_at": at,
            "ok": True,
            "http_status": status,
            "chars": len(text),
            "title": title,
            "changed": changed,
            "first": previous is None,
        },
    )
    _append_check(rdir, {"at": at, "ok": True, "changed": changed and previous is not None})
    print(out)
    return 0


def watch_stats(rdir: Path) -> dict[str, Any]:
    status = read_json(rdir / "status.json", {})
    checks = changes = failures = 0
    try:
        with (rdir / "checks.jsonl").open(encoding="utf-8") as fh:
            for line in fh:
                checks += 1
                if '"changed": true' in line:
                    changes += 1
                elif '"ok": false' in line:
                    failures += 1
    except OSError:
        pass
    return {**status, "checks": checks, "changes": changes, "failures": failures}


# ---------------------------------------------------------------- Claude rules -> Hermes skill


_SECRETISH = re.compile(
    r"\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b"
)


def rules_available() -> bool:
    """Whether this user has Claude Code rules or memory to carry into runs at all."""
    return CLAUDE_MD.exists() or (CLAUDE_MEMORY_DIR / "MEMORY.md").exists()


def _rules_sources() -> tuple[str, str, list[str]]:
    claude_md = CLAUDE_MD.read_text(encoding="utf-8") if CLAUDE_MD.exists() else ""
    index_path = CLAUDE_MEMORY_DIR / "MEMORY.md"
    index = index_path.read_text(encoding="utf-8") if index_path.exists() else ""
    files = (
        sorted(p.name for p in CLAUDE_MEMORY_DIR.glob("*.md") if p.name != "MEMORY.md")
        if CLAUDE_MEMORY_DIR.is_dir()
        else []
    )
    return claude_md, index, files


def _demote(md: str) -> str:
    """Push headings down two levels so the source nests under the skill's own sections."""
    return re.sub(
        r"(?m)^(#{1,4}) ", lambda m: "#" * min(6, len(m.group(1)) + 2) + " ", md
    )


def render_rules_skill(claude_md: str, index: str, files: list[str]) -> str:
    mem = str(CLAUDE_MEMORY_DIR).replace(str(Path.home()), "~")
    o = owner()
    body = (
        "---\n"
        f"name: {RULES_SKILL}\n"
        f"description: \"{o['names'][:1].upper()}{o['names'][1:]} standing rules and project memory from Claude Code (~/.claude): "
        f'how {o["they"]} want{o["s"]} answers, {o["their"]} environment, and an index of {o["their"]} memory files."\n'
        "version: 1.0.0\n"
        "author: reminders plugin (generated)\n"
        "license: MIT\n"
        "platforms: [macos]\n"
        "metadata:\n"
        "  hermes:\n"
        "    tags: [Rules, Memory, Preferences, Claude Code, Personal]\n"
        "---\n\n"
        f"# {o['names'][:1].upper()}{o['names'][1:]} Claude Code rules and memory\n\n"
        "Generated from `~/.claude/CLAUDE.md` and the Claude Code memory index in "
        f"`{mem}/`. The Reminders plugin regenerates this file whenever those change, so do not edit it here. "
        f"These are the same rules {o['name']} gives Claude Code; treat them as {o['their']} standing instructions. "
        "Where they talk about a terminal session or code edits and you are doing a background report, "
        "keep the spirit: lead with the answer, be concise, say plainly what failed or was not verified, "
        "and never send email, place calls, commit, push or deploy unless the task explicitly says to.\n\n"
        "## Standing rules (~/.claude/CLAUDE.md)\n\n"
        f"{_demote(claude_md).strip() or '_No CLAUDE.md found._'}\n\n"
        "## Memory index\n\n"
        f"One line per memory file in `{mem}/` ({len(files)} files). Before acting on a task that touches one "
        "of these projects or topics, read that file with your file tool — it holds the details, "
        "decisions and gotchas.\n\n"
        f"{index.strip() or '_No memory index found._'}\n"
    )
    return _SECRETISH.sub("[redacted]", body)


def sync_rules_skill(force: bool = False) -> dict[str, Any]:
    """(Re)write the claude-code-rules skill when its sources changed. Returns its status.
    Without any Claude Code rules or memory there is nothing to carry over and no skill is written."""
    if not rules_available():
        return {"skill": RULES_SKILL, "available": False}
    claude_md, index, files = _rules_sources()
    digest = hashlib.sha256(
        "\x00".join([claude_md, index, *files]).encode()
    ).hexdigest()
    state_path = DATA_DIR / "rules.json"
    state = read_json(state_path, {})
    skill_md = RULES_SKILL_DIR / "SKILL.md"
    if force or state.get("digest") != digest or not skill_md.exists():
        write_text(skill_md, render_rules_skill(claude_md, index, files), mode=0o644)
        state = {"digest": digest, "synced_at": now_iso()}
        write_json(state_path, state)
    return {
        "skill": RULES_SKILL,
        "path": str(skill_md),
        "synced_at": state.get("synced_at"),
        "claude_md": CLAUDE_MD.exists(),
        "memory_files": len(files),
    }


# ---------------------------------------------------------------- upkeep (no-agent cron job)


def upkeep_main() -> int:
    """``reminders_upkeep.py``: archive every reminder's new run docs and keep the rules skill
    fresh. Prints nothing on success, so the cron job stays silent."""
    import sys

    reg = load_registry()
    problems = []
    for job_id, r in reg["reminders"].items():
        try:
            harvest(r["rid"], job_id)
        except Exception as exc:  # noqa: BLE001 - one bad reminder must not stop the others
            problems.append(f"{r.get('name', job_id)}: {exc}")
    try:
        sync_rules_skill()
    except Exception as exc:  # noqa: BLE001
        problems.append(f"rules skill: {exc}")
    if problems:
        print("Reminders upkeep hit problems:\n" + "\n".join(problems), file=sys.stderr)
        return 1
    return 0


_SHIM = '''#!/usr/bin/env python3
"""{doc} Installed by the Reminders plugin (~/.hermes/plugins/reminders); edit reminders_core.py there."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "plugins" / "reminders"))
from reminders_core import {entry}  # noqa: E402

raise SystemExit({entry}())
'''


def ensure_scripts() -> None:
    """Install the two tiny cron entry scripts (cron only runs files under HERMES_HOME/scripts)."""
    for name, entry, doc in (
        (
            WATCH_SCRIPT,
            "watch_main",
            "Hermes Reminders watch fetcher (a cron monitor_script).",
        ),
        (
            UPKEEP_SCRIPT,
            "upkeep_main",
            "Hermes Reminders upkeep (a silent no-agent cron job).",
        ),
    ):
        path = SCRIPTS_DIR / name
        text = _SHIM.format(doc=doc, entry=entry)
        if not path.exists() or path.read_text(encoding="utf-8") != text:
            write_text(path, text, mode=0o644)


def remove_reminder_data(rid: str) -> None:
    shutil.rmtree(reminder_dir(rid), ignore_errors=True)
