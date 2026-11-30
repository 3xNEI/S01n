"""Record a scripted simulated session through the real engine for the web visualizer.

    python tools/export_replay.py docs/visualizer/replay.json

Writes one JSON array with one frame per line, one frame per simulated second:

    [t, house, people_est, people_true, rooms, scores, truth_mask, links, people]

    house       0 learning, 1 occupied, 2 empty
    rooms       one character per room: 0 empty, 1 occupied, 2 still, 3 motion, 9 no coverage
    scores      room scores x10 (ints)
    truth_mask  bit i set if room i really has someone in it
    links       link activity x10 (ints, capped at 99), node pairs in config order
    people      flat [x*10, y*10, activity] per person at home (0 still, 1 calm, 2 active, 3 walking)
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

HUB = Path(__file__).resolve().parent.parent / "hub"
sys.path.insert(0, str(HUB))

from wifisense.config import load_config  # noqa: E402
from wifisense.engine import Engine  # noqa: E402
from wifisense.protocol import parse_line  # noqa: E402
from wifisense.simulator import Simulator  # noqa: E402

ACTIVITY = {"still": 0, "calm": 1, "active": 2, "walking": 3}
ROOM_CODE = {"empty": "0", "occupied": "1", "still": "2", "motion": "3"}

# Script: two people live normally, one leaves at 9 min, the other at 12 min,
# the house stays empty, then one comes back.
START_S, END_S = 50, 1200
LEAVES = {540.0: (1, 1e9), 720.0: (0, 380.0)}


def main(out: str) -> None:
    cfg = load_config(HUB / "config.example.yaml")
    cfg.path = None
    sim = Simulator(cfg, people=2, seed=3, away_prob=0.0)
    engine = Engine(cfg, persist=False, start_t=0.0)
    node_ids = [n.id for n in cfg.nodes]
    pairs = [(a, b) for i, a in enumerate(node_ids) for b in node_ids[i + 1 :]]
    frames = []
    tick = 0
    while sim.t < END_S:
        for at, (who, away_for) in LEAVES.items():
            if abs(sim.t - at) < 0.25:
                p = sim.people[who]
                p.mode, p.pos, p.room, p.timer = "away", None, None, away_for
        for line in sim.step_lines():
            engine.ingest(parse_line(line), sim.t)
        snap = engine.tick(sim.t)
        tick += 1
        if sim.t < START_S or tick % 2:
            continue
        truth = sim.truth()
        house = {"starting": 0, "occupied": 1, "empty": 2}[snap["house"]["state"]]
        if snap["house"]["warming_up"]:
            house = 0
        rooms, scores, mask = "", [], 0
        for i, r in enumerate(snap["rooms"]):
            if not r["monitored"]:
                code = "9"
            elif r["active"]:
                code = ROOM_CODE["motion"]
            elif r["state"] == "occupied":
                code = ROOM_CODE["still" if r["still"] else "occupied"]
            else:
                code = ROOM_CODE["empty"]
            rooms += code
            scores.append(min(999, round(r["score"] * 10)))
            if truth["rooms"][r["id"]]:
                mask |= 1 << i
        by_key = {(int(lk["a"], 16), int(lk["b"], 16)): lk for lk in snap["links"]}
        links = [
            min(99, round(by_key[tuple(sorted(p))]["activity"] * 10)) if tuple(sorted(p)) in by_key else 0
            for p in pairs
        ]
        people = []
        for p in truth["people"]:
            people += [round(p["x"] * 10), round(p["y"] * 10), ACTIVITY.get(p["activity"], 1)]
        people_est = snap["house"]["people"] if house == 1 else 0
        frames.append([round(sim.t), house, people_est, truth["count"], rooms, scores, mask, links, people])

    Path(out).parent.mkdir(parents=True, exist_ok=True)
    with open(out, "w") as fh:
        fh.write("[\n" + ",\n".join(json.dumps(f, separators=(",", ":")) for f in frames) + "\n]\n")
    print(f"wrote {len(frames)} frames to {out}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "replay.json")
