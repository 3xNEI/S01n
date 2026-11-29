"""The hub's Python feature extractor must agree with the firmware's C code."""

import shutil
import subprocess

import numpy as np
import pytest

from wifisense.csi import LinkAccumulator, csi_amplitude, lltf_from_complex, window_features, SUBCARRIERS
from wifisense.protocol import LinkReport

from .conftest import FIRMWARE


@pytest.fixture(scope="module")
def c_features(tmp_path_factory):
    cc = shutil.which("cc") or shutil.which("gcc") or shutil.which("clang")
    if cc is None:
        pytest.skip("no C compiler available")
    exe = tmp_path_factory.mktemp("c") / "test_features"
    subprocess.run(
        [
            cc,
            "-O2",
            "-I",
            str(FIRMWARE / "main"),
            str(FIRMWARE / "test" / "test_features.c"),
            str(FIRMWARE / "main" / "ws_features.c"),
            "-lm",
            "-o",
            str(exe),
        ],
        check=True,
    )
    subprocess.run([str(exe)], check=True, capture_output=True)  # the C self-tests must pass too
    return exe


def synthetic_frames(n, seed=0):
    rng = np.random.default_rng(seed)
    base = rng.normal(size=52) + 1j * rng.normal(size=52)
    frames = []
    for i in range(n):
        moving = 0.8 * np.exp(1j * (0.3 * SUBCARRIERS + 0.5 * i))
        values = (base + moving) * rng.uniform(15, 35) + rng.normal(0, 0.7, 52) + 1j * rng.normal(0, 0.7, 52)
        frames.append(lltf_from_complex(values))
    return frames


def test_python_matches_c(c_features):
    frames = synthetic_frames(60)
    lines = []
    times = [i * 20 + (i % 3) for i in range(60)]
    times[30] += 500  # a gap: no motion pair across it
    rssi = [-55 - (i % 4) for i in range(60)]
    acc = LinkAccumulator(tx=0x0001)
    expected = []
    for i, buf in enumerate(frames):
        fwi = int(i % 7 == 0)
        lines.append(f"F {times[i]} {rssi[i]} {fwi} {buf.astype(np.uint8).tobytes().hex()}")
        amp = csi_amplitude(buf, bool(fwi))
        acc.add(amp, rssi[i], times[i])
        if i % 20 == 19:
            lines.append("E")
            expected.append(acc.emit())
    lines.append("E")
    expected.append(acc.emit())

    out = subprocess.run(
        [str(c_features), "--stream"], input="\n".join(lines) + "\n", capture_output=True, text=True, check=True
    ).stdout.split("\n")
    got = [line for line in out if line.startswith("L ")]
    assert len(got) == len(expected) == 4
    assert got[-1] == "L none" and expected[-1] is None
    for line, py in zip(got[:-1], expected[:-1], strict=True):
        c = LinkReport.from_bytes(bytes.fromhex(line[2:]))
        q = LinkReport.from_bytes(py.to_bytes())  # quantise the Python result the same way
        assert c.tx == q.tx and c.n_frames == q.n_frames and c.rssi == q.rssi
        assert abs(c.rssi_sd - q.rssi_sd) <= 0.11
        assert c.motion == pytest.approx(q.motion, abs=3e-5)
        assert c.cv == pytest.approx(q.cv, abs=3e-4)
        assert np.max(np.abs(c.profile - q.profile)) <= 1.01 / 64


def test_vectorised_window_matches_frame_by_frame():
    frames = synthetic_frames(25, seed=3)
    amps = np.array([csi_amplitude(b) for b in frames])
    t = np.arange(25) * 20
    rssi = np.full(25, -60)
    acc = LinkAccumulator(tx=5)
    for a, ti, r in zip(amps, t, rssi, strict=True):
        acc.add(a, int(r), int(ti))
    slow = acc.emit()
    fast, _ = window_features(5, amps, t, rssi, None)
    assert fast.motion == pytest.approx(slow.motion, rel=1e-5)
    assert fast.cv == pytest.approx(slow.cv, rel=1e-5)
    np.testing.assert_allclose(fast.profile, slow.profile, rtol=1e-5)
