"""Engine behaviour on simulated houses (the simulator runs the firmware's maths)."""

import json

import numpy as np
import pytest

from wifisense.engine import Engine
from wifisense.protocol import parse_line
from wifisense.simulator import Simulator


def run(engine, sim, seconds, on_tick=None):
    end = sim.t + seconds
    snap = None
    while sim.t < end:
        for line in sim.step_lines():
            engine.ingest(parse_line(line), sim.t)
        snap = engine.tick(sim.t)
        if on_tick:
            on_tick(snap, sim.truth())
    return snap


def test_empty_house_stays_empty(cfg):
    sim = Simulator(cfg, people=0, seed=2)
    engine = Engine(cfg, persist=False, start_t=0.0)
    seen = []
    snap = run(engine, sim, 240, lambda s, t: seen.append(s["house"]["state"]))
    assert snap["house"]["warming_up"] is False
    assert "occupied" not in seen
    assert all(r["state"] == "empty" for r in snap["rooms"])
    assert snap["house"]["people"] == 0
    assert len(snap["links"]) == 15 and all(link["live"] for link in snap["links"])
    assert all(n["online"] for n in snap["nodes"])


def test_moving_person_is_found(cfg):
    sim = Simulator(cfg, people=1, seed=4, away_prob=0.0)
    engine = Engine(cfg, persist=False, start_t=0.0)
    hits, total = [], 0

    def check(snap, truth):
        nonlocal total
        if snap["house"]["warming_up"]:
            return
        assert snap["house"]["state"] == "occupied"
        person = truth["people"][0]
        if person["activity"] in ("walking", "active") and person["room"]:
            total += 1
            room = next(r for r in snap["rooms"] if r["id"] == person["room"])
            hits.append(room["state"] == "occupied")

    run(engine, sim, 420, check)
    assert total > 50
    assert np.mean(hits) > 0.8


def test_house_empties_after_everyone_leaves(cfg):
    sim = Simulator(cfg, people=1, seed=4, away_prob=0.0)
    engine = Engine(cfg, persist=False, start_t=0.0)
    run(engine, sim, 120)
    person = sim.people[0]
    person.mode, person.pos, person.room, person.timer = "away", None, None, 1e9
    snap = run(engine, sim, cfg.detection.empty_after_silence_s + 60)
    assert snap["house"]["state"] == "empty"
    assert all(r["state"] == "empty" for r in snap["rooms"])
    kinds = [e["text"] for e in snap["events"]]
    assert "House is empty" in kinds


def test_calibration_is_saved_and_reloaded(cfg):
    sim = Simulator(cfg, people=0, seed=5)
    engine = Engine(cfg, persist=True, start_t=0.0)
    run(engine, sim, 50)
    engine.start_calibration(sim.t, delay_s=5, duration_s=40)
    snap = run(engine, sim, 60)
    assert snap["calibration"]["state"] == "idle"
    assert snap["calibration"]["links"] == 15
    saved = json.loads((cfg.data_dir / "calibration.json").read_text())
    assert len(saved["links"]) == 15

    fresh = Engine(cfg, persist=True, start_t=sim.t)
    assert sum(1 for link in fresh.links.values() if link.cal) == 15
    texts = [e["text"] for e in snap["events"]]
    assert any("Calibration finished" in t for t in texts)


def test_still_person_detected_after_calibration(cfg):
    sim = Simulator(cfg, people=1, seed=8, away_prob=0.0)
    person = sim.people[0]
    person.mode, person.pos, person.room, person.timer = "away", None, None, 1e9
    engine = Engine(cfg, persist=False, start_t=0.0)
    run(engine, sim, 50)
    engine.start_calibration(sim.t, delay_s=0, duration_s=60)
    run(engine, sim, 70)
    assert engine.calibrated_at is not None

    # Someone comes in and sits perfectly still in the bedroom, close to its node.
    bedroom = cfg.room("bedroom")
    person.mode, person.room = "stay", "bedroom"
    person.pos = np.array([bedroom.rect[0] + 1.2, bedroom.rect[1] + 2.6])
    person.activity, person.timer, person.fidget_t = "still", 1e9, 1e9
    snap = run(engine, sim, 60)
    bed = next(r for r in snap["rooms"] if r["id"] == "bedroom")
    assert bed["static"] > cfg.detection.static_on
    assert snap["house"]["state"] == "occupied"


def test_head_count_training(cfg):
    engine = Engine(cfg, persist=True, start_t=0.0)
    for people, seed in ((1, 11), (3, 12)):
        sim = Simulator(cfg, people=people, seed=seed, away_prob=0.0, start_t=engine.start_t)
        run(engine, sim, 50)
        engine.start_training(sim.t, count=people, duration_s=60)
        snap = run(engine, sim, 65)
        assert snap["training"]["recording"] is None
    samples = snap["training"]["samples"]
    assert set(samples) == {"1", "3"} and all(115 <= n <= 121 for n in samples.values())
    assert snap["training"]["ready"] is True
    assert snap["house"]["people_method"] == "learned"
    assert (cfg.data_dir / "count_training.json").exists()
    engine.clear_training(sim.t)
    assert engine.count_model.counts() == {}


def test_reports_from_unknown_nodes_are_listed(cfg):
    sim = Simulator(cfg, people=0, seed=3)
    cfg.nodes = [n for n in cfg.nodes if n.id != 0x1A06]
    engine = Engine(cfg, persist=False, start_t=0.0)
    snap = run(engine, sim, 5)
    new = [n for n in snap["nodes"] if not n["configured"]]
    assert [n["id"] for n in new] == ["1a06"]
    assert new[0]["online"]


@pytest.mark.parametrize("bad", ["WS1 00", "WS1 " + "ab" * 30, "garbage"])
def test_garbage_lines_do_not_break_the_engine(cfg, bad):
    from wifisense.app import Hub

    hub = Hub(cfg)
    hub.on_line(bad, 0.0)
    assert hub.engine.stats["reports"] == 0


def drive_rooms(engine, t, seconds, scores):
    """Feed fixed per-room scores straight into the room state machines."""
    ids = engine.model.room_ids
    vec = np.array([scores.get(rid, 0.0) for rid in ids])
    for _ in range(int(seconds / engine.tick_s)):
        t += engine.tick_s
        engine._update_rooms(t, vec, np.zeros(len(ids)), np.ones(len(ids)), True, False)
    return t


def test_walking_out_releases_the_room_quickly(cfg):
    engine = Engine(cfg, persist=False, start_t=0.0)
    t = drive_rooms(engine, 0.0, 20, {"office": 8.0})  # someone moving in the office
    t = drive_rooms(engine, t, 4, {"hall": 8.0})  # ...walks into the hallway
    t = drive_rooms(engine, t, cfg.detection.transfer_hold_s + 5, {})
    office = engine.room_states["office"]
    assert office.occupied is False  # well before its 10-minute hold


def test_people_who_stay_behind_are_not_evicted(cfg):
    # Regression: two people sat quietly in the office; motion elsewhere made the
    # transfer rule release the office although it still showed signs of life.
    engine = Engine(cfg, persist=False, start_t=0.0)
    t = drive_rooms(engine, 0.0, 20, {"office": 8.0})
    t = drive_rooms(engine, t, 4, {"hall": 8.0, "office": 1.5})
    t = drive_rooms(engine, t, cfg.detection.transfer_hold_s + 30, {"office": 1.5})
    assert engine.room_states["office"].occupied is True
