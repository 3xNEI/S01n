"""Occupancy detection engine.

Data flow, once per tick (the nodes' report window, 0.5 s by default):

  reports -> Link: per-link motion score (robust z-score against that link's
             noise floor) and still-presence score (change of the amplitude
             profile versus an empty-house calibration)
          -> fusion.solve_rooms: per-room scores
          -> RoomState: occupied / empty with hysteresis and hold timers
          -> house state and people estimate

All methods take the current time explicitly so the engine can be driven
faster than real time by the simulator and the tests.
"""

from __future__ import annotations

import json
import math
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from .config import Config, Room
from .fusion import RoomModel, solve_rooms
from .protocol import BootInfo, LinkReport, Report, node_name

MOTION_FLOOR = 2e-4  # minimum noise scale for the motion feature (1 - corr units)
CV_FLOOR = 1e-3  # minimum noise scale for the cv feature
DEV_FLOOR = 1e-4  # minimum noise scale for profile deviation
LINK_FRESH_S = 1.6  # use a link's last value for this long when a report is late
NODE_ONLINE_S = 6.0
WARMUP_S = 45.0  # time before the self-learning noise floor is trusted
ADAPTIVE_EVERY_S = 10.0
MIN_ADAPTIVE_SAMPLES = 60
MIN_CAL_SAMPLES = 20
STATIC_REF_TAU_S = 2 * 3600.0  # slow drift correction of the empty-house profile
HISTORY_S = 600.0
COUNT_WINDOW_S = 60.0
PRESENCE_TAU_S = 20.0  # averaging time of the low-level presence signal
PRESENCE_DOMINANCE = 0.5  # presence must be at least this fraction of the strongest room's
TRANSFER_WINDOW_S = 15.0
COUNT_FEATURE_S = 10.0


def _robust(values: np.ndarray, rel_floor: float, abs_floor: float) -> tuple[float, float]:
    med = float(np.median(values))
    mad = float(np.median(np.abs(values - med))) * 1.4826
    return med, max(mad, rel_floor * med, abs_floor)


def _lower_tail(values: np.ndarray, rel_floor: float, abs_floor: float) -> tuple[float, float]:
    """Noise floor from the quiet part of a history that may contain motion.

    Treats the 5th..30th percentiles as the lower tail of the noise
    distribution, so it tolerates motion in up to ~70% of the samples.
    """
    p5, p30 = np.percentile(values, [5, 30])
    sigma = (p30 - p5) / 1.121
    center = p30 + 0.524 * sigma
    return float(center), float(max(sigma, rel_floor * center, abs_floor))


def _pearson(x: np.ndarray, y: np.ndarray) -> float:
    dx, dy = x - x.mean(), y - y.mean()
    den = math.sqrt(float(dx @ dx) * float(dy @ dy))
    return float(dx @ dy) / den if den > 1e-12 else 1.0


class _Ring:
    def __init__(self, size: int):
        self.buf = np.zeros(max(size, 1))
        self.pos = 0
        self.count = 0

    def add(self, value: float) -> None:
        self.buf[self.pos] = value
        self.pos = (self.pos + 1) % len(self.buf)
        self.count = min(self.count + 1, len(self.buf))

    def values(self) -> np.ndarray:
        return self.buf[: self.count] if self.count < len(self.buf) else self.buf


@dataclass
class LinkCalibration:
    motion_med: float
    motion_scale: float
    cv_med: float
    cv_scale: float
    profile: list[float]
    dev_med: float
    dev_scale: float
    n: int
    t: float

    @classmethod
    def from_samples(cls, samples: list[tuple[float | None, float | None, np.ndarray]], t: float):
        motion = np.array([s[0] for s in samples if s[0] is not None])
        cv = np.array([s[1] for s in samples if s[1] is not None])
        prof = np.array([s[2] for s in samples])
        if len(motion) < MIN_CAL_SAMPLES or len(cv) < MIN_CAL_SAMPLES:
            return None
        m_med, m_scale = _robust(motion, 0.15, MOTION_FLOOR)
        c_med, c_scale = _robust(cv, 0.15, CV_FLOOR)
        ref = prof.mean(axis=0)
        devs = np.array([1.0 - _pearson(p, ref) for p in prof])
        d_med, d_scale = _robust(devs, 0.25, DEV_FLOOR)
        return cls(m_med, m_scale, c_med, c_scale, ref.tolist(), d_med, d_scale, len(samples), t)


class Link:
    """An undirected pair of nodes; both directions are averaged."""

    def __init__(self, a: int, b: int, hist_len: int):
        self.a, self.b = min(a, b), max(a, b)
        self.pending: list[LinkReport] = []
        self.last_update = -math.inf
        self.motion_hist = _Ring(hist_len)
        self.cv_hist = _Ring(hist_len)
        self.adaptive: tuple[float, float, float, float] | None = None
        self.adaptive_t = -math.inf
        self.cal: LinkCalibration | None = None
        self.ref_profile: np.ndarray | None = None
        self.motion: float | None = None
        self.cv: float | None = None
        self.profile: np.ndarray | None = None
        self.rssi: float | None = None
        self.frames = 0
        self.activity = 0.0
        self.static = 0.0

    @property
    def key(self) -> str:
        return f"{node_name(self.a)}-{node_name(self.b)}"

    def fresh(self, t: float) -> bool:
        return t - self.last_update <= LINK_FRESH_S

    def set_calibration(self, cal: LinkCalibration | None) -> None:
        self.cal = cal
        self.ref_profile = np.asarray(cal.profile) if cal else None

    def collect(self, t: float) -> bool:
        """Fold reports received since the last tick. Returns True if new data arrived."""
        if not self.pending:
            return False
        motions = [lr.motion for lr in self.pending if lr.motion is not None]
        cvs = [lr.cv for lr in self.pending if lr.cv is not None]
        weights = np.array([max(lr.n_frames, 1) for lr in self.pending], dtype=float)
        profiles = np.array([lr.profile for lr in self.pending])
        self.motion = float(np.mean(motions)) if motions else None
        self.cv = float(np.mean(cvs)) if cvs else None
        self.profile = (profiles * weights[:, None]).sum(axis=0) / weights.sum()
        self.rssi = float(np.mean([lr.rssi for lr in self.pending]))
        self.frames = int(sum(lr.n_frames for lr in self.pending))
        self.pending.clear()
        self.last_update = t
        if self.motion is not None:
            self.motion_hist.add(self.motion)
        if self.cv is not None:
            self.cv_hist.add(self.cv)
        if t - self.adaptive_t >= ADAPTIVE_EVERY_S:
            self._update_adaptive()
            self.adaptive_t = t
        return True

    def _update_adaptive(self) -> None:
        m, c = self.motion_hist.values(), self.cv_hist.values()
        if len(m) < MIN_ADAPTIVE_SAMPLES or len(c) < MIN_ADAPTIVE_SAMPLES:
            return
        self.adaptive = (*_lower_tail(m, 0.15, MOTION_FLOOR), *_lower_tail(c, 0.15, CV_FLOOR))

    def baseline(self) -> tuple[float, float, float, float] | None:
        """Noise floor: the larger of the calibration and the self-learned floor.

        Taking the larger one keeps a fan, a pet bed or curtains in a draught
        from reading as a person forever, while the calibration stops the
        floor from collapsing in a very quiet house.
        """
        cal = self.cal
        cal_t = (cal.motion_med, cal.motion_scale, cal.cv_med, cal.cv_scale) if cal else None
        if cal_t and self.adaptive:
            return tuple(max(x, y) for x, y in zip(cal_t, self.adaptive, strict=True))  # type: ignore[return-value]
        return cal_t or self.adaptive

    def score(self, tick_s: float) -> None:
        base = self.baseline()
        if base is None:
            self.activity = 0.0
        else:
            m0, ms, c0, cs = base
            zs = []
            if self.motion is not None:
                zs.append((self.motion - m0) / ms)
            if self.cv is not None:
                zs.append((self.cv - c0) / cs)
            self.activity = float(np.clip(np.mean(zs), 0.0, 30.0)) if zs else 0.0

        if self.cal is not None and self.ref_profile is not None and self.profile is not None:
            dev = 1.0 - _pearson(self.profile, self.ref_profile)
            self.static = float(np.clip((dev - self.cal.dev_med) / self.cal.dev_scale, 0.0, 30.0))
            if self.static < 1.5 and self.activity < 1.0:
                alpha = tick_s / STATIC_REF_TAU_S
                self.ref_profile = (1 - alpha) * self.ref_profile + alpha * self.profile
        else:
            self.static = 0.0


@dataclass
class NodeStatus:
    id: int
    last_report: float = -math.inf
    last_heard: float = -math.inf  # another node reported hearing this one
    uptime_ms: int = 0
    n_peers: int = 0
    boot: dict[str, str] | None = None


@dataclass
class RoomState:
    room: Room
    occupied: bool = False
    active: bool = False
    still: bool = False
    score: float = 0.0
    static: float = 0.0
    monitored: bool = False
    above: int = 0
    static_run: int = 0
    last_motion: float = -math.inf
    last_static: float = -math.inf
    last_presence: float = -math.inf
    ema: float = 0.0  # slow average of the score, for low-level presence
    changed_at: float = 0.0
    hold_override: float | None = None
    quiet_since: float = -math.inf  # when the last motion episode ended
    history: deque = field(default_factory=lambda: deque(maxlen=int(HISTORY_S / 0.5)))


class CountModel:
    """Optional learned people estimate: k-nearest-neighbours on labelled samples."""

    MIN_PER_LABEL = 30

    def __init__(self, path: Path | None):
        self.path = path
        self.X: list[list[float]] = []
        self.y: list[int] = []
        self._fit: tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray] | None = None
        if path and path.exists():
            try:
                data = json.loads(path.read_text())
                self.X, self.y = data["X"], data["y"]
            except (ValueError, KeyError, OSError):
                self.X, self.y = [], []

    def add(self, feat: list[float], label: int) -> None:
        self.X.append([float(v) for v in feat])
        self.y.append(int(label))
        self._fit = None

    def clear(self) -> None:
        self.X, self.y, self._fit = [], [], None
        self.save()

    def save(self) -> None:
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps({"X": self.X, "y": self.y}))

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for label in self.y:
            out[str(label)] = out.get(str(label), 0) + 1
        return dict(sorted(out.items()))

    @property
    def ready(self) -> bool:
        return sum(1 for n in self.counts().values() if n >= self.MIN_PER_LABEL) >= 2

    def predict(self, feat: list[float]) -> int | None:
        if not self.ready:
            return None
        if self._fit is None:
            X = np.asarray(self.X)
            mu, sd = X.mean(axis=0), X.std(axis=0) + 1e-6
            self._fit = ((X - mu) / sd, np.asarray(self.y), mu, sd)
        Xn, y, mu, sd = self._fit
        d = np.linalg.norm(Xn - (np.asarray(feat) - mu) / sd, axis=1)
        nearest = y[np.argsort(d)[: min(9, len(y))]]
        values, votes = np.unique(nearest, return_counts=True)
        return int(values[np.argmax(votes)])


class Engine:
    def __init__(self, cfg: Config, tick_s: float = 0.5, persist: bool = True, start_t: float | None = None):
        self.cfg = cfg
        self.tick_s = tick_s
        self.persist = persist
        self.data_dir: Path | None = cfg.data_dir if persist else None
        if self.data_dir:
            self.data_dir.mkdir(parents=True, exist_ok=True)
        self.start_t = time.time() if start_t is None else start_t
        self.links: dict[tuple[int, int], Link] = {}
        self.nodes: dict[int, NodeStatus] = {}
        self.room_states: dict[str, RoomState] = {}
        self.events: deque[dict[str, Any]] = deque(maxlen=300)
        self.gateway: NodeStatus | None = None
        self.stats = {"reports": 0, "bad_lines": 0, "boot_lines": 0}
        self.house = {
            "state": "starting",
            "since": self.start_t,
            "last_motion": -math.inf,
            "last_static": -math.inf,
            "last_presence": -math.inf,
            "above": 0,
        }
        self._concurrent: deque[int] = deque(maxlen=int(COUNT_WINDOW_S / tick_s))
        self._count_feats: deque[list[float]] = deque(maxlen=int(COUNT_FEATURE_S / tick_s))
        self.people = 0
        self.people_method = "rooms"
        self.calibration: dict[str, Any] | None = None
        self.calibrated_at: float | None = None
        self.training: dict[str, Any] | None = None
        self.count_model = CountModel(self.data_dir / "count_training.json" if self.data_dir else None)
        self._hist_len = int(cfg.detection.adaptive_window_s / tick_s)
        self.reload_layout()
        self._load_calibration()

    # ---------------------------------------------------------------- setup --

    def reload_layout(self) -> None:
        self.model = RoomModel(self.cfg)
        old = self.room_states
        self.room_states = {}
        for room in self.cfg.rooms:
            state = old.get(room.id) or RoomState(room=room, changed_at=self.start_t)
            state.room = room
            self.room_states[room.id] = state

    def _load_calibration(self) -> None:
        path = self.data_dir / "calibration.json" if self.data_dir else None
        if not path or not path.exists():
            return
        try:
            data = json.loads(path.read_text())
            self.calibrated_at = data.get("t")
            for key, value in data.get("links", {}).items():
                a, b = (int(x, 16) for x in key.split("-"))
                self._link(a, b).set_calibration(LinkCalibration(**value))
        except (ValueError, KeyError, TypeError, OSError):
            pass

    def _save_calibration(self) -> None:
        if not self.data_dir:
            return
        links = {lk.key: vars(lk.cal) for lk in self.links.values() if lk.cal}
        (self.data_dir / "calibration.json").write_text(json.dumps({"t": self.calibrated_at, "links": links}, indent=1))

    def _link(self, a: int, b: int) -> Link:
        key = (min(a, b), max(a, b))
        link = self.links.get(key)
        if link is None:
            link = self.links[key] = Link(a, b, self._hist_len)
        return link

    def _node(self, node_id: int) -> NodeStatus:
        node = self.nodes.get(node_id)
        if node is None:
            node = self.nodes[node_id] = NodeStatus(node_id)
        return node

    # ---------------------------------------------------------------- input --

    def ingest(self, item: Report | BootInfo, t: float) -> None:
        if isinstance(item, BootInfo):
            node = self._node(item.node_id)
            node.boot = item.fields
            self.gateway = node
            self.stats["boot_lines"] += 1
            return
        self.stats["reports"] += 1
        src = self._node(item.src)
        src.last_report = t
        src.uptime_ms = item.uptime_ms
        src.n_peers = item.n_peers
        for lr in item.links:
            if lr.tx == item.src:
                continue
            self._node(lr.tx).last_heard = t
            self._link(item.src, lr.tx).pending.append(lr)

    def note_bad_line(self) -> None:
        self.stats["bad_lines"] += 1

    # ------------------------------------------------------------- commands --

    def start_calibration(self, t: float, delay_s: float = 60.0, duration_s: float = 120.0) -> None:
        self.calibration = {
            "state": "waiting",
            "start": t + max(0.0, delay_s),
            "end": t + max(0.0, delay_s) + max(20.0, duration_s),
            "samples": {},
        }
        self._event(t, "calibration", "Calibration scheduled: please leave the house")

    def cancel_calibration(self, t: float) -> None:
        if self.calibration:
            self.calibration = None
            self._event(t, "calibration", "Calibration cancelled")

    def start_training(self, t: float, count: int, duration_s: float = 120.0) -> None:
        self.training = {"count": max(0, int(count)), "end": t + max(10.0, duration_s)}
        self._event(t, "training", f"Recording head-count samples for {count} people")

    def stop_training(self, t: float) -> None:
        if self.training:
            self.training = None
            self.count_model.save()
            self._event(t, "training", "Head-count recording stopped")

    def clear_training(self, t: float) -> None:
        self.training = None
        self.count_model.clear()
        self._event(t, "training", "Head-count samples cleared")

    # ----------------------------------------------------------------- tick --

    def tick(self, t: float) -> dict[str, Any]:
        warm = t - self.start_t >= WARMUP_S

        for link in self.links.values():
            if link.collect(t):
                link.score(self.tick_s)

        live = [lk for lk in self.links.values() if lk.fresh(t)]
        self._run_calibration(t, live)

        room_ids = self.model.room_ids
        if live and room_ids:
            F = np.array([self.model.row(lk.a, lk.b) for lk in live])
            acts = np.array([lk.activity for lk in live])
            statics = np.array([lk.static for lk in live])
            room_scores = solve_rooms(F, acts)
            room_static = solve_rooms(F, statics) if statics.any() else np.zeros(len(room_ids))
            coverage = F.max(axis=0)
        else:
            room_scores = room_static = coverage = np.zeros(len(room_ids))

        calibrated = any(lk.cal for lk in live)
        self._update_rooms(t, room_scores, room_static, coverage, warm, calibrated)

        max_link = max((lk.activity for lk in live), default=0.0)
        self._update_house(t, warm, max_link)
        self._update_people(t, live)

        return self.snapshot(t, live)

    def _update_rooms(self, t, room_scores, room_static, coverage, warm: bool, calibrated: bool) -> None:
        room_ids = self.model.room_ids
        alpha = self.tick_s / PRESENCE_TAU_S
        for i, rid in enumerate(room_ids):
            state = self.room_states[rid]
            state.ema = (1 - alpha) * state.ema + alpha * float(room_scores[i])
        max_ema = max((s.ema for s in self.room_states.values()), default=0.0)
        rising: list[str] = []
        for i, rid in enumerate(room_ids):
            state = self.room_states[rid]
            state.monitored = bool(coverage[i] >= 0.05)
            was_active = state.active
            self._update_room(state, float(room_scores[i]), float(room_static[i]), t, warm, calibrated, max_ema)
            if state.active and not was_active and t - state.quiet_since >= 5.0:
                rising.append(rid)
            state.history.append((round(t, 1), round(state.score, 2), state.occupied))
        self._transfer_heuristic(rising, t)

    def _update_room(
        self, s: RoomState, score: float, static: float, t: float, warm: bool, calibrated: bool, max_ema: float
    ) -> None:
        det = self.cfg.detection
        s.score, s.static = score, static
        if not warm or not s.monitored:
            s.above = 0
            s.active = False
            return
        s.above = s.above + 1 if score >= det.motion_on else 0
        active = s.above >= 2 or score >= 1.5 * det.motion_on or (s.active and score >= det.motion_keep)
        if active:
            s.last_motion = t
            s.hold_override = None
        elif s.active:
            s.quiet_since = t
        static_now = calibrated and static >= det.static_on
        s.static_run = s.static_run + 1 if static_now else 0
        if static_now:
            s.last_static = t
        s.active = active
        # Low-level, sustained activity (breathing, typing, shifting in a chair) that
        # stands out against the other rooms keeps an occupied room occupied.
        if (
            s.occupied
            and s.hold_override is None
            and s.ema >= det.presence_on
            and s.ema >= PRESENCE_DOMINANCE * max_ema
        ):
            s.last_presence = t

        if not s.occupied and (active or s.static_run * self.tick_s >= 10.0):
            s.occupied = True
            s.changed_at = t
            self._event(t, "room", f"{s.room.name}: occupied", room=s.room.id, occupied=True)
        elif s.occupied:
            hold = s.hold_override if s.hold_override is not None else s.room.hold_s
            evidence = max(s.last_motion, s.last_static, s.last_presence)
            if t - evidence > hold and s.hold_override is not None and self._level_since_motion(s) >= det.presence_on:
                # Looked like everyone walked out, but the room kept showing breathing-level
                # activity after the motion stopped: someone stayed behind.
                s.hold_override = None
                s.last_presence = t
            elif t - evidence > hold:
                s.occupied = False
                s.hold_override = None
                s.changed_at = t
                self._event(t, "room", f"{s.room.name}: empty", room=s.room.id, occupied=False)
        s.still = s.occupied and not s.active and t - s.last_motion > 30.0

    @staticmethod
    def _level_since_motion(s: RoomState, settle_s: float = 5.0) -> float:
        """Mean score since the room's last motion ended (after a short settling time)."""
        values = [score for (ts, score, _occ) in s.history if ts >= s.last_motion + settle_s]
        return float(np.mean(values)) if len(values) >= 10 else 0.0

    def _transfer_heuristic(self, rising: list[str], t: float) -> None:
        """Motion starting in room X just after room Y went quiet: someone probably walked Y -> X.

        Room Y then only stays occupied for transfer_hold_s unless it shows motion again.
        """
        det = self.cfg.detection
        for rid in rising:
            for other in self.room_states.values():
                if (
                    other.room.id != rid
                    and other.occupied
                    and not other.active
                    and 0 <= t - other.last_motion <= TRANSFER_WINDOW_S
                    and t - other.last_static > 10.0
                ):
                    other.hold_override = det.transfer_hold_s

    def _update_house(self, t: float, warm: bool, max_link: float) -> None:
        det = self.cfg.detection
        h = self.house
        if not warm:
            return
        h["above"] = h["above"] + 1 if max_link >= det.motion_on else 0
        if h["above"] >= 2 or any(s.active for s in self.room_states.values()):
            h["last_motion"] = t
        states = self.room_states.values()
        if any(s.static_run > 0 for s in states):
            h["last_static"] = t
        if any(s.ema >= det.presence_on for s in states):
            h["last_presence"] = t
        evidence = max(h["last_motion"], h["last_static"])
        silence = t - max(evidence, h["last_presence"])
        if det.empty_after_silence_s > 0 and silence >= det.empty_after_silence_s:
            # Not even breathing-level activity anywhere for a long time: nobody is home.
            for s in states:
                if s.occupied:
                    s.occupied = False
                    s.hold_override = None
                    s.changed_at = t
                    self._event(t, "room", f"{s.room.name}: empty", room=s.room.id, occupied=False)
            occupied = False
        else:
            occupied = any(s.occupied for s in states) or t - evidence <= det.house_hold_s
        new_state = "occupied" if occupied else "empty"
        if new_state != h["state"]:
            if h["state"] != "starting" or new_state == "occupied":
                self._event(t, "house", "Someone is home" if occupied else "House is empty", occupied=occupied)
            h["state"] = new_state
            h["since"] = t

    def _update_people(self, t: float, live: list[Link]) -> None:
        det = self.cfg.detection
        states = list(self.room_states.values())
        concurrent = sum(1 for s in states if s.active)
        self._concurrent.append(concurrent)
        moving = int(np.percentile(self._concurrent, 90)) if self._concurrent else 0
        still = sum(1 for s in states if s.occupied and t - s.last_static <= 5.0 and t - s.last_motion > COUNT_WINDOW_S)
        rule = moving + still
        if self.house["state"] == "occupied":
            rule = max(rule, 1)
        else:
            rule = 0

        acts = [lk.activity for lk in live]
        feat = [
            float(concurrent),
            float(sum(s.score for s in states)),
            float(max((s.score for s in states), default=0.0)),
            float(sum(1 for a in acts if a >= det.motion_keep)),
            float(np.mean(acts)) if acts else 0.0,
            float(sum(lk.static for lk in live)),
        ]
        self._count_feats.append(feat)
        avg = np.mean(self._count_feats, axis=0).tolist()

        if self.training:
            if t >= self.training["end"]:
                self.stop_training(t)
            elif t - self.start_t >= WARMUP_S:
                self.count_model.add(avg, self.training["count"])

        predicted = self.count_model.predict(avg)
        if predicted is not None:
            self.people = 0 if self.house["state"] != "occupied" else max(1, predicted)
            self.people_method = "learned"
        else:
            self.people = rule
            self.people_method = "rooms"

    def _run_calibration(self, t: float, live: list[Link]) -> None:
        cal = self.calibration
        if not cal:
            return
        if cal["state"] == "waiting" and t >= cal["start"]:
            cal["state"] = "running"
            self._event(t, "calibration", "Calibration started: keep the house empty")
        if cal["state"] == "running":
            for lk in live:
                if lk.last_update == t:
                    cal["samples"].setdefault((lk.a, lk.b), []).append((lk.motion, lk.cv, lk.profile.copy()))
            if t >= cal["end"]:
                done = 0
                for key, samples in cal["samples"].items():
                    result = LinkCalibration.from_samples(samples, t)
                    if result is not None:
                        self.links[key].set_calibration(result)
                        done += 1
                self.calibration = None
                if done:
                    self.calibrated_at = t
                    self._save_calibration()
                    self._event(t, "calibration", f"Calibration finished: {done} links calibrated")
                else:
                    self._event(t, "calibration", "Calibration failed: no node data received")

    # --------------------------------------------------------------- output --

    def _event(self, t: float, kind: str, text: str, **extra: Any) -> None:
        event = {"t": round(t, 1), "kind": kind, "text": text, **extra}
        self.events.append(event)
        if self.data_dir:
            try:
                with open(self.data_dir / "events.jsonl", "a", encoding="utf-8") as fh:
                    fh.write(json.dumps(event) + "\n")
            except OSError:
                pass

    def snapshot(self, t: float, live: list[Link] | None = None) -> dict[str, Any]:
        if live is None:
            live = [lk for lk in self.links.values() if lk.fresh(t)]
        live_keys = {(lk.a, lk.b) for lk in live}

        def ts(v: float) -> float | None:
            return round(v, 1) if math.isfinite(v) else None

        rooms = []
        for rid in self.model.room_ids:
            s = self.room_states[rid]
            rooms.append(
                {
                    "id": rid,
                    "name": s.room.name,
                    "state": "occupied" if s.occupied else "empty",
                    "active": s.active,
                    "still": s.still,
                    "score": round(s.score, 2),
                    "static": round(s.static, 2),
                    "monitored": s.monitored,
                    "last_motion": ts(s.last_motion),
                    "since": ts(s.changed_at),
                }
            )

        configured = {n.id: n for n in self.cfg.nodes}
        nodes = []
        for node_id in sorted(set(configured) | set(self.nodes)):
            st = self.nodes.get(node_id) or NodeStatus(node_id)
            cfg_node = configured.get(node_id)
            nodes.append(
                {
                    "id": node_name(node_id),
                    "name": cfg_node.label if cfg_node else node_name(node_id),
                    "room": cfg_node.room if cfg_node else None,
                    "configured": cfg_node is not None,
                    "online": t - st.last_report <= NODE_ONLINE_S,
                    "heard": t - st.last_heard <= NODE_ONLINE_S,
                    "last_seen": ts(max(st.last_report, st.last_heard)),
                    "uptime_s": st.uptime_ms // 1000,
                    "peers": st.n_peers,
                    "gateway": self.gateway is not None and self.gateway.id == node_id,
                }
            )

        links = [
            {
                "a": node_name(lk.a),
                "b": node_name(lk.b),
                "activity": round(lk.activity, 2),
                "static": round(lk.static, 2),
                "rssi": None if lk.rssi is None else round(lk.rssi),
                "frames": lk.frames,
                "live": (lk.a, lk.b) in live_keys,
                "calibrated": lk.cal is not None,
                "learning": lk.baseline() is None,
            }
            for lk in sorted(self.links.values(), key=lambda lk: (lk.a, lk.b))
        ]

        cal = self.calibration
        if cal:
            calibration = {
                "state": cal["state"],
                "remaining_s": round(max(0.0, (cal["start"] if cal["state"] == "waiting" else cal["end"]) - t)),
            }
        else:
            calibration = {"state": "idle", "remaining_s": 0}
        calibration["calibrated_at"] = self.calibrated_at
        calibration["links"] = sum(1 for lk in self.links.values() if lk.cal)

        training = {
            "recording": (
                {"count": self.training["count"], "remaining_s": round(max(0.0, self.training["end"] - t))}
                if self.training
                else None
            ),
            "samples": self.count_model.counts(),
            "ready": self.count_model.ready,
        }

        h = self.house
        return {
            "t": round(t, 2),
            "house": {
                "name": self.cfg.house_name,
                "state": h["state"],
                "since": ts(h["since"]),
                "last_motion": ts(h["last_motion"]),
                "active": any(s.active for s in self.room_states.values()),
                "people": self.people,
                "people_method": self.people_method,
                "warming_up": t - self.start_t < WARMUP_S,
            },
            "rooms": rooms,
            "nodes": nodes,
            "links": links,
            "calibration": calibration,
            "training": training,
            "stats": dict(self.stats),
            "events": list(self.events)[-40:],
        }

    def history(self) -> dict[str, list]:
        return {rid: list(s.history) for rid, s in self.room_states.items()}
