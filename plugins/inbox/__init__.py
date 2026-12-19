"""Inbox plugin: dashboard backend (dashboard/plugin_api.py) + Webapp page (desktop/plugin.js).

The agent half registers nothing; the daily triage runs as a Hermes cron job that calls bin/inbox_tool.py.
"""


def register(ctx: object) -> None:
    return None
