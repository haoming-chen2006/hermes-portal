import argparse
import asyncio
import getpass
import ipaddress
import logging
import os
import sys

from aiohttp import web
from aiohttp.abc import AbstractAccessLogger

from .auth import generate_password, generate_token_secret, hash_password
from .config import load_settings, portal_home, update_env_file


class PathOnlyAccessLogger(AbstractAccessLogger):
    """Logs path without the query string, so ``?t=`` tokens never reach the log file."""

    def log(self, request: web.BaseRequest, response: web.StreamResponse, time: float) -> None:
        self.logger.info(
            '%s "%s %s" %s %.3fs',
            request.remote,
            request.method,
            request.path,
            response.status,
            time,
        )


def _secrets_dir():
    path = portal_home() / ".secrets"
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    path.chmod(0o700)
    return path


def _store_password(password: str) -> None:
    update_env_file(
        portal_home() / ".env",
        {
            "PORTAL_PASSWORD_HASH": hash_password(password),
            "PORTAL_TOKEN_SECRET": generate_token_secret(),
        },
    )


def cmd_init(_args: argparse.Namespace) -> int:
    """Generate the initial password unless one is already configured."""
    if load_settings().password_hash:
        print("A portal password is already configured; use `portal set-password` to change it.")
        return 0
    password = generate_password()
    path = _secrets_dir() / "initial-password.txt"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(password + "\n")
    path.chmod(0o600)
    _store_password(password)
    print(f"Initial password written to {path}")
    return 0


def cmd_set_password(args: argparse.Namespace) -> int:
    if args.stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = getpass.getpass("New portal password: ")
        if password != getpass.getpass("Repeat: "):
            print("Passwords do not match.", file=sys.stderr)
            return 1
    if len(password) < 12:
        print("Use at least 12 characters.", file=sys.stderr)
        return 1
    _store_password(password)
    initial = portal_home() / ".secrets" / "initial-password.txt"
    initial.unlink(missing_ok=True)
    print("Password updated. All existing tokens are now invalid (token secret rotated).")
    print(
        "Restart the service: launchctl kickstart -k gui/$(id -u)/io.github.haoming.hermes-portal"
    )
    return 0


def cmd_serve(args: argparse.Namespace) -> int:
    from .app import create_app

    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
    )
    settings = load_settings()
    host = args.host or settings.host
    port = args.port or settings.port
    if not ipaddress.ip_address(host).is_loopback:
        print(
            f"Refusing to bind non-loopback address {host}; expose via a tunnel.", file=sys.stderr
        )
        return 2
    if not settings.token_secret or not settings.password_hash:
        print("No password configured: run `uv run portal init` first.", file=sys.stderr)
        return 2
    if not settings.hermes_key:
        print("API_SERVER_KEY missing from ~/.hermes/.env", file=sys.stderr)
        return 2
    web.run_app(create_app(settings), host=host, port=port, access_log_class=PathOnlyAccessLogger)
    return 0


def cmd_archive(args: argparse.Namespace) -> int:
    from .archive import run_archive

    settings = load_settings()
    result = asyncio.run(
        run_archive(settings, args.older_than, prune=args.prune, dry_run=args.dry_run)
    )
    print(f"sessions older than {args.older_than}: {len(result.sessions)}")
    if args.dry_run or not result.path:
        for sid in result.sessions:
            print(f"  {sid}")
        return 0
    print(f"local export: {result.path} ({result.path.stat().st_size} bytes)")
    drive = result.drive_file or {}
    print(f"drive file: {drive.get('name')} id={drive.get('id')} md5={drive.get('md5Checksum')}")
    print(f"verified (md5 + size match): {result.verified}")
    if args.prune:
        print(f"pruned locally: {len(result.pruned)}")
    return 0 if result.verified else 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="portal", description="Hermes Portal server")
    sub = parser.add_subparsers(dest="command", required=True)
    serve = sub.add_parser("serve", help="run the HTTP server (loopback only)")
    serve.add_argument("--host")
    serve.add_argument("--port", type=int)
    serve.set_defaults(func=cmd_serve)
    sub.add_parser("init", help="generate the initial password").set_defaults(func=cmd_init)
    setpw = sub.add_parser("set-password", help="set a new password (rotates all tokens)")
    setpw.add_argument("--stdin", action="store_true", help="read the password from stdin")
    setpw.set_defaults(func=cmd_set_password)
    arch = sub.add_parser("archive", help="export old Hermes sessions to Google Drive")
    arch.add_argument("--older-than", default="30d")
    arch.add_argument("--dry-run", action="store_true", help="list matching sessions only")
    arch.add_argument(
        "--prune", action="store_true", help="delete sessions from Hermes after a verified upload"
    )
    arch.set_defaults(func=cmd_archive)
    args = parser.parse_args(argv)
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
