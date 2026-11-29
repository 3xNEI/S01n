"""Wires a line source, the engine, the web dashboard and MQTT together."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from .config import Config
from .engine import Engine
from .mqtt import MqttPublisher
from .protocol import ProtocolError, parse_line
from .simulator import Simulator

log = logging.getLogger(__name__)


class Hub:
    def __init__(self, cfg: Config, source=None, simulator: Simulator | None = None, tick_s: float = 0.5):
        self.cfg = cfg
        self.source = source
        self.simulator = simulator
        self.tick_s = tick_s
        self._sim_t0 = time.time()
        self.engine = Engine(cfg, tick_s=tick_s, start_t=self.now())
        self.mqtt = MqttPublisher(cfg) if cfg.mqtt.enabled else None
        self.snapshot: dict[str, Any] = self.engine.snapshot(self.now())
        self.listeners: set[asyncio.Queue] = set()
        self._proto_warned = False

    # In simulation the clock follows simulated time, so --speed fast-forwards
    # hold timers too; otherwise it's the wall clock.
    def now(self) -> float:
        if self.simulator is not None:
            return self._sim_t0 + self.simulator.t
        return time.time()

    def on_line(self, line: str, t: float) -> None:
        try:
            item = parse_line(line)
        except ProtocolError as exc:
            self.engine.note_bad_line()
            if "protocol version" in str(exc) and not self._proto_warned:
                log.error("%s", exc)
                self._proto_warned = True
            return
        if item is not None:
            self.engine.ingest(item, t)

    def _publish(self, snap: dict[str, Any]) -> None:
        if self.source is not None:
            snap["source"] = self.source.status()
        elif self.simulator is not None:
            snap["source"] = {
                "kind": "simulation",
                "port": None,
                "connected": True,
                "error": None,
                "speed": self.cfg.simulation.speed,
            }
        if self.simulator is not None:
            snap["sim"] = self.simulator.truth()
        if self.mqtt is not None:
            snap["mqtt"] = self.mqtt.status()
            self.mqtt.publish(snap)
        self.snapshot = snap
        message = {"type": "snapshot", "snapshot": snap}
        for queue in list(self.listeners):
            if queue.qsize() < 8:  # drop updates for clients that can't keep up
                queue.put_nowait(message)

    def broadcast(self, message: dict[str, Any]) -> None:
        for queue in list(self.listeners):
            queue.put_nowait(message)

    def layout_changed(self) -> None:
        self.engine.reload_layout()
        if self.mqtt is not None:
            self.mqtt.layout_changed()
        self.broadcast({"type": "layout", "layout": self.cfg.layout_dict()})

    async def run(self) -> None:
        if self.mqtt is not None:
            self.mqtt.start()
        try:
            if self.simulator is not None:
                await self._run_simulation()
            else:
                await asyncio.gather(self.source.run(self.on_line), self._run_ticker())
        finally:
            if self.mqtt is not None:
                self.mqtt.stop()

    async def _run_ticker(self) -> None:
        next_t = time.monotonic()
        while True:
            next_t += self.tick_s
            await asyncio.sleep(max(0.0, next_t - time.monotonic()))
            try:
                self._publish(self.engine.tick(time.time()))
            except Exception:  # noqa: BLE001 - keep the hub alive, but say what broke
                log.exception("engine tick failed")

    async def _run_simulation(self) -> None:
        sim = self.simulator
        assert sim is not None
        self.on_line(sim.boot_lines()[0], self.now())
        self.engine.start_t = self.now()
        step_s = sim.report_ms / 1000.0
        next_t = time.monotonic()
        last_boot = sim.t
        while True:
            for line in sim.step_lines():
                self.on_line(line, self.now())
            if sim.t - last_boot >= 30:
                self.on_line(sim.boot_lines()[0], self.now())
                last_boot = sim.t
            try:
                self._publish(self.engine.tick(self.now()))
            except Exception:  # noqa: BLE001
                log.exception("engine tick failed")
            next_t += step_s / max(0.05, self.cfg.simulation.speed)
            await asyncio.sleep(max(0.0, next_t - time.monotonic()))
