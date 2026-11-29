"""Wire protocol between the ESP32 nodes and the hub.

Mirrors firmware/main/ws_proto.h; keep the two in sync and bump PROTO_VER on
any change.  The gateway node prints one line per report packet:

    WS1 <hex(packet)><hex(crc16(packet)), big endian>

plus an occasional boot/status line:

    WSB id=a4f2 fw=1.0 proto=1 ch=6 ping_hz=50 report_ms=500 hops=1 target=esp32

Anything else on the serial port (ESP-IDF log output, boot ROM noise) is ignored.
"""

from __future__ import annotations

import math
import struct
from dataclasses import dataclass, field

import numpy as np

MAGIC = 0x57
PROTO_VER = 1
PKT_PING = 1
PKT_REPORT = 2

PROFILE_BINS = 26
ESPNOW_MAX = 250

LINK_MOTION_OK = 0x01
LINK_CV_OK = 0x02

MOTION_SCALE = 100000.0
CV_SCALE = 10000.0
PROFILE_UNIT = 64.0

_HDR = struct.Struct("<BBBBHH")
_REPORT_HDR = struct.Struct("<BBBBHHBBHIBB")
_LINK = struct.Struct(f"<HBbBBHH{PROFILE_BINS}B")

REPORT_HDR_LEN = _REPORT_HDR.size
LINK_LEN = _LINK.size
LINKS_PER_PKT = (ESPNOW_MAX - REPORT_HDR_LEN) // LINK_LEN

assert _HDR.size == 8
assert REPORT_HDR_LEN == 18
assert LINK_LEN == 36
assert LINKS_PER_PKT == 6


class ProtocolError(ValueError):
    """A line looked like ours but failed to decode."""


def node_name(node_id: int) -> str:
    """Canonical text form of a node id, as shown in the dashboard and config."""
    return f"{node_id:04x}"


def parse_node_id(text: str | int) -> int:
    if isinstance(text, int):
        return text
    value = int(str(text).strip().lower().removeprefix("0x"), 16)
    if not 0 <= value <= 0xFFFF:
        raise ValueError(f"node id out of range: {text!r}")
    return value


def c_round(value: float) -> int:
    """Round half away from zero, like C's lroundf() in the firmware."""
    return int(math.copysign(math.floor(abs(value) + 0.5), value))


def crc16(data: bytes) -> int:
    """CRC-16/CCITT-FALSE, identical to ws_crc16() in the firmware."""
    crc = 0xFFFF
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) if crc & 0x8000 else (crc << 1)
            crc &= 0xFFFF
    return crc


@dataclass
class LinkReport:
    """One window of measurements of pings from `tx`, made by the report's src."""

    tx: int
    n_frames: int
    rssi: int
    rssi_sd: float
    motion: float | None  # mean(1 - corr) between consecutive frames
    cv: float | None  # mean temporal coefficient of variation per subcarrier
    profile: np.ndarray  # PROFILE_BINS normalised amplitudes, mean ~= 1.0

    def to_bytes(self) -> bytes:
        flags = 0
        motion = 0
        cv = 0
        if self.motion is not None:
            flags |= LINK_MOTION_OK
            motion = _clamp(c_round(self.motion * MOTION_SCALE), 0, 0xFFFF)
        if self.cv is not None:
            flags |= LINK_CV_OK
            cv = _clamp(c_round(self.cv * CV_SCALE), 0, 0xFFFF)
        prof = [_clamp(c_round(v * PROFILE_UNIT), 0, 255) for v in self.profile]
        return _LINK.pack(
            self.tx,
            _clamp(self.n_frames, 0, 255),
            _clamp(c_round(self.rssi), -128, 127),
            _clamp(c_round(self.rssi_sd * 10), 0, 255),
            flags,
            motion,
            cv,
            *prof,
        )

    @classmethod
    def from_bytes(cls, data: bytes) -> LinkReport:
        tx, n_frames, rssi, rssi_sd, flags, motion, cv, *prof = _LINK.unpack(data)
        return cls(
            tx=tx,
            n_frames=n_frames,
            rssi=rssi,
            rssi_sd=rssi_sd / 10.0,
            motion=motion / MOTION_SCALE if flags & LINK_MOTION_OK else None,
            cv=cv / CV_SCALE if flags & LINK_CV_OK else None,
            profile=np.asarray(prof, dtype=np.float64) / PROFILE_UNIT,
        )


@dataclass
class Report:
    src: int
    seq: int
    boot: int
    window_ms: int
    uptime_ms: int
    n_peers: int
    links: list[LinkReport] = field(default_factory=list)
    ttl: int = 0

    def to_bytes(self) -> bytes:
        if len(self.links) > LINKS_PER_PKT:
            raise ValueError("too many links for one packet; use split_report()")
        head = _REPORT_HDR.pack(
            MAGIC,
            PROTO_VER,
            PKT_REPORT,
            0,
            self.src,
            self.seq & 0xFFFF,
            self.ttl,
            self.boot & 0xFF,
            _clamp(self.window_ms, 0, 0xFFFF),
            self.uptime_ms & 0xFFFFFFFF,
            len(self.links),
            _clamp(self.n_peers, 0, 255),
        )
        return head + b"".join(link.to_bytes() for link in self.links)

    @classmethod
    def from_bytes(cls, data: bytes) -> Report:
        if len(data) < REPORT_HDR_LEN:
            raise ProtocolError("report too short")
        (magic, ver, ptype, _flags, src, seq, ttl, boot, window_ms, uptime_ms, n_links, n_peers) = (
            _REPORT_HDR.unpack_from(data)
        )
        if magic != MAGIC:
            raise ProtocolError("bad magic")
        if ver != PROTO_VER:
            raise ProtocolError(f"protocol version {ver}, hub expects {PROTO_VER}; reflash the nodes")
        if ptype != PKT_REPORT:
            raise ProtocolError(f"unexpected packet type {ptype}")
        if len(data) != REPORT_HDR_LEN + n_links * LINK_LEN:
            raise ProtocolError("report length does not match link count")
        links = [
            LinkReport.from_bytes(data[REPORT_HDR_LEN + i * LINK_LEN : REPORT_HDR_LEN + (i + 1) * LINK_LEN])
            for i in range(n_links)
        ]
        return cls(
            src=src,
            seq=seq,
            boot=boot,
            window_ms=window_ms,
            uptime_ms=uptime_ms,
            n_peers=n_peers,
            links=links,
            ttl=ttl,
        )


@dataclass
class BootInfo:
    node_id: int
    fields: dict[str, str]

    @property
    def proto(self) -> int | None:
        try:
            return int(self.fields.get("proto", ""))
        except ValueError:
            return None


def split_report(report: Report) -> list[Report]:
    """Split a report with many links into packets, as the firmware does."""
    chunks = [report.links[i : i + LINKS_PER_PKT] for i in range(0, len(report.links), LINKS_PER_PKT)]
    if not chunks:
        chunks = [[]]
    out = []
    for i, chunk in enumerate(chunks):
        out.append(
            Report(
                src=report.src,
                seq=(report.seq + i) & 0xFFFF,
                boot=report.boot,
                window_ms=report.window_ms,
                uptime_ms=report.uptime_ms,
                n_peers=report.n_peers,
                links=chunk,
                ttl=report.ttl,
            )
        )
    return out


def format_line(packet: bytes) -> str:
    crc = crc16(packet)
    return "WS1 " + packet.hex() + f"{crc:04x}"


def parse_line(line: str) -> Report | BootInfo | None:
    """Parse one console line. Returns None for lines that aren't ours.

    Raises ProtocolError for lines that are ours but corrupt.
    """
    line = line.strip()
    if line.startswith("WS1 "):
        payload = line[4:].strip()
        try:
            raw = bytes.fromhex(payload)
        except ValueError as exc:
            raise ProtocolError("bad hex") from exc
        if len(raw) < REPORT_HDR_LEN + 2:
            raise ProtocolError("line too short")
        packet, crc = raw[:-2], int.from_bytes(raw[-2:], "big")
        if crc16(packet) != crc:
            raise ProtocolError("CRC mismatch")
        return Report.from_bytes(packet)
    if line.startswith("WSB "):
        fields = {}
        for token in line[4:].split():
            key, _, value = token.partition("=")
            fields[key] = value
        try:
            node_id = parse_node_id(fields.get("id", ""))
        except ValueError as exc:
            raise ProtocolError("bad boot line") from exc
        return BootInfo(node_id=node_id, fields=fields)
    return None


def _clamp(value: int, lo: int, hi: int) -> int:
    return max(lo, min(hi, int(value)))
