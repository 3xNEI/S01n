"""Python reference of the firmware's CSI feature extraction (ws_features.c).

The simulator uses this so that simulated reports go through exactly the same
maths as real nodes.  tests/test_csi_crosscheck.py checks it against the C code.
"""

from __future__ import annotations

import numpy as np

from .protocol import PROFILE_BINS, LinkReport, c_round

N_SC = 52
LLTF_BYTES = 128

# Buffer slots of subcarriers -26..-1 followed by +1..+26 (frequency order).
_SLOTS = np.concatenate([np.arange(38, 64), np.arange(1, 27)])
# Subcarrier numbers in the same order, used by the simulator.
SUBCARRIERS = np.concatenate([np.arange(-26, 0), np.arange(1, 27)])


def lltf_from_complex(values: np.ndarray) -> np.ndarray:
    """Pack N_SC complex values (frequency order) into a 128-byte L-LTF int8 buffer."""
    buf = np.zeros(LLTF_BYTES, dtype=np.int8)
    re = np.clip(np.rint(values.real), -128, 127).astype(np.int8)
    im = np.clip(np.rint(values.imag), -128, 127).astype(np.int8)
    buf[2 * _SLOTS] = im
    buf[2 * _SLOTS + 1] = re
    return buf


def csi_amplitude(buf: np.ndarray, first_word_invalid: bool = False) -> np.ndarray | None:
    """Mean-normalised amplitudes (float32, frequency order) or None if unusable."""
    iq = np.asarray(buf, dtype=np.int8).astype(np.float32)
    im = iq[2 * _SLOTS]
    re = iq[2 * _SLOTS + 1]
    amp = np.sqrt(im * im + re * re, dtype=np.float32)
    if first_word_invalid:
        amp[26] = amp[27]
    mean = np.float32(amp.sum(dtype=np.float32) / np.float32(N_SC))
    if mean < 0.5:
        return None
    return (amp * (np.float32(1.0) / mean)).astype(np.float32)


def pearson(x: np.ndarray, y: np.ndarray) -> float:
    dx = x - x.mean(dtype=np.float32)
    dy = y - y.mean(dtype=np.float32)
    sxx = float(np.dot(dx, dx))
    syy = float(np.dot(dy, dy))
    if sxx <= 1e-12 or syy <= 1e-12:
        return 1.0
    return float(np.clip(np.dot(dx, dy) / np.sqrt(sxx * syy), -1.0, 1.0))


class LinkAccumulator:
    """Frame-by-frame twin of ws_link_acc_t."""

    def __init__(self, tx: int, max_gap_ms: int = 80):
        self.tx = tx
        self.max_gap_ms = max_gap_ms
        self.prev: np.ndarray | None = None
        self.prev_ms = 0
        self._reset()

    def _reset(self) -> None:
        self.n = 0
        self.n_pairs = 0
        self.sum_dist = 0.0
        self.sum = np.zeros(N_SC, dtype=np.float64)
        self.sum2 = np.zeros(N_SC, dtype=np.float64)
        self.rssi_sum = 0
        self.rssi_sum2 = 0

    def add(self, amp: np.ndarray, rssi: int, t_ms: int) -> None:
        # Same as the firmware's unsigned arithmetic: time going backwards is a gap.
        if self.prev is not None and 0 <= (t_ms - self.prev_ms) <= self.max_gap_ms:
            self.sum_dist += 1.0 - pearson(self.prev, amp)
            self.n_pairs += 1
        self.prev = amp
        self.prev_ms = t_ms
        self.n += 1
        self.sum += amp
        self.sum2 += amp.astype(np.float64) ** 2
        self.rssi_sum += rssi
        self.rssi_sum2 += rssi * rssi

    def emit(self) -> LinkReport | None:
        if self.n == 0:
            return None
        report = _summarise(
            self.tx, self.n, self.n_pairs, self.sum_dist, self.sum, self.sum2, self.rssi_sum, self.rssi_sum2
        )
        self._reset()
        return report


def window_features(
    tx: int,
    amps: np.ndarray,
    t_ms: np.ndarray,
    rssi: np.ndarray,
    prev: tuple[np.ndarray, int] | None,
    max_gap_ms: int = 80,
) -> tuple[LinkReport | None, tuple[np.ndarray, int] | None]:
    """Vectorised equivalent of feeding a window of frames to LinkAccumulator.

    amps: (F, N_SC) normalised amplitudes; t_ms, rssi: (F,).
    Returns the window's LinkReport and the new `prev` carry-over state.
    """
    if len(amps) == 0:
        return None, prev
    seq = amps if prev is None else np.vstack([prev[0][None, :], amps])
    ts = t_ms if prev is None else np.concatenate([[prev[1]], t_ms])
    x, y = seq[:-1], seq[1:]
    dx = x - x.mean(axis=1, keepdims=True)
    dy = y - y.mean(axis=1, keepdims=True)
    sxx = (dx * dx).sum(axis=1)
    syy = (dy * dy).sum(axis=1)
    sxy = (dx * dy).sum(axis=1)
    ok = (sxx > 1e-12) & (syy > 1e-12)
    corr = np.ones(len(x))
    corr[ok] = np.clip(sxy[ok] / np.sqrt(sxx[ok] * syy[ok]), -1.0, 1.0)
    gaps = np.diff(ts)
    gap_ok = (gaps >= 0) & (gaps <= max_gap_ms)
    n_pairs = int(gap_ok.sum())
    sum_dist = float((1.0 - corr[gap_ok]).sum())
    report = _summarise(
        tx,
        len(amps),
        n_pairs,
        sum_dist,
        amps.sum(axis=0, dtype=np.float64),
        (amps.astype(np.float64) ** 2).sum(axis=0),
        int(rssi.sum()),
        int((rssi.astype(np.int64) ** 2).sum()),
    )
    return report, (amps[-1].copy(), int(t_ms[-1]))


def _summarise(tx, n, n_pairs, sum_dist, s, s2, rssi_sum, rssi_sum2) -> LinkReport:
    rssi_mean = rssi_sum / n
    rssi_var = max(rssi_sum2 / n - rssi_mean**2, 0.0)
    mean = s / n
    var = np.maximum(s2 / n - mean**2, 0.0)
    with np.errstate(divide="ignore", invalid="ignore"):
        cv_k = np.where(mean > 1e-6, np.sqrt(var) / mean, 0.0)
    profile = 0.5 * (mean[0::2] + mean[1::2])
    assert len(profile) == PROFILE_BINS
    return LinkReport(
        tx=tx,
        n_frames=min(n, 255),
        rssi=c_round(rssi_mean),
        rssi_sd=float(np.sqrt(rssi_var)),
        motion=(sum_dist / n_pairs) if n_pairs > 0 else None,
        cv=float(cv_k.mean()) if n >= 3 else None,
        profile=profile,
    )
