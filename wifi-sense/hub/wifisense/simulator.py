"""House simulator: lets you try the dashboard without any ESP32s.

Simulates people walking between and around rooms, models the 2.4 GHz channel
between every pair of nodes (line of sight, wall loss, static reflections and
a scattered path off each person), quantises it to int8 CSI as the ESP32 does,
and runs the firmware's feature extraction (csi.py) to produce the same
reports real nodes would send.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

from .config import Config
from .csi import SUBCARRIERS, window_features
from .protocol import Report, format_line, split_report

C = 299_792_458.0
SC_SPACING_HZ = 312_500.0


def channel_freq_hz(channel: int) -> float:
    return 2_407e6 + 5e6 * channel


@dataclass
class Person:
    name: str
    pos: np.ndarray | None  # None while away from home
    mode: str = "stay"  # walk | stay | away
    activity: str = "calm"  # while staying: active | calm | still
    target: np.ndarray | None = None
    timer: float = 0.0
    fidget_t: float = 0.0
    fidget_vel: np.ndarray | None = None
    room: str | None = None
    phase: float = 0.0


class Simulator:
    def __init__(
        self,
        cfg: Config,
        people: int | None = None,
        seed: int | None = None,
        report_ms: int = 500,
        ping_hz: int = 50,
        channel: int = 6,
        start_t: float = 0.0,
        away_prob: float = 0.05,
    ):
        self.cfg = cfg
        self.rng = np.random.default_rng(cfg.simulation.seed if seed is None else seed)
        self.report_ms = report_ms
        self.ping_hz = ping_hz
        self.t = start_t
        self.away_prob = away_prob
        self.freqs = channel_freq_hz(channel) + SUBCARRIERS * SC_SPACING_HZ

        self.rooms = [r for r in cfg.rooms if r.rect is not None]
        if not self.rooms:
            raise ValueError("the simulator needs rooms with a 'rect' in the config")
        self.node_ids: list[int] = []
        self.node_pos: list[np.ndarray] = []
        for node in cfg.nodes:
            pos = cfg.node_pos(node.id)
            if pos is not None:
                self.node_ids.append(node.id)
                self.node_pos.append(np.asarray(pos, dtype=float))
        if len(self.node_ids) < 2:
            raise ValueError("the simulator needs at least two nodes with a position or a room")

        n = len(self.node_ids)
        self.pairs = [(i, j) for i in range(n) for j in range(i + 1, n)]
        self._static = {p: self._make_static(*p) for p in self.pairs}
        self._prev: dict[tuple[int, int], tuple[np.ndarray, int] | None] = {}
        self._seq = [0] * n
        self._boot = [int(b) for b in self.rng.integers(0, 256, n)]
        self.boot_t = start_t

        n_people = cfg.simulation.people if people is None else people
        self.people = [self._spawn(f"P{i + 1}") for i in range(n_people)]

    # ------------------------------------------------------------ geometry --

    def _walls_between(self, p: np.ndarray, q: np.ndarray) -> int:
        """Number of room-boundary crossings along the segment p->q (approximate wall count)."""
        samples = np.linspace(0, 1, 24)
        points = p[None, :] + samples[:, None] * (q - p)[None, :]
        labels = []
        for x, y in points:
            label = -1
            for idx, room in enumerate(self.rooms):
                if room.contains(x, y):
                    label = idx
                    break
            labels.append(label)
        return sum(1 for a, b in zip(labels, labels[1:], strict=False) if a != b)

    def _make_static(self, i: int, j: int) -> dict:
        pi, pj = self.node_pos[i], self.node_pos[j]
        d = max(float(np.linalg.norm(pi - pj)), 0.3)
        walls = self._walls_between(pi, pj)
        los_amp = (0.55**walls) / d
        n_ref = 8
        extra = self.rng.uniform(0.5, 12.0, n_ref)
        lengths = d + extra
        amps = self.rng.uniform(0.15, 0.7, n_ref) / lengths
        phases = self.rng.uniform(0, 2 * math.pi, n_ref)
        los = los_amp * np.exp(-2j * math.pi * self.freqs * d / C)
        rest = (
            amps[:, None] * np.exp(1j * phases[:, None] - 2j * math.pi * self.freqs[None, :] * lengths[:, None] / C)
        ).sum(axis=0)
        return {
            "d": d,
            "walls": walls,
            "los": los,
            "rest": rest,
            "ref_amps": amps,
            "ref_len": lengths,
            "ref_phase": phases,
            "gain": float(self.rng.uniform(22, 34)),
            "rssi0": -32.0 - 22.0 * math.log10(d) - 5.0 * walls + float(self.rng.normal(0, 2)),
        }

    # -------------------------------------------------------------- people --

    def _random_point(self, room, margin: float = 0.4) -> np.ndarray:
        x, y, w, h = room.rect
        mx, my = min(margin, w / 3), min(margin, h / 3)
        return np.array([self.rng.uniform(x + mx, x + w - mx), self.rng.uniform(y + my, y + h - my)])

    def _spawn(self, name: str) -> Person:
        room = self.rooms[int(self.rng.integers(len(self.rooms)))]
        person = Person(name=name, pos=self._random_point(room), room=room.id, phase=float(self.rng.uniform(0, 6)))
        self._start_stay(person)
        return person

    def _start_stay(self, p: Person) -> None:
        p.mode = "stay"
        p.activity = str(self.rng.choice(["active", "calm", "still"], p=[0.35, 0.5, 0.15]))
        p.timer = float(np.clip(self.rng.lognormal(math.log(90), 0.7), 20, 600))
        p.fidget_t = float(self.rng.uniform(2, 15))
        p.fidget_vel = None

    def _decide(self, p: Person) -> None:
        if p.mode == "away":
            # Come home through the first room.
            p.pos = self._random_point(self.rooms[0])
            p.room = self.rooms[0].id
            self._start_stay(p)
            return
        if self.rng.random() < self.away_prob:
            p.mode, p.pos, p.room = "away", None, None
            p.timer = float(self.rng.uniform(180, 600))
            return
        room = self.rooms[int(self.rng.integers(len(self.rooms)))]
        p.mode = "walk"
        p.target = self._random_point(room)
        p.room = room.id

    def _move(self, p: Person, dt: float) -> None:
        if p.mode == "away":
            p.timer -= dt
            if p.timer <= 0:
                self._decide(p)
            return
        assert p.pos is not None
        if p.mode == "walk":
            step = p.target - p.pos
            dist = float(np.linalg.norm(step))
            if dist <= 1.0 * dt:
                p.pos = p.target.copy()
                self._start_stay(p)
            else:
                p.pos = p.pos + step / dist * 1.0 * dt
            return
        # Staying: fidget around depending on activity.
        p.timer -= dt
        if p.timer <= 0:
            self._decide(p)
            return
        p.fidget_t -= dt
        if p.fidget_vel is not None:
            p.pos = p.pos + p.fidget_vel * dt
            room = self.cfg.room(p.room)
            if room is not None and not room.contains(*p.pos):
                p.fidget_vel = -p.fidget_vel
            if p.fidget_t <= 0:
                p.fidget_vel = None
                p.fidget_t = float(
                    self.rng.uniform(*{"active": (0.5, 3), "calm": (8, 30), "still": (1e9, 1e9)}[p.activity])
                )
        elif p.fidget_t <= 0:
            speed = {"active": 0.5, "calm": 0.25, "still": 0.0}[p.activity]
            angle = self.rng.uniform(0, 2 * math.pi)
            p.fidget_vel = speed * np.array([math.cos(angle), math.sin(angle)])
            p.fidget_t = float(self.rng.uniform(*{"active": (1, 4), "calm": (0.5, 1.5), "still": (0, 0)}[p.activity]))

    # ----------------------------------------------------------- reporting --

    def boot_lines(self) -> list[str]:
        return [
            f"WSB id={self.node_ids[0]:04x} fw=1.0 proto=1 ch=6 ping_hz={self.ping_hz} "
            f"report_ms={self.report_ms} hops=1 target=sim"
        ]

    def step(self) -> list[Report]:
        """Advance one report window and return every node's report packets."""
        window_s = self.report_ms / 1000.0
        n_frames = max(1, int(round(window_s * self.ping_hz)))
        dt = window_s / n_frames
        frame_t = self.t + (np.arange(n_frames) + 0.5) * dt

        # Person positions at every frame (plus breathing micro-motion).
        positions = np.full((n_frames, len(self.people), 2), np.nan)
        for f in range(n_frames):
            for k, p in enumerate(self.people):
                self._move(p, dt)
                if p.pos is not None:
                    breath = 0.004 * math.sin(2 * math.pi * 0.25 * frame_t[f] + p.phase)
                    positions[f, k] = p.pos + np.array([breath, breath * 0.5])
        self.t += window_s

        n = len(self.node_ids)
        links_by_rx: dict[int, list] = {i: [] for i in range(n)}
        heard = np.zeros((n, n), dtype=bool)
        for i, j in self.pairs:
            H, rssi_delta = self._channel(i, j, positions)
            st = self._static[(i, j)]
            for tx, rx in ((i, j), (j, i)):
                rssi = st["rssi0"] + rssi_delta + self.rng.normal(0, 0.8, n_frames)
                loss = np.clip((-86.0 - st["rssi0"]) / 10.0 + 0.04, 0.02, 1.0)
                keep = self.rng.random(n_frames) >= loss
                if st["rssi0"] < -94 or not keep.any():
                    continue
                noise_sd = 0.7 * 10 ** (max(0.0, -72.0 - st["rssi0"]) / 20.0)
                gain = st["gain"] * (1 + 0.04 * self.rng.standard_normal(n_frames))[:, None]
                values = H * gain + noise_sd * (
                    self.rng.standard_normal(H.shape) + 1j * self.rng.standard_normal(H.shape)
                )
                amps, valid = _quantised_amplitudes(values)
                ok = keep & valid
                if not ok.any():
                    continue
                t_ms = ((frame_t[ok] + self.rng.uniform(-0.003, 0.003, ok.sum())) * 1000).astype(np.int64)
                prev = self._prev.get((tx, rx))
                lr, self._prev[(tx, rx)] = window_features(
                    self.node_ids[tx], amps[ok], t_ms, np.rint(rssi[ok]).astype(np.int64), prev
                )
                if lr is not None:
                    links_by_rx[rx].append(lr)
                    heard[rx, tx] = True

        reports = []
        for rx in range(n):
            base = Report(
                src=self.node_ids[rx],
                seq=self._seq[rx] + 1,
                boot=self._boot[rx],
                window_ms=self.report_ms,
                uptime_ms=int((self.t - self.boot_t) * 1000),
                n_peers=int(heard[rx].sum()),
                links=links_by_rx[rx],
                ttl=1,
            )
            parts = split_report(base)
            self._seq[rx] = (self._seq[rx] + len(parts)) & 0xFFFF
            reports.extend(parts)
        return reports

    def step_lines(self) -> list[str]:
        return [format_line(r.to_bytes()) for r in self.step()]

    def _channel(self, i: int, j: int, positions: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        st = self._static[(i, j)]
        pi, pj = self.node_pos[i], self.node_pos[j]
        n_frames = positions.shape[0]
        H = np.tile(st["rest"], (n_frames, 1)).astype(complex)
        shadow = np.ones(n_frames)
        for k in range(positions.shape[1]):
            pk = positions[:, k, :]
            present = ~np.isnan(pk[:, 0])
            if not present.any():
                continue
            pk = np.where(present[:, None], pk, 0.0)
            di = np.linalg.norm(pk - pi, axis=1)
            dj = np.linalg.norm(pk - pj, axis=1)
            excess = di + dj - st["d"]
            walls_i = self._walls_between(pi, pk[present][0]) if present.any() else 0
            walls_j = self._walls_between(pj, pk[present][0]) if present.any() else 0
            amp = 0.5 * (0.6 ** (walls_i + walls_j)) / np.maximum(di * dj, 0.3)
            amp = np.where(present, amp, 0.0)
            H += amp[:, None] * np.exp(-2j * math.pi * self.freqs[None, :] * (di + dj)[:, None] / C)
            shadow *= np.where(present, 1.0 - 0.55 * np.exp(-np.maximum(excess, 0) / 0.15), 1.0)
        H += shadow[:, None] * st["los"][None, :]
        static_level = np.abs(st["rest"] + st["los"]).mean()
        rssi_delta = 20 * np.log10(np.maximum(np.abs(H).mean(axis=1), 1e-6) / max(static_level, 1e-6))
        # Normalise so the AGC target `gain` sets the typical CSI magnitude.
        return H / max(static_level, 1e-9), rssi_delta

    # --------------------------------------------------------------- truth --

    def truth(self) -> dict:
        rooms = {r.id: False for r in self.cfg.rooms}
        people = []
        for p in self.people:
            if p.pos is None:
                continue
            room_id = None
            for room in self.rooms:
                if room.contains(*p.pos):
                    room_id = room.id
                    break
            if room_id:
                rooms[room_id] = True
            people.append(
                {
                    "name": p.name,
                    "x": round(float(p.pos[0]), 2),
                    "y": round(float(p.pos[1]), 2),
                    "room": room_id,
                    "mode": p.mode,
                    "activity": p.activity if p.mode == "stay" else "walking",
                }
            )
        return {"people": people, "rooms": rooms, "count": len(people)}


def _quantised_amplitudes(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Vectorised int8 quantisation + csi_amplitude() for (F, N_SC) complex CSI."""
    re = np.clip(np.rint(values.real), -128, 127).astype(np.float32)
    im = np.clip(np.rint(values.imag), -128, 127).astype(np.float32)
    amp = np.sqrt(re * re + im * im)
    mean = amp.mean(axis=1)
    valid = mean >= 0.5
    amp = amp / np.where(valid, mean, 1.0)[:, None]
    return amp.astype(np.float32), valid
