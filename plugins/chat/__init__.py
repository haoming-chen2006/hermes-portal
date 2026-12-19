"""Chat plugin: dashboard backend (dashboard/plugin_api.py) + Webapp page (webapp/plugin.js).

The agent half registers nothing; chats go straight to the LiteLLM router, no tools.
"""


def register(ctx: object) -> None:
    return None
