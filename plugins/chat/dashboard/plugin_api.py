"""Chat plugin backend, mounted at /api/plugins/chat/.

Each reply is a turn of the full Hermes agent profile ``assistant``
(``hermes -p assistant chat --format stream-json --resume <session>``): email/Google Workspace,
web + real browser, computer use, files/terminal, cron jobs, the ``hub`` memory of every past
conversation, artifacts. The model picker passes ``-m <model>`` through the LiteLLM router
(``auto`` = the router's complexity pick). Titles still come straight from LiteLLM; its master key
is read here from litellm/.env in this repo and never leaves the server.

Generation runs in a background thread per reply ("run") so it survives page reloads and
navigation. The page streams a run by long-polling ``GET /runs/{id}?c=<chars>&r=<chars>``: the
call returns as soon as there is new text past those offsets (or after ~15 s), which works over
``ctx.rest`` in every Webapp host (browser, Electron, remote) where a socket or SSE might not.

Conversations are one JSON file each under ../data/conversations/.
"""

from __future__ import annotations

import contextlib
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
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

router = APIRouter()
log = logging.getLogger(__name__)

PLUGIN_ROOT = Path(__file__).resolve().parent.parent
CONV_DIR = PLUGIN_ROOT / "data" / "conversations"
# The plugin is linked into Hermes from this repo; resolve() follows the link back to it. A plugin
# folder that was copied instead of linked falls back to the usual checkout location.
PORTAL_ROOT = Path(os.environ.get("HERMES_PORTAL_ROOT") or Path(__file__).resolve().parents[3])
if not (PORTAL_ROOT / "litellm").is_dir():
    PORTAL_ROOT = Path.home() / "hermes-portal"
ENV_PATH = PORTAL_ROOT / "litellm" / ".env"
ROUTER_URL = os.environ.get("HERMES_CHAT_ROUTER_URL", "http://127.0.0.1:4820/v1")
DEFAULT_MODEL = "auto"
TITLE_MODELS = ("gpt-6-luna", "claude-haiku-5-5")
POLL_WAIT_S = 15.0
SAVE_EVERY_S = 1.5
RUN_TTL_S = 600.0
MAX_HISTORY_CHARS = 400_000
ID_RE = re.compile(r"^[a-z0-9]{8,32}$")
AGENT_PROFILE = os.environ.get("HERMES_CHAT_PROFILE", "assistant")
TURN_BUDGET_S = 1800.0
FOOTER_RE = re.compile(r"(?:\n\s*(?:Session|session_id):\s*\S+\s*)+$")

SYSTEM_PROMPT = (
    "You are a helpful, knowledgeable assistant in a plain chat window. Answer directly and "
    "accurately; use Markdown (headings, lists, tables, fenced code with a language tag) when it "
    "helps, and keep simple answers short. Today is {today}."
)

MODEL_LABELS: dict[str, tuple[str, str]] = {
    "auto": ("Auto", "Hermes agent with all tools; picks a model by how hard the question is"),
    "claude-haiku-5-5": ("Claude Haiku 5.5", "Fast Anthropic model"),
    "claude-sonnet-5-5": ("Claude Sonnet 5.5", "Balanced Anthropic model"),
    "claude-opus-5-5": ("Claude Opus 5.5", "Most capable Anthropic model"),
    "gpt-6-luna": ("GPT-6 Luna", "Fast OpenAI model"),
    "gpt-6.2-sol": ("GPT-6.2 Sol", "Balanced OpenAI model"),
    "gpt-6.2-astra": ("GPT-6.2 Astra", "Most capable OpenAI model"),
}

_files_lock = threading.RLock()
_runs_lock = threading.Lock()
_runs: dict[str, Run] = {}
_models_cache: tuple[float, list[dict[str, Any]]] = (0.0, [])


# ---------------------------------------------------------------- helpers


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _new_id() -> str:
    return secrets.token_hex(8)


def _master_key() -> str:
    key = os.environ.get("LITELLM_MASTER_KEY", "")
    if not key and ENV_PATH.exists():
        for line in ENV_PATH.read_text().splitlines():
            name, _, value = line.strip().partition("=")
            if name.removeprefix("export ").strip() == "LITELLM_MASTER_KEY":
                key = value.strip().strip("'\"")
                break
    if not key:
        where = str(ENV_PATH).replace(str(Path.home()), "~", 1)
        raise HTTPException(status_code=503, detail=f"LITELLM_MASTER_KEY is not set in {where}.")
    return key


def _hermes_root() -> Path:
    home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    return home.parent.parent if home.parent.name == "profiles" else home


def _owner_name() -> str:
    """``owner_name`` from <Hermes root>/portal.yaml (install/templates/portal.yaml.example); '' when unset."""
    try:
        import hermes_yaml as yaml

        data = yaml.safe_load((_hermes_root() / "portal.yaml").read_text(encoding="utf-8-sig"))
    except Exception:  # noqa: BLE001 - a missing or broken settings file means "no name"
        return ""
    return str(data.get("owner_name") or "").strip() if isinstance(data, dict) else ""


def _agent_profile() -> str:
    """The profile that answers: ``assistant`` (or HERMES_CHAT_PROFILE), else Hermes's built-in default."""
    if (_hermes_root() / "profiles" / AGENT_PROFILE / "config.yaml").is_file():
        return AGENT_PROFILE
    return "default"


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {_master_key()}", "Content-Type": "application/json"}


def _conv_path(conv_id: str) -> Path:
    if not ID_RE.match(conv_id):
        raise HTTPException(status_code=404, detail="No such conversation.")
    return CONV_DIR / f"{conv_id}.json"


def _read(conv_id: str) -> dict[str, Any]:
    path = _conv_path(conv_id)
    with _files_lock:
        try:
            return json.loads(path.read_text())
        except FileNotFoundError:
            raise HTTPException(status_code=404, detail="No such conversation.") from None


def _write(conv: dict[str, Any]) -> None:
    path = _conv_path(conv["id"])
    with _files_lock:
        CONV_DIR.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(conv, ensure_ascii=False, indent=1))
        tmp.replace(path)


def _mutate(conv_id: str, fn: Any) -> dict[str, Any] | None:
    """Read-modify-write one conversation under the file lock; a deleted one is skipped."""
    with _files_lock:
        try:
            conv = _read(conv_id)
        except HTTPException:
            return None
        fn(conv)
        _write(conv)
        return conv


def _find(conv: dict[str, Any], msg_id: str) -> dict[str, Any] | None:
    return next((m for m in conv["messages"] if m["id"] == msg_id), None)


def _clip_title(text: str, n: int = 60) -> str:
    one = " ".join(text.split())
    return one if len(one) <= n else one[: n - 1].rstrip() + "…"


def _active_run(conv_id: str) -> Run | None:
    with _runs_lock:
        return next((r for r in _runs.values() if r.conv_id == conv_id and not r.done), None)


def _public(conv: dict[str, Any]) -> dict[str, Any]:
    run = _active_run(conv["id"])
    out = dict(conv)
    if run is None:
        # A reply cut off by a gateway restart can never finish; say so instead of spinning.
        for m in out["messages"]:
            if m.get("status") == "streaming":
                m["status"] = "interrupted"
    out["active_run"] = {"id": run.id, "message_id": run.msg_id} if run else None
    return out


def _summary(conv: dict[str, Any]) -> dict[str, Any]:
    last = next((m for m in reversed(conv["messages"]) if m.get("content")), None)
    return {
        "id": conv["id"],
        "title": conv.get("title") or "New chat",
        "model": conv.get("model", DEFAULT_MODEL),
        "created_at": conv.get("created_at"),
        "updated_at": conv.get("updated_at"),
        "preview": _clip_title(last["content"], 120) if last else "",
        "count": len(conv["messages"]),
    }


# ---------------------------------------------------------------- runs


class Run:
    def __init__(
        self,
        conv_id: str,
        msg_id: str,
        model: str,
        messages: list[dict[str, str]],
        title_after: bool,
        query: str = "",
        resume: str | None = None,
    ):
        self.id = _new_id()
        self.query = query
        self.resume = resume
        self.proc: subprocess.Popen | None = None
        self.conv_id = conv_id
        self.msg_id = msg_id
        self.model = model
        self.messages = messages
        self.title_after = title_after
        self.content = ""
        self.reasoning = ""
        self.served_model: str | None = None
        self.status: Literal["streaming", "done", "stopped", "error"] = "streaming"
        self.error: str | None = None
        self.started = time.monotonic()
        self.first_token_s: float | None = None
        self.reasoning_s: float | None = None
        self.finished_at = 0.0
        self.cond = threading.Condition()
        self.stop_event = threading.Event()
        self._resp: httpx.Response | None = None

    @property
    def done(self) -> bool:
        return self.status != "streaming"

    def start(self) -> None:
        threading.Thread(target=self._run, name=f"chat-run-{self.id}", daemon=True).start()

    def stop(self) -> None:
        """Stop now: the message is final at once, even while the reader is blocked on a silent stream."""
        self.stop_event.set()
        self._finish("stopped")
        resp = self._resp
        if resp is not None:
            with contextlib.suppress(Exception):
                resp.close()
        proc = self.proc
        if proc is not None and proc.poll() is None:
            with contextlib.suppress(Exception):
                proc.terminate()

    def snapshot(self, c: int, r: int) -> dict[str, Any]:
        return {
            "id": self.id,
            "message_id": self.msg_id,
            "content": self.content[c:],
            "reasoning": self.reasoning[r:],
            "c": len(self.content),
            "r": len(self.reasoning),
            "status": self.status,
            "error": self.error,
            "served_model": self.served_model,
            "reasoning_s": self.reasoning_s,
        }

    def _append(self, content: str = "", reasoning: str = "") -> None:
        with self.cond:
            if self.done:
                return
            if reasoning:
                self.reasoning += reasoning
            if content:
                if self.first_token_s is None:
                    self.first_token_s = time.monotonic() - self.started
                    if self.reasoning:
                        self.reasoning_s = round(self.first_token_s, 1)
                self.content += content
            self.cond.notify_all()

    def _save(self, final: bool) -> None:
        def apply(conv: dict[str, Any]) -> None:
            msg = _find(conv, self.msg_id)
            if msg is None:
                return
            msg["content"] = self.content
            if self.reasoning:
                msg["reasoning"] = self.reasoning
                msg["reasoning_s"] = self.reasoning_s
            msg["served_model"] = self.served_model
            msg["status"] = self.status
            if self.error:
                msg["error"] = self.error
            if final:
                msg["finished_at"] = _now()
                conv["updated_at"] = _now()

        _mutate(self.conv_id, apply)

    def _run(self) -> None:
        args = [_hermes(), "-p", _agent_profile(), "chat", "--query-file", "-", "--format", "stream-json"]
        if self.model and self.model not in ("auto", "agent"):
            args += ["-m", self.model]
        if self.resume:
            args += ["--resume", self.resume]
        self.served_model = "Hermes agent" + (f" · {self.model}" if self.model not in ("auto", "agent") else "")
        last_save = time.monotonic()
        result: dict[str, Any] = {}
        with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace") as stderr:
            try:
                self.proc = subprocess.Popen(
                    args,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=stderr,
                    text=True,
                    errors="replace",
                    cwd=str(Path.home()),
                    env=_clean_env(),
                )
                assert self.proc.stdin and self.proc.stdout
                self.proc.stdin.write(self.query)
                self.proc.stdin.close()
                deadline = time.monotonic() + TURN_BUDGET_S
                for line in self.proc.stdout:
                    if self.stop_event.is_set():
                        break
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        continue
                    kind = ev.get("type")
                    if kind == "text":
                        self._append(content=ev.get("text", ""))
                    elif kind == "tool_use":
                        self._append(reasoning=f"Using {ev.get('name') or 'a tool'}…\n")
                    elif kind == "result":
                        result = ev
                    if time.monotonic() - last_save > SAVE_EVERY_S:
                        self._save(final=False)
                        last_save = time.monotonic()
                    if time.monotonic() > deadline:
                        self.proc.kill()
                        result = {"error": "The turn took longer than 30 minutes and was stopped."}
                        break
                with contextlib.suppress(subprocess.TimeoutExpired):
                    self.proc.wait(timeout=30)
                if not result and self.proc.returncode and not self.stop_event.is_set():
                    stderr.seek(0)
                    result = {"error": stderr.read()[-500:].strip() or f"hermes exited with {self.proc.returncode}"}
            except Exception as exc:  # noqa: BLE001 - every failure becomes a visible error on the message
                result = {"error": f"{type(exc).__name__}: {exc}"}
            finally:
                self.proc = None
        final = (result.get("text") or "").strip()
        with self.cond:
            if final and len(final) > len(self.content.strip()):
                self.content = final
            self.content = FOOTER_RE.sub("", self.content).rstrip()
        if result.get("session_id"):
            sid, mid = result["session_id"], self.msg_id

            def keep(conv: dict[str, Any]) -> None:
                conv["agent"] = {"session": sid, "last_msg": mid}

            _mutate(self.conv_id, keep)
        if self.stop_event.is_set():
            self._finish("stopped")
        elif result.get("error") and not self.content:
            self._finish("error", str(result["error"])[:600])
        else:
            self._finish("done")

    def _finish(self, status: Literal["done", "stopped", "error"], error: str | None = None) -> None:
        with self.cond:
            if self.done:
                return
            self.status = status
            self.error = error
            self.finished_at = time.monotonic()
            self.cond.notify_all()
        self._save(final=True)
        if self.title_after and status == "done" and self.content:
            _make_title(self.conv_id, self.messages, self.content)


def _hermes() -> str:
    for cand in (shutil.which("hermes"), str(Path.home() / ".local/bin/hermes")):
        if cand and Path(cand).exists():
            return cand
    raise RuntimeError("hermes CLI not found")


def _clean_env() -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith("HERMES_") or k == "HERMES_BIN"}
    env["PATH"] = os.pathsep.join(
        [env.get("PATH", ""), "/opt/homebrew/bin", "/usr/local/bin", str(Path.home() / ".local/bin")]
    )
    return env


def _agent_turn(conv: dict[str, Any]) -> tuple[str, str | None]:
    """The query for this turn and the agent session to resume. The session is reused only when it
    covered exactly the conversation so far; after an edit/regenerate (or for chats started before
    the agent) the earlier messages are passed in as a transcript instead."""
    msgs = [m for m in conv["messages"] if m["role"] in ("user", "assistant") and m.get("content")]
    last_user = msgs[-1]["content"] if msgs and msgs[-1]["role"] == "user" else ""
    prior = msgs[:-1]
    state = conv.get("agent") or {}
    if state.get("session") and prior and prior[-1]["id"] == state.get("last_msg"):
        return last_user, state["session"]
    if not prior:
        return last_user, None
    lines = []
    total = 0
    who = _owner_name() or "User"
    for m in reversed(prior):
        chunk = f"{who if m['role'] == 'user' else 'You'}: {m['content']}"
        total += len(chunk)
        if total > 60_000:
            break
        lines.append(chunk)
    transcript = "\n\n".join(reversed(lines))
    return (
        "Earlier in this chat (for context):\n\n" + transcript + f"\n\n---\n{who}'s new message:\n" + last_user,
        None,
    )


def _router_error(status: int, body: str) -> str:
    try:
        detail = json.loads(body).get("error", {})
        text = detail.get("message") if isinstance(detail, dict) else str(detail)
    except (json.JSONDecodeError, AttributeError):
        text = body
    text = (text or "").strip() or f"HTTP {status}"
    if status in (401, 403):
        return "The LiteLLM router rejected the key (check LITELLM_MASTER_KEY)."
    return f"Model router error ({status}): {text[:400]}"


def _reply_language_line() -> str:
    """'' for English; an instruction line when display.language is Chinese."""
    try:
        import hermes_yaml as yaml
    except ImportError:
        return ""
    home = Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
    try:
        config = yaml.safe_load((home / "config.yaml").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError, yaml.YAMLError):
        return ""
    display = config.get("display") if isinstance(config, dict) else None
    language = str(display.get("language") or "") if isinstance(display, dict) else ""
    if not language.strip().lower().startswith(("zh", "chinese")):
        return ""
    return "\n\nWrite the title in Simplified Chinese (简体中文)."


def _make_title(conv_id: str, messages: list[dict[str, str]], answer: str) -> None:
    question = next((m["content"] for m in messages if m["role"] == "user"), "")
    prompt = (
        "Write a short title (3-6 words, no quotes, no trailing period) for a chat that starts like this.\n\n"
        f"User: {question[:1500]}\n\nAssistant: {answer[:1500]}{_reply_language_line()}"
    )
    for model in TITLE_MODELS:
        try:
            resp = httpx.post(
                f"{ROUTER_URL}/chat/completions",
                headers=_headers(),
                json={"model": model, "messages": [{"role": "user", "content": prompt}], "max_tokens": 24},
                timeout=30.0,
            )
            resp.raise_for_status()
            title = (resp.json()["choices"][0]["message"]["content"] or "").strip().strip("\"'").rstrip(".")
        except Exception as exc:  # noqa: BLE001 - a title is cosmetic; fall back to the next model, then the clipped question
            log.debug("chat title via %s failed: %s", model, exc)
            continue
        if title:

            def apply(conv: dict[str, Any], title: str = title) -> None:
                if not conv.get("title_locked"):
                    conv["title"] = _clip_title(title, 80)

            _mutate(conv_id, apply)
            return


def _reap() -> None:
    cutoff = time.monotonic() - RUN_TTL_S
    with _runs_lock:
        for rid in [rid for rid, r in _runs.items() if r.done and r.finished_at < cutoff]:
            del _runs[rid]


def _history(conv: dict[str, Any]) -> list[dict[str, str]]:
    today = datetime.now().astimezone().strftime("%A, %B %-d, %Y")
    msgs = [
        {"role": m["role"], "content": m["content"]}
        for m in conv["messages"]
        if m["role"] in ("user", "assistant") and m.get("content")
    ]
    while sum(len(m["content"]) for m in msgs) > MAX_HISTORY_CHARS and len(msgs) > 1:
        msgs.pop(0)
    return [{"role": "system", "content": SYSTEM_PROMPT.format(today=today)}, *msgs]


def _start_reply(conv: dict[str, Any], model: str) -> dict[str, Any]:
    """Append an assistant placeholder, persist, and start streaming into it."""
    if _active_run(conv["id"]):
        raise HTTPException(status_code=409, detail="A reply is still streaming. Stop it first.")
    history = _history(conv)
    query, resume = _agent_turn(conv)
    assistant = {
        "id": _new_id(),
        "role": "assistant",
        "content": "",
        "model": model,
        "status": "streaming",
        "created_at": _now(),
    }
    conv["messages"].append(assistant)
    conv["model"] = model
    conv["updated_at"] = _now()
    first_exchange = sum(1 for m in conv["messages"] if m["role"] == "user") == 1
    _write(conv)
    run = Run(
        conv["id"],
        assistant["id"],
        model,
        history,
        title_after=first_exchange and not conv.get("title_locked"),
        query=query,
        resume=resume,
    )
    _reap()
    with _runs_lock:
        _runs[run.id] = run
    run.start()
    return _public(conv)


# ---------------------------------------------------------------- bodies


class SendBody(BaseModel):
    conversation_id: str | None = None
    content: str = Field(min_length=1, max_length=200_000)
    model: str = DEFAULT_MODEL


class EditBody(BaseModel):
    message_id: str
    content: str = Field(min_length=1, max_length=200_000)
    model: str = DEFAULT_MODEL


class RegenerateBody(BaseModel):
    model: str = DEFAULT_MODEL


class PatchBody(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    model: str | None = None


# ---------------------------------------------------------------- routes


@router.get("/models")
def get_models() -> dict[str, Any]:
    global _models_cache
    stamp, cached = _models_cache
    if cached and time.monotonic() - stamp < 120:
        return {"models": cached, "default": DEFAULT_MODEL, "owner_name": _owner_name()}
    try:
        resp = httpx.get(f"{ROUTER_URL}/models", headers=_headers(), timeout=10.0)
        resp.raise_for_status()
        ids = [m["id"] for m in resp.json().get("data", []) if m.get("id")]
    except HTTPException:
        raise
    except Exception as exc:
        if cached:
            return {"models": cached, "default": DEFAULT_MODEL, "stale": True, "owner_name": _owner_name()}
        raise HTTPException(status_code=502, detail=f"Could not reach the LiteLLM router: {exc}") from exc
    if DEFAULT_MODEL in ids:
        ids.remove(DEFAULT_MODEL)
    ids.insert(0, DEFAULT_MODEL)
    models = []
    for mid in ids:
        label, desc = MODEL_LABELS.get(mid, (mid, ""))
        vendor = "anthropic" if mid.startswith("claude") else "openai" if mid.startswith(("gpt", "o")) else "router"
        models.append(
            {"id": mid, "label": label, "description": desc, "vendor": "router" if mid == DEFAULT_MODEL else vendor}
        )
    _models_cache = (time.monotonic(), models)
    return {"models": models, "default": DEFAULT_MODEL, "owner_name": _owner_name()}


@router.get("/conversations")
def list_conversations(q: str = "") -> dict[str, Any]:
    needle = q.strip().lower()
    out: list[dict[str, Any]] = []
    with _files_lock:
        paths = list(CONV_DIR.glob("*.json")) if CONV_DIR.exists() else []
        for path in paths:
            try:
                conv = json.loads(path.read_text())
            except (OSError, json.JSONDecodeError):
                continue
            if needle:
                hay = [conv.get("title") or ""] + [m.get("content", "") for m in conv.get("messages", [])]
                hit = next((h for h in hay if needle in h.lower()), None)
                if hit is None:
                    continue
                item = _summary(conv)
                if hit != hay[0]:
                    i = hit.lower().index(needle)
                    item["snippet"] = _clip_title(hit[max(0, i - 40) : i + 80], 120)
                out.append(item)
            else:
                out.append(_summary(conv))
    out.sort(key=lambda c: c.get("updated_at") or "", reverse=True)
    return {"conversations": out}


@router.get("/conversations/{conv_id}")
def get_conversation(conv_id: str) -> dict[str, Any]:
    return {"conversation": _public(_read(conv_id))}


@router.patch("/conversations/{conv_id}")
def patch_conversation(conv_id: str, payload: PatchBody) -> dict[str, Any]:
    def apply(conv: dict[str, Any]) -> None:
        if payload.title is not None:
            title = _clip_title(payload.title, 120)
            if not title:
                raise HTTPException(status_code=422, detail="Title is empty.")
            conv["title"] = title
            conv["title_locked"] = True
        if payload.model:
            conv["model"] = payload.model

    conv = _mutate(conv_id, apply)
    if conv is None:
        raise HTTPException(status_code=404, detail="No such conversation.")
    return {"conversation": _summary(conv)}


@router.delete("/conversations/{conv_id}")
def delete_conversation(conv_id: str) -> dict[str, Any]:
    path = _conv_path(conv_id)
    run = _active_run(conv_id)
    if run:
        run.stop()
    with _files_lock:
        if not path.exists():
            raise HTTPException(status_code=404, detail="No such conversation.")
        path.unlink()
    return {"ok": True}


@router.post("/send")
def send(payload: SendBody) -> dict[str, Any]:
    content = payload.content.strip()
    if not content:
        raise HTTPException(status_code=422, detail="Message is empty.")
    with _files_lock:
        if payload.conversation_id:
            conv = _read(payload.conversation_id)
        else:
            conv = {
                "id": _new_id(),
                "title": _clip_title(content),
                "model": payload.model,
                "created_at": _now(),
                "updated_at": _now(),
                "messages": [],
            }
        conv["messages"].append({"id": _new_id(), "role": "user", "content": content, "created_at": _now()})
        return {"conversation": _start_reply(conv, payload.model)}


@router.post("/conversations/{conv_id}/edit")
def edit(conv_id: str, payload: EditBody) -> dict[str, Any]:
    """Replace a user message and drop everything after it, then answer again (ChatGPT's edit)."""
    content = payload.content.strip()
    with _files_lock:
        conv = _read(conv_id)
        idx = next((i for i, m in enumerate(conv["messages"]) if m["id"] == payload.message_id), None)
        if idx is None or conv["messages"][idx]["role"] != "user":
            raise HTTPException(status_code=404, detail="That message is gone.")
        if _active_run(conv_id):
            raise HTTPException(status_code=409, detail="A reply is still streaming. Stop it first.")
        msg = conv["messages"][idx]
        msg.update(content=content, edited_at=_now())
        del conv["messages"][idx + 1 :]
        return {"conversation": _start_reply(conv, payload.model)}


@router.post("/conversations/{conv_id}/regenerate")
def regenerate(conv_id: str, payload: RegenerateBody) -> dict[str, Any]:
    with _files_lock:
        conv = _read(conv_id)
        if _active_run(conv_id):
            raise HTTPException(status_code=409, detail="A reply is still streaming. Stop it first.")
        while conv["messages"] and conv["messages"][-1]["role"] == "assistant":
            conv["messages"].pop()
        if not conv["messages"]:
            raise HTTPException(status_code=409, detail="Nothing to regenerate.")
        return {"conversation": _start_reply(conv, payload.model)}


@router.get("/runs/{run_id}")
def poll_run(run_id: str, c: int = 0, r: int = 0) -> dict[str, Any]:
    with _runs_lock:
        run = _runs.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="That reply is no longer streaming.")
    with run.cond:
        run.cond.wait_for(lambda: run.done or len(run.content) > c or len(run.reasoning) > r, timeout=POLL_WAIT_S)
        return run.snapshot(c, r)


@router.post("/runs/{run_id}/stop")
def stop_run(run_id: str) -> dict[str, Any]:
    with _runs_lock:
        run = _runs.get(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="That reply is no longer streaming.")
    run.stop()
    with run.cond:
        return run.snapshot(len(run.content), len(run.reasoning))
