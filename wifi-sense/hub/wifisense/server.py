"""Web dashboard and JSON/WebSocket API (aiohttp)."""

from __future__ import annotations

import asyncio
import base64
import hmac
import json
import logging
from pathlib import Path

from aiohttp import WSMsgType, web

from .app import Hub
from .config import ConfigError

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"


def _json(data, status: int = 200) -> web.Response:
    return web.json_response(data, status=status, dumps=lambda d: json.dumps(d, allow_nan=False))


def make_app(hub: Hub) -> web.Application:
    password = hub.cfg.server.password
    middlewares = []

    if password:

        @web.middleware
        async def basic_auth(request: web.Request, handler):
            header = request.headers.get("Authorization", "")
            ok = False
            if header.startswith("Basic "):
                try:
                    _, _, given = base64.b64decode(header[6:]).decode("utf-8").partition(":")
                    ok = hmac.compare_digest(given.encode(), password.encode())
                except (ValueError, UnicodeDecodeError):
                    ok = False
            if not ok:
                return web.Response(
                    status=401, text="Password required", headers={"WWW-Authenticate": 'Basic realm="WiFi Sense"'}
                )
            return await handler(request)

        middlewares.append(basic_auth)

    @web.middleware
    async def no_cache(request: web.Request, handler):
        response = await handler(request)
        if request.path.startswith("/api/") or request.path == "/":
            response.headers["Cache-Control"] = "no-store"
        return response

    middlewares.append(no_cache)
    app = web.Application(middlewares=middlewares)

    async def index(request: web.Request) -> web.FileResponse:
        return web.FileResponse(STATIC / "index.html")

    async def state(request: web.Request) -> web.Response:
        return _json(hub.snapshot)

    async def history(request: web.Request) -> web.Response:
        return _json(hub.engine.history())

    async def layout(request: web.Request) -> web.Response:
        return _json({**hub.cfg.layout_dict(), "savable": hub.cfg.path is not None})

    async def put_layout(request: web.Request) -> web.Response:
        try:
            data = await request.json()
            hub.cfg.apply_layout(data)
            hub.cfg.save_layout()
        except (ValueError, ConfigError) as exc:
            return _json({"error": str(exc)}, status=400)
        except OSError as exc:
            return _json({"error": f"could not save config: {exc}"}, status=500)
        hub.layout_changed()
        return _json({"ok": True, "saved": hub.cfg.path is not None})

    async def body(request: web.Request) -> dict:
        try:
            data = await request.json()
            return data if isinstance(data, dict) else {}
        except ValueError:
            return {}

    async def calibrate(request: web.Request) -> web.Response:
        data = await body(request)
        try:
            delay = float(data.get("delay_s", 60))
            duration = float(data.get("duration_s", 120))
        except (TypeError, ValueError):
            return _json({"error": "delay_s and duration_s must be numbers"}, status=400)
        hub.engine.start_calibration(hub.now(), delay, duration)
        return _json({"ok": True})

    async def calibrate_cancel(request: web.Request) -> web.Response:
        hub.engine.cancel_calibration(hub.now())
        return _json({"ok": True})

    async def training_start(request: web.Request) -> web.Response:
        data = await body(request)
        try:
            count = int(data["count"])
            duration = float(data.get("duration_s", 120))
        except (KeyError, TypeError, ValueError):
            return _json({"error": "count (number of people) is required"}, status=400)
        if not 0 <= count <= 20:
            return _json({"error": "count must be between 0 and 20"}, status=400)
        hub.engine.start_training(hub.now(), count, duration)
        return _json({"ok": True})

    async def training_stop(request: web.Request) -> web.Response:
        hub.engine.stop_training(hub.now())
        return _json({"ok": True})

    async def training_clear(request: web.Request) -> web.Response:
        hub.engine.clear_training(hub.now())
        return _json({"ok": True})

    async def websocket(request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(heartbeat=20)
        await ws.prepare(request)
        queue: asyncio.Queue = asyncio.Queue()
        hub.listeners.add(queue)
        try:
            await ws.send_json(
                {
                    "type": "hello",
                    "layout": {**hub.cfg.layout_dict(), "savable": hub.cfg.path is not None},
                    "history": hub.engine.history(),
                    "snapshot": hub.snapshot,
                }
            )
            sender = asyncio.create_task(_pump(queue, ws))
            async for msg in ws:
                if msg.type in (WSMsgType.ERROR, WSMsgType.CLOSE):
                    break
            sender.cancel()
        except (ConnectionResetError, asyncio.CancelledError):
            pass
        finally:
            hub.listeners.discard(queue)
        return ws

    app.router.add_get("/", index)
    app.router.add_get("/api/state", state)
    app.router.add_get("/api/history", history)
    app.router.add_get("/api/layout", layout)
    app.router.add_put("/api/layout", put_layout)
    app.router.add_post("/api/calibrate", calibrate)
    app.router.add_post("/api/calibrate/cancel", calibrate_cancel)
    app.router.add_post("/api/training/start", training_start)
    app.router.add_post("/api/training/stop", training_stop)
    app.router.add_post("/api/training/clear", training_clear)
    app.router.add_get("/ws", websocket)
    app.router.add_static("/static/", STATIC)
    return app


async def _pump(queue: asyncio.Queue, ws: web.WebSocketResponse) -> None:
    while not ws.closed:
        message = await queue.get()
        try:
            await ws.send_str(json.dumps(message, allow_nan=False))
        except (ConnectionResetError, RuntimeError):
            return
