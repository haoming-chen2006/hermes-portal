"""Phone plugin backend, mounted at /api/plugins/phone/.

The Voice page (dashboard/app/, also embedded by the Webapp route #/voice) is a thin client:

  mic recording ──POST /transcribe──▶ Hermes STT (tools.voice_mode.transcribe_recording — the
                                       same call as /api/audio/transcribe; provider = stt.* config)
  text ─────────POST /turn──────────▶ `hermes -p phone-manager chat --format stream-json --resume`
                 GET  /runs/{id}      long-polls the streamed reply text
  sentence ─────POST /speak─────────▶ Hermes TTS (tools.tts_tool.text_to_speech_tool — the same call
                                       as /api/audio/speak; provider = tts.* config) → audio bytes

Language: the client sends ``lang`` ("en" | "zh") with /transcribe, /turn, /speak and /briefing; when
it does not, the Hermes app language (``display.language``) decides. Chinese gives Whisper a ``zh``
hint, speaks with a Chinese Edge voice and asks the agent to answer in Chinese. English is untouched.

POST /ask is the Siri / Shortcuts door: bearer-token only (Hermes' dashboard token-auth seam,
registered for that one exact path), plain-text in, plain-text reply out, so a Shortcut can be
"Dictate Text → Get Contents of URL → Speak Text" with no browser at all.

Handlers are plain ``def`` so blocking work runs in FastAPI's worker threads.
"""

from __future__ import annotations

import base64
import binascii
import hmac
import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel

router = APIRouter()
log = logging.getLogger(__name__)

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
DATA = PLUGIN_ROOT / "data"
STATE_FILE = DATA / "state.json"
HISTORY_FILE = DATA / "history.jsonl"
TOKEN_FILE = DATA / "siri_token"
ASK_PATH = "/api/plugins/phone/ask"

DEFAULT_PROFILE = "phone-manager"
TURN_BUDGET = 600  # seconds before a wedged turn is killed
IDLE_NEW_SESSION = (
    3 * 3600
)  # a conversation idle this long starts a fresh Hermes session
ASK_WAIT = (
    45  # Siri waits this long for a reply before getting a "still working" answer
)
MAX_AUDIO_BYTES = 20 * 1024 * 1024
MAX_SPEAK_CHARS = 4000

_lock = threading.RLock()
_runs: dict[str, Run] = {}
_active_run: str | None = None

_AUDIO_EXT = {
    "audio/webm": ".webm",
    "video/webm": ".webm",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/x-m4a": ".m4a",
    "audio/aac": ".aac",
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
}
_SPEAK_MIME = {
    ".mp3": "audio/mpeg",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
}


# ---------------------------------------------------------------- state


def _read_json(path: Path, default: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _state() -> dict[str, Any]:
    state = _read_json(STATE_FILE, {})
    return state if isinstance(state, dict) else {}


def _save_state(state: dict[str, Any]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = STATE_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, indent=1), encoding="utf-8")
    tmp.replace(STATE_FILE)


def _hermes_root() -> Path:
    home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    return home.parent.parent if home.parent.name == "profiles" else home


def _portal_settings() -> dict[str, Any]:
    """Owner settings from <Hermes root>/portal.yaml (install/templates/portal.yaml.example)."""
    try:
        import hermes_yaml as yaml

        data = yaml.safe_load(
            (_hermes_root() / "portal.yaml").read_text(encoding="utf-8-sig")
        )
    except Exception:  # noqa: BLE001 — a missing or broken settings file means "no settings"
        return {}
    return data if isinstance(data, dict) else {}


def _profile() -> str:
    """The chosen profile, or Hermes's built-in ``default`` when that profile does not exist."""
    name = str(_state().get("profile") or DEFAULT_PROFILE)
    if name != "default" and not (_hermes_root() / "profiles" / name).is_dir():
        return "default"
    return name


def _append_history(entry: dict[str, Any]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    with HISTORY_FILE.open("a", encoding="utf-8") as fh:
        fh.write(
            json.dumps({"ts": int(time.time()), **entry}, ensure_ascii=False) + "\n"
        )


def _history(limit: int = 40) -> list[dict[str, Any]]:
    try:
        lines = HISTORY_FILE.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    out = []
    for line in lines[-limit * 3 :]:
        try:
            out.append(json.loads(line))
        except ValueError:
            continue
    return out[-limit:]


def _conversation_id() -> str:
    """The current conversation (a UI grouping; maps 1:1 to a Hermes session once it has one)."""
    with _lock:
        state = _state()
        last = int(state.get("last_turn_at") or 0)
        if not state.get("conversation") or (
            last and time.time() - last > IDLE_NEW_SESSION
        ):
            state.update(conversation=uuid.uuid4().hex[:10], session_id=None)
            _save_state(state)
        return state["conversation"]


# ---------------------------------------------------------------- hermes cli


def _hermes() -> str:
    for cand in (shutil.which("hermes"), str(Path.home() / ".local/bin/hermes")):
        if cand and Path(cand).exists():
            return cand
    raise HTTPException(status_code=500, detail="hermes CLI not found")


def _clean_env() -> dict[str, str]:
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith("HERMES_") or k == "HERMES_BIN"
    }
    env["PATH"] = os.pathsep.join(
        [
            env.get("PATH", ""),
            "/opt/homebrew/bin",
            "/usr/local/bin",
            str(Path.home() / ".local/bin"),
        ]
    )
    return env


class Run:
    def __init__(self, text: str, source: str, prompt_suffix: str = "") -> None:
        self.id = uuid.uuid4().hex[:12]
        self.user_text = text
        # What the agent gets; history keeps user_text.
        self.prompt = text + prompt_suffix
        self.source = source
        self.text = ""
        self.tools: list[str] = []
        self.done = False
        self.error = ""
        self.stopped = False
        self.started = time.time()
        self.first_text_at: float | None = None
        self.proc: subprocess.Popen | None = None
        self.cond = threading.Condition()

    def view(self, offset: int) -> dict[str, Any]:
        return {
            "id": self.id,
            "offset": len(self.text),
            "delta": self.text[offset:],
            "text": self.text,
            "tools": self.tools,
            "done": self.done,
            "error": self.error,
            "stopped": self.stopped,
            "first_text_ms": int((self.first_text_at - self.started) * 1000)
            if self.first_text_at
            else None,
            "elapsed_ms": int((time.time() - self.started) * 1000),
        }

    def notify(self) -> None:
        with self.cond:
            self.cond.notify_all()


def _finish(run: Run, result: dict[str, Any]) -> None:
    """Publish the turn as done (session id, history) — called on the stream's `result` event, so
    the client can speak the last sentence without waiting ~2 s for the hermes process to exit."""
    global _active_run
    if run.done:
        return
    final = (result.get("text") or run.text).strip()
    if final and len(final) > len(run.text.strip()):
        run.text = final
    if result.get("error") and not run.stopped:
        run.error = str(result["error"])[:600]
    with _lock:
        state = _state()
        if result.get("session_id"):
            state["session_id"] = result["session_id"]
        state["last_turn_at"] = int(time.time())
        _save_state(state)
        conv = state.get("conversation")
        if run.text.strip():
            _append_history(
                {
                    "role": "assistant",
                    "text": run.text.strip(),
                    "conversation": conv,
                    "run": run.id,
                    "tools": run.tools[:12],
                    "stopped": run.stopped,
                }
            )
        if run.error:
            _append_history(
                {
                    "role": "error",
                    "text": run.error,
                    "conversation": conv,
                    "run": run.id,
                }
            )
        if _active_run == run.id:
            _active_run = None
    run.done = True
    run.notify()


def _drive(run: Run) -> None:
    state = _state()
    args = [
        _hermes(),
        "-p",
        _profile(),
        "chat",
        "--query-file",
        "-",
        "--format",
        "stream-json",
    ]
    if state.get("session_id"):
        args += ["--resume", state["session_id"]]
    result: dict[str, Any] = {}
    with tempfile.TemporaryFile(
        mode="w+", encoding="utf-8", errors="replace"
    ) as stderr:
        try:
            run.proc = subprocess.Popen(
                args,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=stderr,
                text=True,
                cwd=str(Path.home()),
                env=_clean_env(),
                errors="replace",
            )
            assert run.proc.stdin and run.proc.stdout
            run.proc.stdin.write(run.prompt)
            run.proc.stdin.close()
            deadline = time.monotonic() + TURN_BUDGET
            for line in run.proc.stdout:
                try:
                    ev = json.loads(line)
                except ValueError:
                    continue
                kind = ev.get("type")
                if kind == "text":
                    if run.first_text_at is None:
                        run.first_text_at = time.time()
                    run.text += ev.get("text", "")
                    run.notify()
                elif kind == "tool_use":
                    run.tools.append(str(ev.get("name") or "tool"))
                    run.notify()
                elif kind == "result":
                    result = ev
                    _finish(run, result)
                if time.monotonic() > deadline:
                    run.proc.kill()
                    result = {"error": "The turn took too long and was stopped."}
                    break
            run.proc.wait(timeout=30)
            if not result and run.proc.returncode and not run.stopped:
                stderr.seek(0)
                err = stderr.read()[-400:].strip()
                result = {"error": err or f"hermes exited with {run.proc.returncode}"}
        except (OSError, subprocess.SubprocessError, HTTPException) as exc:
            result = {"error": str(getattr(exc, "detail", exc))}
    _finish(run, result)
    _gc_runs()


def _gc_runs() -> None:
    cutoff = time.time() - 1800
    with _lock:
        for rid in [r.id for r in _runs.values() if r.done and r.started < cutoff]:
            _runs.pop(rid, None)


def _stop(run: Run) -> None:
    run.stopped = True
    if run.proc and run.proc.poll() is None:
        run.proc.terminate()
        try:
            run.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            run.proc.kill()


def _start_turn(text: str, source: str, lang: Any = None) -> Run:
    """Start a turn; a turn still running is interrupted first (talking over it = barge-in)."""
    global _active_run
    text = text.strip()
    if not text:
        raise HTTPException(status_code=400, detail="Say or type something first.")
    conv = _conversation_id()
    with _lock:
        previous = _runs.get(_active_run or "")
    if previous and not previous.done:
        _stop(previous)
        with previous.cond:
            previous.cond.wait_for(lambda: previous.done, timeout=10)
    run = Run(text, source, _reply_language_line(lang))
    with _lock:
        _runs[run.id] = run
        _active_run = run.id
        _append_history(
            {
                "role": "user",
                "text": text,
                "conversation": conv,
                "run": run.id,
                "source": source,
            }
        )
    threading.Thread(
        target=_drive, args=(run,), daemon=True, name=f"phone-turn-{run.id}"
    ).start()
    return run


# ---------------------------------------------------------------- speech (Hermes providers)


def _hermes_config() -> dict[str, Any]:
    try:
        from hermes_cli.config import load_config

        cfg = load_config()
        return cfg if isinstance(cfg, dict) else {}
    except Exception:  # noqa: BLE001 — best effort, never break the router
        return {}


# ---------------------------------------------------------------- language


def _norm_lang(value: Any) -> str:
    """Any Chinese tag (zh, zh-CN, zh-hant…) -> "zh", any other tag -> "en", none -> ""."""
    tag = str(value or "").strip().lower()
    if not tag:
        return ""
    return "zh" if tag.startswith("zh") else "en"


def _app_language() -> str:
    """The Hermes app language (``display.language`` in config.yaml) as "zh" or "en"."""
    display = _hermes_config().get("display")
    return (
        _norm_lang(display.get("language") if isinstance(display, dict) else "") or "en"
    )


def _lang(value: Any = None) -> str:
    """The language of one request: what the client sent, else the app language."""
    return _norm_lang(value) or _app_language()


def _reply_language_line(lang: Any = None) -> str:
    """'' for English; an instruction line when the language is Chinese. ``lang`` is the voice
    client's own choice; without one (Siri, an older client) ``display.language`` decides."""
    if _lang(lang) != "zh":
        return ""
    return "\n\nWrite your reply in Simplified Chinese (简体中文)."


STT_MODEL = "whisper-1"
# Proper nouns Whisper-family models otherwise mangle in the owner's requests: ``voice_vocabulary``
# in portal.yaml (a list of names and terms). Without it no vocabulary prompt is sent.
_VOCAB_TERMS = [
    str(term).strip()
    for term in (_portal_settings().get("voice_vocabulary") or [])
    if str(term).strip()
]
STT_VOCAB = ", ".join(_VOCAB_TERMS) + "." if _VOCAB_TERMS else ""


# Chinese: the ``zh`` hint stops short clips being heard as Japanese/Cantonese, and a prompt written
# in Simplified Chinese keeps whisper-1 from answering in Traditional characters.
STT_PROMPT_ZH = (
    "以下是普通话的句子，使用简体中文，可能夹杂英文名称："
    + STT_VOCAB.replace(", ", "、").rstrip(".")
    + "。"
    if STT_VOCAB
    else "以下是普通话的句子，使用简体中文。"
)

_VOCAB_WORDS = set(re.findall(r"[a-z0-9]+", STT_VOCAB.lower()))
_CJK_RE = re.compile(r"[\u3400-\u9fff]")
_PUNCT_RE = re.compile(r"[\W_]+")
_PROMPT_ZH_FLAT = _PUNCT_RE.sub("", STT_PROMPT_ZH).lower()
# What whisper-1 writes for silence when told the audio is Chinese (Simplified and Traditional).
_ZH_HALLUCINATIONS = {
    "谢谢观看",
    "謝謝觀看",
    "谢谢收看",
    "謝謝收看",
    "谢谢大家",
    "謝謝大家",
    "感谢观看",
    "感謝觀看",
    "多谢观看",
    "多謝觀看",
}
_ZH_HALLUCINATION_MARKS = (
    "amaraorg",
    "明镜与点点",
    "明鏡與點點",
    "字幕by",
    "字幕志愿者",
    "字幕志願者",
    "独播剧场",
    "獨播劇場",
    "点赞订阅",
    "點贊訂閱",
)


def _echoes_vocab(text: str) -> bool:
    """Whisper given a prompt can 'hear' the prompt itself in near-silence."""
    words = re.findall(r"[a-z0-9]+", text.lower())
    return len(words) >= 3 and sum(w in _VOCAB_WORDS for w in words) / len(words) > 0.6


def _zh_noise(text: str) -> bool:
    """A Chinese-mode transcript that is the prompt echoed back or a known silence hallucination."""
    flat = _PUNCT_RE.sub("", text).lower()
    if not flat:
        return False
    if _CJK_RE.search(flat) and len(flat) >= 4 and flat in _PROMPT_ZH_FLAT:
        return True
    return flat in _ZH_HALLUCINATIONS or any(m in flat for m in _ZH_HALLUCINATION_MARKS)


def _transcribe(path: str, lang: str = "en") -> dict[str, Any]:
    """Fast path: OpenAI whisper-1 through Hermes' own OpenAI STT backend (~1-2 s vs ~3 s for local
    whisper base, more accurate on noisy phone audio, $0.006/min). NOT gpt-4o(-mini)-transcribe: in
    testing those sometimes *answer* a spoken request ("tell me a story…" came back as a story) —
    fatal when every utterance is a request. Any failure falls back to the provider configured in
    Hermes (stt.* — local whisper here) via the same call /api/audio/transcribe uses.
    ``data/state.json`` ``"stt": "hermes"`` turns the fast path off.
    ``lang="zh"`` adds the Whisper language hint and the Chinese prompt; English sends neither (the
    fallback provider keeps its own ``stt.language`` setting either way)."""
    from tools.voice_mode import (
        is_voice_stop_phrase,
        is_whisper_hallucination,
        transcribe_recording,
    )

    if _state().get("stt", "openai") == "openai":
        try:
            from tools.transcription_cloud import _transcribe_openai

            if lang == "zh":
                result = _transcribe_openai(
                    path, STT_MODEL, prompt=STT_PROMPT_ZH, language="zh"
                )
            else:
                result = _transcribe_openai(path, STT_MODEL, prompt=STT_VOCAB or None)
            if result.get("success"):
                text = str(result.get("transcript") or "")
                if (
                    _echoes_vocab(text)
                    or (lang == "zh" and _zh_noise(text))
                    or (
                        is_whisper_hallucination(text)
                        and not is_voice_stop_phrase(text)
                    )
                ):
                    return {"success": True, "transcript": "", "provider": "openai"}
                return {**result, "provider": f"openai:{STT_MODEL}"}
            log.info("phone: OpenAI STT failed, falling back: %s", result.get("error"))
        except Exception as exc:  # noqa: BLE001 — best effort, never break the router
            log.info("phone: OpenAI STT unavailable, falling back: %s", exc)
    return transcribe_recording(path)


_SPEECH_CLEAN = [
    (re.compile(r"```.*?```", re.DOTALL), " "),
    (re.compile(r"`([^`]*)`"), r"\1"),
    (re.compile(r"!\[[^\]]*\]\([^)]*\)"), ""),
    (re.compile(r"\[([^\]]+)\]\([^)]*\)"), r"\1"),
    (re.compile(r"https?://\S+"), "a link"),
    (re.compile(r"^\s{0,3}(#{1,6}|[-*+]|\d+[.)])\s+", re.MULTILINE), ""),
    (re.compile(r"[*_~|>#]+"), ""),
]


def speakable(text: str, lang: str = "en") -> str:
    for pattern, repl in _SPEECH_CLEAN:
        if lang == "zh" and repl == "a link":
            repl = "链接"
        text = pattern.sub(repl, text)
    return re.sub(r"\s+", " ", text).strip()


# Edge's English voices cannot pronounce Chinese at all; this one reads Chinese and the English
# names mixed into it. ``data/state.json`` ``"tts_voice_zh"`` picks another Edge zh-CN voice.
TTS_VOICE_ZH = "zh-CN-XiaoxiaoNeural"


def _synthesize_zh_edge(text: str, out: str) -> str | None:
    """Speak ``text`` with the Chinese Edge voice into ``out``; the provider name, or None when
    Hermes' TTS provider is not Edge (OpenAI, ElevenLabs… voices are multilingual: leave them be).
    text_to_speech_tool has no per-call voice for Edge, so this runs the same generator it runs,
    with ``tts.edge.voice`` swapped on a copy of the config."""
    from tools.tts_tool import _get_provider, _load_tts_config, _run_edge_tts

    cfg = _load_tts_config()
    if _get_provider(cfg) != "edge":
        return None
    try:
        from tools.tts_text_normalize import prepare_spoken_text

        text = prepare_spoken_text(text, max_chars=None) or text
    except Exception:  # noqa: BLE001 — the tool itself falls back to the raw text here
        text = text.strip()
    voice = str(_state().get("tts_voice_zh") or TTS_VOICE_ZH)
    edge = {**(cfg.get("edge") or {}), "voice": voice}
    _run_edge_tts(text, out, {**cfg, "edge": edge})
    return f"edge:{voice}" if os.path.getsize(out) else None


def _synthesize(text: str, lang: str = "en") -> tuple[bytes, str, str]:
    from tools.tts_tool import text_to_speech_tool

    with tempfile.TemporaryDirectory(prefix="hermes-phone-tts-") as tmp:
        out = os.path.join(tmp, "speech.mp3")
        if lang == "zh":
            try:
                provider = _synthesize_zh_edge(text, out)
            except Exception as exc:  # noqa: BLE001 — fall back to the configured voice
                log.info("phone: Chinese Edge voice failed, using the default: %s", exc)
                provider = None
            if provider:
                return Path(out).read_bytes(), "audio/mpeg", provider
        raw = text_to_speech_tool(text, output_path=out)
        result = json.loads(raw) if isinstance(raw, str) else raw
        if not result.get("success"):
            raise HTTPException(
                status_code=502, detail=result.get("error") or "Speech synthesis failed"
            )
        path = result.get("file_path") or out
        try:
            data = Path(path).read_bytes()
        finally:
            if not str(path).startswith(tmp):
                Path(path).unlink(missing_ok=True)
    mime = _SPEAK_MIME.get(Path(path).suffix.lower(), "audio/mpeg")
    return data, mime, str(result.get("provider") or "")


# ---------------------------------------------------------------- briefing (hub CLI)


def _hub_bin() -> str | None:
    for cand in (
        _hermes_root() / "plugins/hub/bin/hub",
        Path.home() / ".local/bin/hub",
    ):
        if cand.exists():
            return str(cand)
    return shutil.which("hub")


def _hub(*args: str) -> Any:
    hub = _hub_bin()
    if not hub:
        return None
    try:
        out = subprocess.run(
            [hub, *args],
            capture_output=True,
            text=True,
            timeout=15,
            env=_clean_env(),
            check=False,
        )
        return json.loads(out.stdout) if out.stdout.strip().startswith("{") else None
    except (OSError, subprocess.SubprocessError, ValueError):
        return None


def _split_row(row: str) -> list[str]:
    return [part.strip() for part in str(row).split("|")]


def _email_card(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        return {"ok": False}
    items = []
    for row in data.get("items") or []:
        parts = _split_row(row)
        if len(parts) >= 2:
            label = re.sub(r"^\[[^\]]+\]\s*", "", parts[1])
            tag = re.match(r"^\[([^\]]+)\]", parts[1])
            items.append(
                {
                    "text": label,
                    "tag": tag.group(1) if tag else "",
                    "draft": "draft ready" in row,
                }
            )
    return {
        "ok": True,
        "summary": data.get("summary") or "",
        "counts": data.get("counts") or {},
        "generated_at": data.get("generated_at"),
        "items": items[:4],
    }


def _schedule_card(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        return {"ok": False}
    jobs = []
    for row in data.get("jobs") or []:
        parts = _split_row(row)
        if len(parts) < 5 or parts[2] != "scheduled":
            continue
        nxt = parts[4].removeprefix("next").strip()
        error = nxt.endswith("ERROR")
        jobs.append(
            {
                "name": re.sub(r"\s*@\S+$", "", parts[1]),
                "next": nxt.replace("ERROR", "").strip(),
                "error": error,
            }
        )
    jobs.sort(key=lambda j: j["next"] or "9999")
    return {
        "ok": True,
        "active": data.get("active"),
        "errors": sum(j["error"] for j in jobs),
        "failing": [j["name"] for j in jobs if j["error"]][:3],
        "next": [j for j in jobs if not j["error"]][:4],
    }


def _projects_card(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict):
        return {"ok": False}
    projects = sorted(
        data.get("projects") or [],
        key=lambda p: str(p.get("last_activity") or ""),
        reverse=True,
    )
    return {
        "ok": True,
        "items": [
            {
                "slug": p.get("slug"),
                "name": p.get("name"),
                "open": p.get("cards_open", 0),
                "done": p.get("cards_done", 0),
                "last": p.get("last_activity"),
            }
            for p in projects[:5]
        ],
    }


def _briefing_speech_zh(
    email: dict[str, Any], schedule: dict[str, Any], projects: dict[str, Any]
) -> str:
    parts = []
    if email.get("ok"):
        counts = email.get("counts") or {}
        urgent, reply = counts.get("urgent", 0), counts.get("needs_reply", 0)
        parts.append(
            f"邮件：{urgent} 封紧急，{reply} 封待回复。{email.get('summary', '')}"
        )
    if schedule.get("ok") and schedule.get("next"):
        first = schedule["next"][0]
        parts.append(f"下一个定时任务：{first['name']}，时间 {first['next'][-5:]}。")
        if schedule.get("errors"):
            parts.append(f"有 {schedule['errors']} 个定时任务运行失败。")
    if projects.get("ok") and projects.get("items"):
        busy = [p for p in projects["items"] if p.get("open")]
        if busy:
            parts.append(
                "还有未完成任务的项目："
                + "、".join(f"{p['name']}（{p['open']} 个）" for p in busy[:3])
                + "。"
            )
        else:
            parts.append(
                f"项目里没有未完成的任务；最近的项目是 {projects['items'][0]['name']}。"
            )
    return " ".join(speakable(p, "zh") for p in parts if p)


def _briefing_speech(
    email: dict[str, Any],
    schedule: dict[str, Any],
    projects: dict[str, Any],
    lang: str = "en",
) -> str:
    if lang == "zh":
        return _briefing_speech_zh(email, schedule, projects)
    parts = []
    if email.get("ok"):
        counts = email.get("counts") or {}
        urgent, reply = counts.get("urgent", 0), counts.get("needs_reply", 0)
        parts.append(
            f"Email: {urgent} urgent and {reply} needing a reply. {email.get('summary', '')}"
        )
    if schedule.get("ok") and schedule.get("next"):
        first = schedule["next"][0]
        parts.append(f"Next scheduled job: {first['name']}, at {first['next'][-5:]}.")
        if schedule.get("errors"):
            parts.append(f"{schedule['errors']} scheduled jobs are failing.")
    if projects.get("ok") and projects.get("items"):
        busy = [p for p in projects["items"] if p.get("open")]
        if busy:
            parts.append(
                "Open cards in "
                + ", ".join(f"{p['name']} ({p['open']})" for p in busy[:3])
                + "."
            )
        else:
            parts.append(
                f"No open project cards; most recent project is {projects['items'][0]['name']}."
            )
    return " ".join(speakable(p) for p in parts if p)


# ---------------------------------------------------------------- Siri token (Hermes token-auth seam)


def _siri_token(create: bool = True) -> str:
    try:
        token = TOKEN_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        token = ""
    if not token and create:
        DATA.mkdir(parents=True, exist_ok=True)
        token = secrets.token_urlsafe(32)
        TOKEN_FILE.write_text(token + "\n", encoding="utf-8")
        TOKEN_FILE.chmod(0o600)
    return token


def _signin_configured() -> bool:
    """True once the Webapp has a sign-in of its own (username and password)."""
    dashboard = _hermes_config().get("dashboard")
    basic = dashboard.get("basic_auth") if isinstance(dashboard, dict) else None
    if not isinstance(basic, dict):
        return False
    return bool(basic.get("username")) and bool(
        basic.get("password_hash") or basic.get("password")
    )


def _register_siri_door() -> None:
    """Opt POST /ask into Hermes' bearer-token seam with a provider that accepts only our token.

    Only once a sign-in exists: Hermes treats any registered provider as "sign-in is set up", so a
    token-only provider on a fresh install would hide its prompt for a username and password and
    leave the Webapp with no way to sign in. Called again from GET /siri, so setting the password
    later needs no restart.
    """
    if not _signin_configured():
        return
    try:
        from hermes_cli.dashboard_auth import DashboardAuthProvider, TokenPrincipal
        from hermes_cli.dashboard_auth.registry import get_provider, register_provider
        from hermes_cli.dashboard_auth.token_auth import register_token_route
    except Exception as exc:  # noqa: BLE001 — best effort, never break the router
        log.info("phone: token seam unavailable (%s)", exc)
        return

    class PhoneSiriTokenProvider(DashboardAuthProvider):
        name = "phone-siri"
        display_name = "Phone / Siri shortcut (service credential)"
        supports_token = True
        supports_session = False
        interactive_login = False

        def verify_token(self, *, token: str) -> TokenPrincipal | None:
            mine = _siri_token(create=False)
            if token and mine and hmac.compare_digest(token.encode(), mine.encode()):
                return TokenPrincipal(
                    principal="phone-siri", provider=self.name, scopes=("phone.ask",)
                )
            return None

        def start_login(self, *, redirect_uri: str):
            raise NotImplementedError("service credential")

        def complete_login(
            self, *, code: str, state: str, code_verifier: str, redirect_uri: str
        ):
            raise NotImplementedError("service credential")

        def verify_session(self, *, access_token: str):
            return None

        def refresh_session(self, *, refresh_token: str):
            raise NotImplementedError("service credential")

        def revoke_session(self, *, refresh_token: str) -> None:
            return None

    try:
        if get_provider("phone-siri") is None:
            register_provider(PhoneSiriTokenProvider())
        register_token_route(ASK_PATH)
        _siri_token()
    except Exception as exc:  # noqa: BLE001 — best effort, never break the router
        log.warning("phone: could not register the Siri token door: %s", exc)


_register_siri_door()


# ---------------------------------------------------------------- routes


class TranscribeBody(BaseModel):
    data_url: str
    mime_type: str | None = None
    lang: str | None = None


class TurnBody(BaseModel):
    text: str
    source: str = "voice"
    lang: str | None = None


class SpeakBody(BaseModel):
    text: str
    lang: str | None = None


class ProfileBody(BaseModel):
    profile: str


@router.get("/status")
def status() -> dict[str, Any]:
    cfg = _hermes_config()
    stt = cfg.get("stt") if isinstance(cfg.get("stt"), dict) else {}
    tts = cfg.get("tts") if isinstance(cfg.get("tts"), dict) else {}
    state = _state()
    wake = cfg.get("wake_word") if isinstance(cfg.get("wake_word"), dict) else {}
    return {
        "profile": _profile(),
        "conversation": state.get("conversation"),
        "session_id": state.get("session_id"),
        "busy": bool(_active_run),
        "stt": {
            "enabled": stt.get("enabled", True),
            "provider": (
                f"openai {STT_MODEL} (falls back to "
                + (stt.get("provider") or "local")
                + ")"
                if state.get("stt", "openai") == "openai"
                else stt.get("provider") or "local"
            ),
        },
        "tts": {"provider": tts.get("provider") or "edge"},
        "wake_word": bool(wake.get("enabled")),
        "host": os.uname().nodename,
        "language": _app_language(),
        "owner_name": str(_portal_settings().get("owner_name") or "").strip(),
    }


@router.post("/transcribe")
def transcribe(body: TranscribeBody) -> dict[str, Any]:
    data_url = (body.data_url or "").strip()
    if not data_url.startswith("data:") or "," not in data_url:
        raise HTTPException(status_code=400, detail="Invalid audio payload")
    header, encoded = data_url.split(",", 1)
    mime = (
        (body.mime_type or header[5:].split(";", 1)[0] or "audio/webm")
        .split(";", 1)[0]
        .strip()
        .lower()
    )
    try:
        audio = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(
            status_code=400, detail="Audio payload is not valid base64"
        ) from None
    if not audio:
        raise HTTPException(status_code=400, detail="Empty recording")
    if len(audio) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Recording is too long")
    started = time.time()
    with tempfile.NamedTemporaryFile(
        prefix="hermes-phone-", suffix=_AUDIO_EXT.get(mime, ".webm"), delete=False
    ) as tmp:
        tmp.write(audio)
        path = tmp.name
    try:
        result = _transcribe(path, _lang(body.lang))
    finally:
        Path(path).unlink(missing_ok=True)
    ms = int((time.time() - started) * 1000)
    if not result.get("success"):
        err = str(result.get("error") or "Transcription failed")
        if "empty transcript" in err.lower():
            return {"text": "", "provider": result.get("provider"), "ms": ms}
        raise HTTPException(status_code=502, detail=err)
    return {
        "text": str(result.get("transcript") or "").strip(),
        "provider": result.get("provider"),
        "ms": ms,
    }


@router.post("/turn")
def turn(body: TurnBody) -> dict[str, Any]:
    run = _start_turn(
        body.text,
        body.source if body.source in ("voice", "typed") else "voice",
        body.lang,
    )
    return {"run_id": run.id}


@router.get("/runs/{run_id}")
def run_status(run_id: str, offset: int = 0, wait: float = 20.0) -> dict[str, Any]:
    with _lock:
        run = _runs.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Unknown run")
    wait = max(0.0, min(wait, 25.0))
    with run.cond:
        run.cond.wait_for(lambda: run.done or len(run.text) > offset, timeout=wait)
    return run.view(max(0, offset))


@router.post("/runs/{run_id}/stop")
def run_stop(run_id: str) -> dict[str, Any]:
    with _lock:
        run = _runs.get(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Unknown run")
    _stop(run)
    return {"ok": True}


@router.post("/speak")
def speak(body: SpeakBody) -> Response:
    lang = _lang(body.lang)
    text = speakable(body.text or "", lang)[:MAX_SPEAK_CHARS]
    if not text:
        raise HTTPException(status_code=400, detail="Nothing to say")
    started = time.time()
    data, mime, provider = _synthesize(text, lang)
    return Response(
        content=data,
        media_type=mime,
        headers={
            "Cache-Control": "no-store",
            "X-TTS-Provider": provider,
            "X-TTS-Ms": str(int((time.time() - started) * 1000)),
        },
    )


@router.get("/history")
def history() -> dict[str, Any]:
    conv = _conversation_id()
    items = [e for e in _history(80) if e.get("conversation") == conv]
    with _lock:
        active = _runs.get(_active_run or "")
    return {
        "conversation": conv,
        "items": items[-40:],
        "active": active.view(0) if active and not active.done else None,
    }


@router.post("/reset")
def reset() -> dict[str, Any]:
    with _lock:
        active = _runs.get(_active_run or "")
    if active and not active.done:
        _stop(active)
    with _lock:
        state = _state()
        state.update(
            conversation=uuid.uuid4().hex[:10], session_id=None, last_turn_at=0
        )
        _save_state(state)
    return {"ok": True, "conversation": state["conversation"]}


@router.get("/profiles")
def profiles() -> dict[str, Any]:
    root = _hermes_root() / "profiles"
    names = (
        sorted(
            p.name
            for p in root.iterdir()
            if p.is_dir() and not p.name.startswith("template-")
        )
        if root.is_dir()
        else []
    )
    return {"current": _profile(), "profiles": ["default", *names]}


@router.put("/profile")
def set_profile(body: ProfileBody) -> dict[str, Any]:
    name = body.profile.strip()
    if name not in profiles()["profiles"]:
        raise HTTPException(status_code=404, detail="No such profile")
    with _lock:
        state = _state()
        state.update(
            profile=name,
            conversation=uuid.uuid4().hex[:10],
            session_id=None,
            last_turn_at=0,
        )
        _save_state(state)
    return {"ok": True, "profile": name}


@router.get("/briefing")
def briefing(lang: str = "") -> dict[str, Any]:
    with ThreadPoolExecutor(max_workers=3) as pool:
        email_f, sched_f, proj_f = (
            pool.submit(_hub, cmd) for cmd in ("email", "schedule", "projects")
        )
        email, schedule, projects = (
            _email_card(email_f.result()),
            _schedule_card(sched_f.result()),
            _projects_card(proj_f.result()),
        )
    return {
        "email": email,
        "schedule": schedule,
        "projects": projects,
        "speech": _briefing_speech(email, schedule, projects, _lang(lang)),
    }


@router.get("/siri")
def siri_setup(request: Request) -> dict[str, Any]:
    _register_siri_door()
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or ""
    return {
        "token": _siri_token(),
        "url": f"https://{host}{ASK_PATH}" if host else ASK_PATH,
    }


@router.post("/siri/rotate")
def siri_rotate() -> dict[str, Any]:
    TOKEN_FILE.unlink(missing_ok=True)
    return {"token": _siri_token()}


@router.post("/ask")
async def ask(request: Request) -> PlainTextResponse:
    """Siri / Shortcuts: bearer token, body = JSON {"text": ...} or plain text; reply = plain text.
    The JSON may carry "lang" ("en" | "zh"); without it the Hermes app language decides."""
    principal = getattr(request.state, "token_principal", None)
    if principal is None or getattr(principal, "provider", "") != "phone-siri":
        raise HTTPException(status_code=401, detail="Phone token required")
    raw = (await request.body()).decode("utf-8", "replace").strip()
    text = raw
    asked_lang = None
    if raw.startswith("{"):
        try:
            payload = json.loads(raw)
            text = str(payload.get("text") or "")
            asked_lang = payload.get("lang")
        except (ValueError, AttributeError):
            text = raw
    lang = _lang(asked_lang)
    import anyio

    def _wait() -> str:
        run = _start_turn(text, "siri", lang)
        with run.cond:
            run.cond.wait_for(lambda: run.done, timeout=ASK_WAIT)
        zh = lang == "zh"
        if not run.done:
            return (
                "我还在处理，答案稍后会显示在语音页面上。"
                if zh
                else "I'm still working on that. The answer will be on your Voice page."
            )
        if run.error and not run.text.strip():
            return ("抱歉，出错了：" if zh else "Sorry, that failed: ") + speakable(
                run.error, lang
            )[:200]
        return speakable(run.text, lang) or ("好了。" if zh else "Done.")

    reply = await anyio.to_thread.run_sync(_wait)
    return PlainTextResponse(reply)
