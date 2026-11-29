import numpy as np
import pytest
import yaml

from wifisense.config import ConfigError, load_config
from wifisense.fusion import RoomModel, solve_rooms

from .conftest import EXAMPLE


def test_example_config_loads():
    cfg = load_config(EXAMPLE)
    assert [r.id for r in cfg.rooms] == ["living", "kitchen", "hall", "bedroom", "office"]
    assert cfg.node(0x1A01).room == "living"
    assert cfg.serial.baud == 921600


def write(tmp_path, data):
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(data))
    return path


def test_unquoted_node_id_is_explained(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text("rooms: [{id: a}]\nnodes: [{id: 1234, room: a}]\n")
    with pytest.raises(ConfigError, match="quoted"):
        load_config(path)


@pytest.mark.parametrize(
    "data, message",
    [
        ({"rooms": [{"id": "a"}], "nodes": [{"id": "0001", "room": "b"}]}, "unknown room"),
        ({"rooms": [{"id": "a"}, {"id": "a"}]}, "unique"),
        ({"rooms": [{"id": "Bad Id"}]}, "lower-case"),
        ({"rooms": [{"id": "a", "rect": [0, 0, -1, 2]}]}, "positive"),
        ({"detection": {"nope": 1}}, "unknown setting"),
        ({"nodes": [{"id": "xyz1"}]}, "hex"),
    ],
)
def test_invalid_configs(tmp_path, data, message):
    with pytest.raises(ConfigError, match=message):
        load_config(write(tmp_path, data))


def test_layout_save_round_trip(tmp_path):
    path = write(
        tmp_path, {"house": {"name": "Flat"}, "rooms": [{"id": "a", "name": "A"}], "serial": {"port": "/dev/ttyUSB7"}}
    )
    cfg = load_config(path)
    cfg.apply_layout(
        {
            "house_name": "My flat",
            "rooms": [{"id": "a", "name": "Lounge", "rect": [0, 0, 4, 3], "hold_s": 120}],
            "nodes": [{"id": "00ab", "name": "Shelf", "room": "a", "pos": [1, 1]}],
        }
    )
    cfg.save_layout()
    again = load_config(path)
    assert again.house_name == "My flat"
    assert again.rooms[0].rect == (0, 0, 4, 3)
    assert again.node(0x00AB).pos == (1, 1)
    assert again.serial.port == "/dev/ttyUSB7"  # other settings survive


def test_bad_layout_edit_is_rejected_without_changes(tmp_path):
    cfg = load_config(write(tmp_path, {"rooms": [{"id": "a"}]}))
    with pytest.raises(ConfigError):
        cfg.apply_layout({"rooms": [{"id": "a"}], "nodes": [{"id": "0001", "room": "ghost"}]})
    assert [r.id for r in cfg.rooms] == ["a"] and cfg.nodes == []


def test_room_rows_sum_to_one_and_favour_crossed_rooms():
    cfg = load_config(EXAMPLE)
    model = RoomModel(cfg)
    row = model.row(0x1A01, 0x1A02)  # both nodes in the living room
    assert row.sum() == pytest.approx(1.0)
    assert np.argmax(row) == model.room_ids.index("living")
    row = model.row(0x1A03, 0x1A06)  # kitchen corner to office corner, through the hallway
    assert row[model.room_ids.index("hall")] > 0.15
    assert row[model.room_ids.index("bedroom")] < 0.05


def test_rooms_without_geometry_use_node_rooms():
    cfg = load_config(EXAMPLE)
    for room in cfg.rooms:
        room.rect = None
    for node in cfg.nodes:
        node.pos = None
    row = RoomModel(cfg).row(0x1A01, 0x1A03)
    assert row.tolist() == [0.5, 0.5, 0.0, 0.0, 0.0]


def test_solver_explains_away_shared_links():
    # Three rooms, one node each; links AB, AC, BC each half in two rooms.
    F = np.array([[0.5, 0.5, 0.0], [0.5, 0.0, 0.5], [0.0, 0.5, 0.5]])
    scores = solve_rooms(F, np.array([6.0, 6.0, 0.0]))
    assert scores[0] > 5.0
    assert scores[1] < 0.5 and scores[2] < 0.5
    assert np.all(solve_rooms(F, np.zeros(3)) == 0)
