"""Command line entry point: `python -m wifisense` or `wifisense`."""

from __future__ import annotations

import argparse
import asyncio
import logging
import socket
import sys
from pathlib import Path

from aiohttp import web

from . import __version__
from .app import Hub
from .config import ConfigError, load_config
from .sources import Recorder, ReplaySource, SerialSource, list_serial_ports
from .simulator import Simulator

log = logging.getLogger("wifisense")
EXAMPLE_CONFIG = Path(__file__).resolve().parent.parent / "config.example.yaml"


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="wifisense", description="WiFi Sense hub: ESP32 CSI occupancy detection")
    p.add_argument("-c", "--config", help="config file (default: ./config.yaml)")
    src = p.add_mutually_exclusive_group()
    src.add_argument("--simulate", action="store_true", help="run a simulated house instead of real nodes")
    src.add_argument("--replay", metavar="FILE", help="replay a file made with --record")
    p.add_argument("--port", help="gateway serial port (overrides config), e.g. /dev/ttyUSB0 or COM3")
    p.add_argument("--baud", type=int, help="serial baud rate (default 921600)")
    p.add_argument("--record", metavar="FILE", help="also save every line from the gateway to FILE")
    p.add_argument("--people", type=int, help="simulated people (with --simulate)")
    p.add_argument("--speed", type=float, help="simulation or replay speed-up factor")
    p.add_argument("--host", help="address to serve the dashboard on (default 0.0.0.0)")
    p.add_argument("--http-port", type=int, help="dashboard port (default 8080)")
    p.add_argument("--list-ports", action="store_true", help="list serial ports and exit")
    p.add_argument("-v", "--verbose", action="store_true")
    p.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        datefmt="%H:%M:%S",
    )

    if args.list_ports:
        ports = list_serial_ports()
        if not ports:
            print("No serial ports found.")
        for port in ports:
            chip = f"  <- {port['chip']}" if port["chip"] else ""
            print(f"{port['device']:24s} {port['description']}{chip}")
        return 0

    demo = False
    config_path = args.config
    if config_path is None:
        if Path("config.yaml").exists():
            config_path = "config.yaml"
        elif args.simulate and EXAMPLE_CONFIG.exists():
            config_path, demo = str(EXAMPLE_CONFIG), True
        else:
            print(
                "No config.yaml here. Copy config.example.yaml to config.yaml and edit it,\n"
                "or try the demo first: wifisense --simulate",
                file=sys.stderr,
            )
            return 2
    try:
        cfg = load_config(config_path)
    except ConfigError as exc:
        print(f"Config error: {exc}", file=sys.stderr)
        return 2

    if args.host:
        cfg.server.host = args.host
    if args.http_port:
        cfg.server.port = args.http_port
    if args.people is not None:
        cfg.simulation.people = args.people
    if args.speed:
        cfg.simulation.speed = args.speed

    simulator = None
    source = None
    if args.simulate:
        # Keep simulated calibration and events apart from the real house's.
        cfg.data_dir = cfg.data_dir / "simulation"
        if demo:
            cfg.path = None  # don't let dashboard edits overwrite the shipped example
        try:
            simulator = Simulator(cfg)
        except ValueError as exc:
            print(f"Cannot simulate this config: {exc}", file=sys.stderr)
            return 2
        log.info(
            "simulating %d people in '%s' (%d nodes)", cfg.simulation.people, cfg.house_name, len(simulator.node_ids)
        )
    elif args.replay:
        source = ReplaySource(Path(args.replay), speed=args.speed or 1.0)
        cfg.data_dir = cfg.data_dir / "replay"
    else:
        recorder = Recorder(Path(args.record)) if args.record else None
        source = SerialSource(args.port or cfg.serial.port, args.baud or cfg.serial.baud, recorder)

    hub = Hub(cfg, source=source, simulator=simulator)
    try:
        asyncio.run(_serve(hub))
    except KeyboardInterrupt:
        pass
    return 0


async def _serve(hub: Hub) -> None:
    from .server import make_app

    app = make_app(hub)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    host, port = hub.cfg.server.host, hub.cfg.server.port
    site = web.TCPSite(runner, host, port)
    try:
        await site.start()
    except OSError as exc:
        log.error("cannot listen on %s:%d: %s (is another hub running? try --http-port)", host, port, exc)
        return
    shown = "localhost" if host in ("0.0.0.0", "::", "") else host
    log.info("dashboard: http://%s:%d/", shown, port)
    if host in ("0.0.0.0", "::"):
        try:
            lan = socket.gethostbyname(socket.gethostname())
            if not lan.startswith("127."):
                log.info("from your phone: http://%s:%d/", lan, port)
        except OSError:
            pass
    try:
        await hub.run()
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    sys.exit(main())
