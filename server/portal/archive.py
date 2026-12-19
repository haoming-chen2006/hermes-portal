"""Export old Hermes sessions as JSONL and upload them to Google Drive (plain REST, stdlib HTTP)."""

import asyncio
import hashlib
import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import aiohttp

from .config import Settings
from .hermes import HermesClient

DRIVE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3"
FOLDER_MIME = "application/vnd.google-apps.folder"
UNITS = {"m": 60, "h": 3600, "d": 86400, "w": 7 * 86400}


def parse_age(text: str) -> float:
    match = re.fullmatch(r"\s*(\d+)\s*([mhdw])\s*", text)
    if not match:
        raise ValueError(f"bad age {text!r}; use e.g. 30d, 12h, 2w")
    return int(match.group(1)) * UNITS[match.group(2)]


def session_ts(session: dict[str, Any]) -> float:
    return float(session.get("last_active") or session.get("started_at") or 0)


async def collect_old_sessions(
    hermes: HermesClient, cutoff: float, *, with_messages: bool = True
) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
    old: list[dict[str, Any]] = []
    offset = 0
    while True:
        rows = await hermes.list_sessions(limit=200, offset=offset, include_children=True)
        old.extend(r for r in rows if session_ts(r) and session_ts(r) < cutoff)
        if len(rows) < 200:
            break
        offset += 200
    if not with_messages:
        return [(s, []) for s in old]
    out = []
    for session in old:
        messages: list[dict[str, Any]] = []
        moffset = 0
        while True:
            page = await hermes.messages(session["id"], limit=500, offset=moffset, order="oldest")
            messages.extend(page)
            if len(page) < 500:
                break
            moffset += 500
        out.append((session, messages))
    return out


def write_jsonl(path: Path, records: list[tuple[dict[str, Any], list[dict[str, Any]]]]) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    md5 = hashlib.md5(usedforsecurity=False)
    with path.open("wb") as fh:
        for session, messages in records:
            line = json.dumps({"session": session, "messages": messages}, ensure_ascii=False) + "\n"
            data = line.encode()
            md5.update(data)
            fh.write(data)
    path.chmod(0o600)
    return md5.hexdigest()


class DriveError(Exception):
    pass


@dataclass
class GoogleAuth:
    token_path: Path
    client_secret_path: Path
    access_token: str = ""
    expires_at: float = 0.0

    def token(self) -> str:
        if not self.access_token:
            data = json.loads(self.token_path.read_text())
            self.access_token = data.get("token") or ""
            expiry = data.get("expiry")
            if expiry:
                self.expires_at = datetime.fromisoformat(expiry.replace("Z", "+00:00")).timestamp()
        if not self.access_token or self.expires_at < time.time() + 120:
            self.refresh()
        return self.access_token

    def refresh(self) -> None:
        """Refresh in memory only: Hermes owns google_token.json, so it is never rewritten here."""
        data = json.loads(self.token_path.read_text())
        client_id, client_secret = data.get("client_id"), data.get("client_secret")
        if not (client_id and client_secret) and self.client_secret_path.exists():
            installed = json.loads(self.client_secret_path.read_text()).get("installed", {})
            client_id, client_secret = installed.get("client_id"), installed.get("client_secret")
        body = urllib.parse.urlencode(
            {
                "grant_type": "refresh_token",
                "refresh_token": data["refresh_token"],
                "client_id": client_id,
                "client_secret": client_secret,
            }
        ).encode()
        uri = data.get("token_uri") or "https://oauth2.googleapis.com/token"
        with urllib.request.urlopen(urllib.request.Request(uri, data=body), timeout=30) as resp:
            payload = json.loads(resp.read())
        self.access_token = payload["access_token"]
        self.expires_at = time.time() + int(payload.get("expires_in", 3600))


class Drive:
    def __init__(self, auth: GoogleAuth):
        self.auth = auth

    def request(
        self,
        method: str,
        url: str,
        *,
        body: bytes | None = None,
        headers: dict[str, str] | None = None,
        retry: bool = True,
    ) -> tuple[int, dict[str, str], bytes]:
        req = urllib.request.Request(url, data=body, method=method)
        req.add_header("Authorization", f"Bearer {self.auth.token()}")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=300) as resp:
                return resp.status, dict(resp.headers), resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code == 401 and retry:
                self.auth.refresh()
                return self.request(method, url, body=body, headers=headers, retry=False)
            raise DriveError(f"{method} {url} -> {exc.code}: {exc.read()[:500]!r}") from exc

    def json(self, method: str, url: str, payload: dict | None = None) -> dict[str, Any]:
        body = json.dumps(payload).encode() if payload is not None else None
        headers = {"Content-Type": "application/json; charset=UTF-8"} if body else {}
        _, _, data = self.request(method, url, body=body, headers=headers)
        return json.loads(data) if data else {}

    def folder_id(self, name: str) -> str:
        escaped = name.replace("\\", "\\\\").replace("'", "\\'")
        q = (
            f"name = '{escaped}' and mimeType = '{FOLDER_MIME}'"
            " and trashed = false and 'root' in parents"
        )
        url = f"{DRIVE}/files?" + urllib.parse.urlencode({"q": q, "fields": "files(id,name)"})
        files = self.json("GET", url).get("files") or []
        if files:
            return files[0]["id"]
        created = self.json(
            "POST", f"{DRIVE}/files?fields=id", {"name": name, "mimeType": FOLDER_MIME}
        )
        return created["id"]

    def upload(
        self, path: Path, folder_id: str, mime: str = "application/x-ndjson"
    ) -> dict[str, Any]:
        data = path.read_bytes()
        meta = json.dumps({"name": path.name, "parents": [folder_id], "mimeType": mime}).encode()
        _, headers, _ = self.request(
            "POST",
            f"{DRIVE_UPLOAD}/files?uploadType=resumable&fields=id,name,size,md5Checksum",
            body=meta,
            headers={
                "Content-Type": "application/json; charset=UTF-8",
                "X-Upload-Content-Type": mime,
                "X-Upload-Content-Length": str(len(data)),
            },
        )
        location = headers.get("Location") or headers.get("location")
        if not location:
            raise DriveError("resumable upload did not return a session URL")
        _, _, body = self.request("PUT", location, body=data, headers={"Content-Type": mime})
        return json.loads(body)

    def metadata(self, file_id: str) -> dict[str, Any]:
        return self.json("GET", f"{DRIVE}/files/{file_id}?fields=id,name,size,md5Checksum,parents")


@dataclass
class ArchiveResult:
    path: Path | None
    sessions: list[str]
    drive_file: dict[str, Any] | None
    verified: bool
    pruned: list[str]


async def run_archive(
    settings: Settings, older_than: str, *, prune: bool = False, dry_run: bool = False
) -> ArchiveResult:
    age = parse_age(older_than)
    cutoff = time.time() - age
    async with aiohttp.ClientSession() as http:
        hermes = HermesClient(settings.hermes_url, settings.hermes_key, http)
        if not await hermes.health():
            raise RuntimeError(f"Hermes API server not reachable at {settings.hermes_url}")
        records = await collect_old_sessions(hermes, cutoff, with_messages=not dry_run)
        ids = [s["id"] for s, _ in records]
        if dry_run or not records:
            return ArchiveResult(None, ids, None, False, [])
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        path = settings.archive_dir / f"hermes-sessions-{stamp}-older-than-{older_than}.jsonl"
        local_md5 = await asyncio.to_thread(write_jsonl, path, records)
        drive = Drive(GoogleAuth(settings.google_token_path, settings.google_client_secret_path))
        folder = await asyncio.to_thread(drive.folder_id, settings.archive_folder)
        uploaded = await asyncio.to_thread(drive.upload, path, folder)
        remote = await asyncio.to_thread(drive.metadata, uploaded["id"])
        verified = remote.get("md5Checksum") == local_md5 and int(remote.get("size", -1)) == (
            path.stat().st_size
        )
        manifest = settings.archive_dir / "manifest.jsonl"
        with manifest.open("a") as fh:
            fh.write(
                json.dumps(
                    {
                        "file": path.name,
                        "drive_id": uploaded["id"],
                        "folder_id": folder,
                        "md5": local_md5,
                        "verified": verified,
                        "sessions": ids,
                        "uploaded_at": stamp,
                    }
                )
                + "\n"
            )
        pruned: list[str] = []
        if prune and verified:
            for sid in ids:
                if await hermes.delete_session(sid):
                    pruned.append(sid)
        return ArchiveResult(path, ids, remote, verified, pruned)
