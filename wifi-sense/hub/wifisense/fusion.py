"""Turn per-link activity into per-room activity.

Each link (pair of nodes) is sensitive to motion in an elongated zone around
the straight line between its two nodes.  For every link we work out what
fraction of that zone lies in each room (the link's row of the matrix F).
Link activities `a` are modelled as a ~= F @ r, where r is the room activity,
and solved with non-negative ridge least squares.  This "explains away"
ambiguity: if links A-B and A-C are active but B-C is quiet, the motion is
attributed to room A rather than smeared over all three rooms.
"""

from __future__ import annotations

import math

import numpy as np

from .config import Config

GRID_STEP_M = 0.25


class RoomModel:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.room_ids = [r.id for r in cfg.rooms]
        self._rows: dict[tuple[int, int], np.ndarray] = {}
        self._grid_xy, self._grid_room = self._build_grid()

    def _build_grid(self) -> tuple[np.ndarray, np.ndarray]:
        rects = [(i, r.rect) for i, r in enumerate(self.cfg.rooms) if r.rect is not None]
        if not rects:
            return np.zeros((0, 2)), np.zeros(0, dtype=int)
        xs, ys, rooms = [], [], []
        for idx, (x, y, w, h) in rects:
            nx = max(1, int(math.ceil(w / GRID_STEP_M)))
            ny = max(1, int(math.ceil(h / GRID_STEP_M)))
            gx = x + (np.arange(nx) + 0.5) * (w / nx)
            gy = y + (np.arange(ny) + 0.5) * (h / ny)
            mx, my = np.meshgrid(gx, gy)
            xs.append(mx.ravel())
            ys.append(my.ravel())
            rooms.append(np.full(mx.size, idx))
        return np.column_stack([np.concatenate(xs), np.concatenate(ys)]), np.concatenate(rooms)

    def row(self, a: int, b: int) -> np.ndarray:
        """Fraction of link (a, b)'s sensitivity that falls in each room."""
        key = (min(a, b), max(a, b))
        cached = self._rows.get(key)
        if cached is not None:
            return cached
        row = self._geometric_row(*key)
        if row is None:
            row = self._endpoint_row(*key)
        self._rows[key] = row
        return row

    def _geometric_row(self, a: int, b: int) -> np.ndarray | None:
        pa, pb = self.cfg.node_pos(a), self.cfg.node_pos(b)
        if pa is None or pb is None or len(self._grid_xy) == 0:
            return None
        pa_v, pb_v = np.asarray(pa), np.asarray(pb)
        da = np.linalg.norm(self._grid_xy - pa_v, axis=1)
        db = np.linalg.norm(self._grid_xy - pb_v, axis=1)
        excess = da + db - float(np.linalg.norm(pa_v - pb_v))
        weight = np.exp(-excess / max(0.2, self.cfg.detection.sensitivity_m))
        total = weight.sum()
        if total <= 0:
            return None
        row = np.bincount(self._grid_room, weights=weight, minlength=len(self.room_ids)) / total
        # Rooms without a rectangle can't be on the floor plan; fall back to endpoints for them.
        for node_id in (a, b):
            node = self.cfg.node(node_id)
            room = self.cfg.room(node.room) if node else None
            if room is not None and room.rect is None:
                row = 0.7 * row
                row[self.room_ids.index(room.id)] += 0.3
        return row

    def _endpoint_row(self, a: int, b: int) -> np.ndarray:
        row = np.zeros(len(self.room_ids))
        for node_id in (a, b):
            node = self.cfg.node(node_id)
            if node and node.room in self.room_ids:
                row[self.room_ids.index(node.room)] += 0.5
        return row


def solve_rooms(F: np.ndarray, a: np.ndarray, ridge: float = 0.05, iters: int = 300) -> np.ndarray:
    """argmin_{r >= 0} ||F r - a||^2 + lam ||r||^2, via accelerated projected gradient.

    Returns room scores scaled back to link units: r_R * max_l F[l, R], i.e. the
    activity the link most specific to room R would show.
    """
    n_rooms = F.shape[1]
    if F.size == 0 or n_rooms == 0:
        return np.zeros(n_rooms)
    ata = F.T @ F
    lam = ridge * max(float(np.mean(np.diag(ata))), 1e-6)
    A = ata + lam * np.eye(n_rooms)
    b = F.T @ a
    lipschitz = float(np.linalg.eigvalsh(A).max())
    x = np.zeros(n_rooms)
    y = x.copy()
    t = 1.0
    for _ in range(iters):
        x_new = np.maximum(0.0, y - (A @ y - b) / lipschitz)
        t_new = (1.0 + math.sqrt(1.0 + 4.0 * t * t)) / 2.0
        y = x_new + ((t - 1.0) / t_new) * (x_new - x)
        x, t = x_new, t_new
    return x * F.max(axis=0)
