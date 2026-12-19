"""LiteLLM calls for the memory store: segment/episode summaries and embeddings.

Goes through the local LiteLLM proxy (the established router; provider keys stay there). The proxy
key is read from the environment or LiteLLM's own .env and is never logged. Every call returns
token counts and LiteLLM's ``x-litellm-response-cost`` so spend is recorded per call.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

BASE = os.environ.get("HUB_LITELLM_URL", "http://127.0.0.1:4820")
EMBED_MODEL = "text-embedding-3-small"
EMBED_DIMS = 512
_KEY: str | None = None


def _key() -> str:
    global _KEY
    if _KEY:
        return _KEY
    k = os.environ.get("LITELLM_MASTER_KEY", "")
    if not k:
        env = Path(__file__).resolve().parents[2] / "litellm" / ".env"  # this repo, through the plugin link
        if not env.exists():
            env = Path.home() / "hermes-portal" / "litellm" / ".env"
        try:
            for line in env.read_text().splitlines():
                if line.startswith("LITELLM_MASTER_KEY="):
                    k = line.split("=", 1)[1].strip().strip("'\"")
        except OSError:
            pass
    _KEY = k
    return k


def _post(path: str, body: dict[str, Any], timeout: float = 120) -> tuple[dict[str, Any], float]:
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {_key()}", "Content-Type": "application/json"},
    )
    last: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                cost = float(resp.headers.get("x-litellm-response-cost") or 0)
                return json.loads(resp.read()), cost
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code < 500 and exc.code != 429:
                break
        except (urllib.error.URLError, TimeoutError, ValueError) as exc:
            last = exc
        time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"LiteLLM {path} failed: {type(last).__name__}: {getattr(last, 'code', '') or last}")


def embed(texts: list[str]) -> dict[str, Any]:
    try:
        data, cost = _post("/v1/embeddings", {"model": EMBED_MODEL, "input": [t[:8000] or " " for t in texts], "dimensions": EMBED_DIMS}, timeout=60)
    except RuntimeError as exc:
        return {"error": str(exc)}
    vecs = [d["embedding"] for d in sorted(data["data"], key=lambda d: d["index"])]
    u = data.get("usage") or {}
    return {"vectors": vecs, "model": EMBED_MODEL, "in_tok": u.get("prompt_tokens", 0), "out_tok": 0, "cost": cost}


SEGMENT_PROMPT = """You index an AI assistant's past conversation for later recall by other agents.
Write JSON only:
{"title": "<=10 words naming the specific topic",
 "summary": "3-6 dense sentences: what the user wanted, what was done/decided/found, outcomes, and anything left open. Keep concrete names, courses, people, dates, numbers, file paths, URLs, ids.",
 "facts": ["up to 8 atomic, self-contained facts worth remembering later, each with its date if known (e.g. '2026-11-03: CS 161 midterm moved to Nov 20')"],
 "keywords": ["5-12 search terms incl. synonyms/abbreviations a person might use to look this up"]}
Do not invent anything not in the transcript. Never copy secrets, passwords or API keys."""

EPISODE_PROMPT = """These are summaries of consecutive parts of one long AI-assistant conversation.
Write JSON only: {"summary": "4-8 sentences covering the whole conversation: its purpose, the main threads and their outcomes, with dates", "keywords": ["5-12 search terms"]}"""


def _chat(system: str, user: str, model: str, max_tokens: int) -> dict[str, Any]:
    body = {
        "model": model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "reasoning_effort": "low",
    }
    try:
        data, cost = _post("/v1/chat/completions", body)
    except RuntimeError as exc:
        return {"error": str(exc)}
    text = (data.get("choices") or [{}])[0].get("message", {}).get("content") or ""
    u = data.get("usage") or {}
    try:
        out = json.loads(text)
    except ValueError:
        m = re.search(r"\{.*\}", text, re.DOTALL)
        try:
            out = json.loads(m.group(0)) if m else {}
        except ValueError:
            out = {}
    if not isinstance(out, dict) or not out.get("summary"):
        return {"error": "unparseable summary", "model": data.get("model") or model, "in_tok": u.get("prompt_tokens", 0), "out_tok": u.get("completion_tokens", 0), "cost": cost}
    out.update(model=data.get("model") or model, in_tok=u.get("prompt_tokens", 0), out_tok=u.get("completion_tokens", 0), cost=cost)
    return out


def summarize_segment(text: str, *, title: str, meta: str, when: str, model: str) -> dict[str, Any]:
    if len(text) > 40_000:  # keep head and tail; middle is usually tool noise
        text = text[:28_000] + "\n[… middle omitted …]\n" + text[-12_000:]
    user = f"Conversation: {title}\nWhere: {meta}\nWhen: {when}\n\nTranscript:\n{text}"
    return _chat(SEGMENT_PROMPT, user, model, 1600)


def summarize_episode(parts: str, *, title: str, model: str) -> dict[str, Any]:
    return _chat(EPISODE_PROMPT, f"Conversation: {title}\n\n{parts[:30_000]}", model, 1200)
