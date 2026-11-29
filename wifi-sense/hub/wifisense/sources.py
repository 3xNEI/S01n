"""Where report lines come from: the gateway's serial port, or a recording."""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

log = logging.getLogger(__name__)

# USB-serial chips found on ESP32 boards, plus Espressif's built-in USB.
KNOWN_USB_VIDS = {
    0x10C4: "Silicon Labs CP210x",
    0x1A86: "WCH CH34x/CH9102",
    0x0403: "FTDI",
    0x303A: "Espressif USB",
}

LineCallback = Callable[[str, float], None]


def list_serial_ports() -> list[dict[str, Any]]:
    try:
        from serial.tools import list_ports
    except ImportError:
        return []
    ports = []
    for p in list_ports.comports():
        ports.append(
            {
                "device": p.device,
                "description": p.description,
                "chip": KNOWN_USB_VIDS.get(p.vid) if p.vid is not None else None,
            }
        )
    return ports


def guess_port() -> str | None:
    ports = list_serial_ports()
    likely = [p for p in ports if p["chip"]]
    if likely:
        return likely[0]["device"]
    usb = [p for p in ports if "USB" in p["device"].upper() or "ACM" in p["device"].upper()]
    return usb[0]["device"] if usb else None


class Recorder:
    """Appends every received line, with its timestamp, to a file for later replay."""

    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self._fh = open(path, "a", encoding="utf-8", buffering=1)
        self._lock = threading.Lock()

    def write(self, line: str, t: float) -> None:
        with self._lock:
            self._fh.write(f"{t:.3f} {line}\n")

    def close(self) -> None:
        self._fh.close()


class SerialSource:
    """Reads lines from the gateway node in a background thread, reconnecting as needed."""

    kind = "serial"

    def __init__(self, port: str, baud: int, recorder: Recorder | None = None):
        self.port_setting = port
        self.baud = baud
        self.recorder = recorder
        self.port: str | None = None
        self.connected = False
        self.error: str | None = None
        self.lines = 0
        self._stop = threading.Event()

    def status(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "port": self.port or self.port_setting,
            "connected": self.connected,
            "error": self.error,
            "lines": self.lines,
        }

    async def run(self, on_line: LineCallback) -> None:
        loop = asyncio.get_running_loop()

        def deliver(line: str, t: float) -> None:
            loop.call_soon_threadsafe(on_line, line, t)

        thread = threading.Thread(target=self._thread, args=(deliver,), name="serial-reader", daemon=True)
        thread.start()
        try:
            while thread.is_alive():
                await asyncio.sleep(1.0)
        finally:
            self._stop.set()

    def _thread(self, deliver: LineCallback) -> None:
        try:
            import serial
        except ImportError:
            self.error = "pyserial is not installed (pip install pyserial)"
            log.error(self.error)
            return
        while not self._stop.is_set():
            port = self.port_setting if self.port_setting != "auto" else guess_port()
            if port is None:
                self.error = "no ESP32 found on any serial port; is the gateway plugged in?"
                self._stop.wait(3.0)
                continue
            self.port = port
            ser = serial.Serial()
            ser.port = port
            ser.baudrate = self.baud
            ser.timeout = 1.0
            # Opening a port normally asserts DTR/RTS, which resets ESP32 dev boards
            # (or holds them in the bootloader). Keep both released.
            ser.dtr = False
            ser.rts = False
            try:
                ser.open()
            except (serial.SerialException, OSError) as exc:
                self.error = f"cannot open {port}: {exc}"
                log.warning(self.error)
                self._stop.wait(3.0)
                continue
            log.info("reading gateway on %s at %d baud", port, self.baud)
            self.connected, self.error = True, None
            buf = b""
            try:
                while not self._stop.is_set():
                    chunk = ser.read(ser.in_waiting or 1)
                    if not chunk:
                        continue
                    buf += chunk
                    *lines, buf = buf.split(b"\n")
                    if len(buf) > 4096:
                        buf = b""
                    now = time.time()
                    for raw in lines:
                        line = raw.decode("ascii", errors="replace").strip()
                        if not line:
                            continue
                        self.lines += 1
                        if self.recorder:
                            self.recorder.write(line, now)
                        deliver(line, now)
            except (serial.SerialException, OSError) as exc:
                self.error = f"lost {port}: {exc}"
                log.warning(self.error)
            finally:
                self.connected = False
                try:
                    ser.close()
                except Exception:  # noqa: BLE001 - best effort
                    pass
            self._stop.wait(2.0)


class ReplaySource:
    """Plays back a file written by Recorder (`<unix time> <line>` per line)."""

    kind = "replay"

    def __init__(self, path: Path, speed: float = 1.0, loop: bool = False):
        self.path = path
        self.speed = max(0.05, speed)
        self.loop = loop
        self.lines = 0
        self.done = False

    def status(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "port": str(self.path),
            "connected": not self.done,
            "error": None,
            "lines": self.lines,
        }

    async def run(self, on_line: LineCallback) -> None:
        while True:
            first_rec: float | None = None
            start = time.time()
            with open(self.path, encoding="utf-8", errors="replace") as fh:
                for raw in fh:
                    stamp, _, line = raw.rstrip("\n").partition(" ")
                    try:
                        t_rec = float(stamp)
                    except ValueError:
                        continue
                    if first_rec is None:
                        first_rec = t_rec
                    due = start + (t_rec - first_rec) / self.speed
                    delay = due - time.time()
                    if delay > 0:
                        await asyncio.sleep(delay)
                    self.lines += 1
                    on_line(line, time.time())
            if not self.loop:
                self.done = True
                return
