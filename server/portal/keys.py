import aiohttp
from aiohttp import web

from .auth import LoginLimiter, TokenSigner
from .config import Settings
from .hermes import HermesClient

SETTINGS = web.AppKey("settings", Settings)
HERMES = web.AppKey("hermes", HermesClient)
HTTP = web.AppKey("http", aiohttp.ClientSession)
SIGNER = web.AppKey("signer", TokenSigner)
LIMITER = web.AppKey("limiter", LoginLimiter)
