"""Reminders plugin: dashboard backend (dashboard/plugin_api.py) + Webapp page (webapp/plugin.js).

The agent half registers nothing; every reminder is a Hermes cron job (agent prompt, or a
monitor_script-gated watch), and a silent no-agent upkeep job archives their reports.
"""


def register(ctx: object) -> None:
    return None
