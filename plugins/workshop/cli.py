"""workshop — build, check and publish agent-made Hermes Webapp features.

  workshop list                                  features, on/off, versions, author
  workshop new SLUG --title T --where W [--backend] [--description D] [--request R]
  workshop check SLUG                            static checks + headless smoke render (real backend)
  workshop enable SLUG [-m MSG]                  check -> commit -> publish live (refuses on failure)
  workshop call SLUG ACTION [JSON]               run a backend action from the source tree
  workshop disable SLUG | reenable SLUG
  workshop revert SLUG [--to SHA]                roll back to the previous version
  workshop history SLUG
  workshop delete SLUG --yes                     off + removed (git history keeps it)
  workshop path                                  where things live

Everything prints JSON. Features live in ~/.hermes/workshop/features/<slug>/ (git repo).
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import workshop_core as core


def emit(obj: object, code: int = 0) -> int:
    print(json.dumps(obj, indent=2, ensure_ascii=False, default=str))
    return code


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        prog="workshop",
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    sub.add_parser("path")
    n = sub.add_parser("new")
    n.add_argument("slug")
    n.add_argument("--title", required=True)
    n.add_argument(
        "--where",
        required=True,
        help=f"where {core.OWNER} finds it, e.g. 'Sidebar → Next jobs'",
    )
    n.add_argument("--description", default="")
    n.add_argument("--request", default="", help=f"{core.OWNER}'s request, verbatim")
    n.add_argument("--backend", action="store_true", help="also scaffold backend.py")
    n.add_argument("--author", default=None)
    n.add_argument("--job", default=None)
    for name in ("check", "disable", "reenable", "history"):
        sub.add_parser(name).add_argument("slug")
    e = sub.add_parser("enable")
    e.add_argument("slug")
    e.add_argument("-m", "--message", default="")
    c = sub.add_parser("call")
    c.add_argument("slug")
    c.add_argument("action")
    c.add_argument("args", nargs="?", default="{}")
    c.add_argument(
        "--live",
        action="store_true",
        help="run the published copy instead of the source",
    )
    r = sub.add_parser("revert")
    r.add_argument("slug")
    r.add_argument("--to", default=None)
    d = sub.add_parser("delete")
    d.add_argument("slug")
    d.add_argument("--yes", action="store_true")
    a = p.parse_args(argv)

    try:
        if a.cmd == "list":
            return emit({"features": core.list_features()})
        if a.cmd == "path":
            return emit(
                {
                    "root": str(core.ROOT),
                    "features": str(core.FEATURES),
                    "live": str(core.LIVE),
                    "desktop_plugins": str(core.DESKTOP_PLUGINS),
                    "template": str(core.TEMPLATE),
                }
            )
        if a.cmd == "new":
            return emit(
                core.scaffold(
                    a.slug,
                    a.title,
                    a.where,
                    a.description,
                    a.request,
                    a.backend,
                    a.author,
                    a.job,
                )
            )
        if a.cmd == "check":
            rep = core.validate(a.slug)
            return emit(rep, 0 if rep["ok"] else 1)
        if a.cmd == "enable":
            res = core.enable(a.slug, message=a.message)
            return emit(res, 0 if res["ok"] else 1)
        if a.cmd == "disable":
            return emit(core.disable(a.slug))
        if a.cmd == "reenable":
            return emit(core.reenable(a.slug))
        if a.cmd == "history":
            return emit(
                {"slug": a.slug, "versions": core.versions(core.check_slug(a.slug))}
            )
        if a.cmd == "call":
            return emit(
                {
                    "ok": True,
                    "result": core.call_action(
                        a.slug, a.action, json.loads(a.args), live=a.live
                    ),
                }
            )
        if a.cmd == "revert":
            return emit(core.revert(a.slug, a.to))
        if a.cmd == "delete":
            if not a.yes:
                return emit(
                    {
                        "ok": False,
                        "error": f"Deleting needs --yes (and {core.OWNER}'s OK).",
                    },
                    1,
                )
            return emit(core.delete(a.slug))
    except core.WorkshopError as exc:
        return emit({"ok": False, "error": str(exc)}, 1)
    except json.JSONDecodeError as exc:
        return emit({"ok": False, "error": f"bad JSON args: {exc}"}, 1)
    return 1


if __name__ == "__main__":
    sys.exit(main())
