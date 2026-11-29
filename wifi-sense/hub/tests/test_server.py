import base64

import pytest

from wifisense.app import Hub
from wifisense.server import make_app
from wifisense.simulator import Simulator


@pytest.fixture
def hub(cfg):
    hub = Hub(cfg, simulator=Simulator(cfg, people=1, seed=1))
    for _ in range(4):
        for line in hub.simulator.step_lines():
            hub.on_line(line, hub.now())
        hub._publish(hub.engine.tick(hub.now()))
    return hub


async def test_state_and_dashboard(aiohttp_client, hub):
    client = await aiohttp_client(make_app(hub))
    page = await client.get("/")
    assert page.status == 200
    assert "WiFi Sense" in await page.text()
    for asset in ("/static/app.js", "/static/style.css"):
        assert (await client.get(asset)).status == 200
    state = await (await client.get("/api/state")).json()
    assert state["source"]["kind"] == "simulation"
    assert {r["id"] for r in state["rooms"]} == {"living", "kitchen", "hall", "bedroom", "office"}
    assert "people" in state["sim"]
    history = await (await client.get("/api/history")).json()
    assert len(history["living"]) == 4


async def test_layout_edit(aiohttp_client, hub):
    client = await aiohttp_client(make_app(hub))
    layout = await (await client.get("/api/layout")).json()
    assert layout["savable"] is False
    layout["rooms"].append({"id": "garage", "name": "Garage", "rect": [11, 0, 3, 4], "hold_s": 60})
    resp = await client.put("/api/layout", json=layout)
    assert resp.status == 200
    assert hub.cfg.room("garage") is not None
    assert "garage" in hub.engine.room_states

    layout["nodes"].append({"id": "beef", "room": "nowhere"})
    resp = await client.put("/api/layout", json=layout)
    assert resp.status == 400
    assert "unknown room" in (await resp.json())["error"]


async def test_commands(aiohttp_client, hub):
    client = await aiohttp_client(make_app(hub))
    assert (await client.post("/api/calibrate", json={"delay_s": 30, "duration_s": 60})).status == 200
    assert hub.engine.calibration["state"] == "waiting"
    assert (await client.post("/api/calibrate/cancel")).status == 200
    assert hub.engine.calibration is None
    assert (await client.post("/api/training/start", json={"count": 2})).status == 200
    assert hub.engine.training["count"] == 2
    assert (await client.post("/api/training/start", json={})).status == 400
    assert (await client.post("/api/training/stop")).status == 200
    assert hub.engine.training is None


async def test_websocket_hello_and_updates(aiohttp_client, hub):
    client = await aiohttp_client(make_app(hub))
    ws = await client.ws_connect("/ws")
    hello = await ws.receive_json()
    assert hello["type"] == "hello"
    assert hello["layout"]["rooms"][0]["id"] == "living"
    hub._publish(hub.engine.tick(hub.now()))
    update = await ws.receive_json()
    assert update["type"] == "snapshot"
    await ws.close()


async def test_password(aiohttp_client, hub):
    hub.cfg.server.password = "s3cret"
    client = await aiohttp_client(make_app(hub))
    assert (await client.get("/api/state")).status == 401
    bad = base64.b64encode(b"me:nope").decode()
    assert (await client.get("/api/state", headers={"Authorization": f"Basic {bad}"})).status == 401
    good = base64.b64encode(b"anyone:s3cret").decode()
    assert (await client.get("/api/state", headers={"Authorization": f"Basic {good}"})).status == 200
