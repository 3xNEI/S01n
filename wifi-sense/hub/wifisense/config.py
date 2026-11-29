"""Hub configuration (YAML).

Everything except `rooms` and `nodes` is optional.  The dashboard's Setup tab
edits rooms and nodes and writes them back with save_layout().
"""

from __future__ import annotations

import copy
import os
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import yaml

from .protocol import node_name, parse_node_id

_ROOM_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


class ConfigError(ValueError):
    pass


@dataclass
class Room:
    id: str
    name: str
    rect: tuple[float, float, float, float] | None = None  # x, y, width, height (metres)
    hold_s: float = 300.0  # stay occupied this long after the last evidence

    @property
    def center(self) -> tuple[float, float] | None:
        if self.rect is None:
            return None
        x, y, w, h = self.rect
        return (x + w / 2, y + h / 2)

    def contains(self, x: float, y: float) -> bool:
        if self.rect is None:
            return False
        rx, ry, rw, rh = self.rect
        return rx <= x <= rx + rw and ry <= y <= ry + rh


@dataclass
class Node:
    id: int
    name: str = ""
    room: str | None = None
    pos: tuple[float, float] | None = None

    @property
    def label(self) -> str:
        return self.name or node_name(self.id)


@dataclass
class DetectionConfig:
    motion_on: float = 4.0  # score that starts "motion" (robust z-score units)
    motion_keep: float = 2.5  # lower score that keeps motion going once started
    presence_on: float = 1.0  # sustained low-level activity that keeps an occupied room occupied
    static_on: float = 5.0  # still-presence score; needs an empty-house calibration
    house_hold_s: float = 900.0  # house stays occupied this long after the last evidence
    empty_after_silence_s: float = 300.0  # no activity at all for this long: house empty (0 = off)
    transfer_hold_s: float = 30.0  # shorter hold when someone seems to walk into another room
    sensitivity_m: float = 1.0  # how far from the node-to-node line motion still registers
    link_timeout_s: float = 5.0  # a link with no data for this long is ignored
    adaptive_window_s: float = 1800.0  # history used for the self-learning noise floor


@dataclass
class SerialConfig:
    port: str = "auto"
    baud: int = 921600


@dataclass
class ServerConfig:
    host: str = "0.0.0.0"
    port: int = 8080
    password: str = ""


@dataclass
class MqttConfig:
    enabled: bool = False
    host: str = "localhost"
    port: int = 1883
    username: str = ""
    password: str = ""
    topic_prefix: str = "wifisense"
    discovery_prefix: str = "homeassistant"


@dataclass
class SimulationConfig:
    people: int = 2
    seed: int = 1
    speed: float = 1.0  # simulated seconds per real second


@dataclass
class Config:
    house_name: str = "Home"
    rooms: list[Room] = field(default_factory=list)
    nodes: list[Node] = field(default_factory=list)
    detection: DetectionConfig = field(default_factory=DetectionConfig)
    serial: SerialConfig = field(default_factory=SerialConfig)
    server: ServerConfig = field(default_factory=ServerConfig)
    mqtt: MqttConfig = field(default_factory=MqttConfig)
    simulation: SimulationConfig = field(default_factory=SimulationConfig)
    data_dir: Path = Path("data")
    path: Path | None = None
    _raw: dict[str, Any] = field(default_factory=dict, repr=False)

    def room(self, room_id: str | None) -> Room | None:
        for room in self.rooms:
            if room.id == room_id:
                return room
        return None

    def node(self, node_id: int) -> Node | None:
        for node in self.nodes:
            if node.id == node_id:
                return node
        return None

    def node_pos(self, node_id: int) -> tuple[float, float] | None:
        """Configured position, else the centre of the node's room, else None."""
        node = self.node(node_id)
        if node is None:
            return None
        if node.pos is not None:
            return node.pos
        room = self.room(node.room)
        return room.center if room else None

    # -------------------------------------------------------------- layout --

    def layout_dict(self) -> dict[str, Any]:
        return {
            "house_name": self.house_name,
            "rooms": [_room_to_dict(r) for r in self.rooms],
            "nodes": [_node_to_dict(n) for n in self.nodes],
        }

    def apply_layout(self, data: dict[str, Any]) -> None:
        """Replace rooms and nodes from a dashboard edit (validates first)."""
        rooms = [_parse_room(r) for r in data.get("rooms", [])]
        nodes = [_parse_node(n) for n in data.get("nodes", [])]
        _validate(rooms, nodes)
        self.rooms = rooms
        self.nodes = nodes
        if "house_name" in data and str(data["house_name"]).strip():
            self.house_name = str(data["house_name"]).strip()[:64]

    def save_layout(self) -> None:
        """Write rooms and nodes back to the YAML file, keeping other settings."""
        if self.path is None:
            return
        raw = copy.deepcopy(self._raw)
        raw.setdefault("house", {})["name"] = self.house_name
        raw["rooms"] = [_room_to_dict(r) for r in self.rooms]
        raw["nodes"] = [_node_to_dict(n) for n in self.nodes]
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        with open(tmp, "w", encoding="utf-8") as fh:
            fh.write("# WiFi Sense hub configuration. Rooms and nodes are also editable in the dashboard.\n")
            yaml.safe_dump(raw, fh, sort_keys=False, allow_unicode=True)
        os.replace(tmp, self.path)
        self._raw = raw


def load_config(path: str | os.PathLike[str] | None) -> Config:
    if path is None:
        cfg = Config()
        cfg.data_dir = Path("data")
        return cfg
    path = Path(path)
    try:
        with open(path, encoding="utf-8") as fh:
            raw = yaml.safe_load(fh) or {}
    except FileNotFoundError as exc:
        raise ConfigError(f"config file not found: {path}") from exc
    except yaml.YAMLError as exc:
        raise ConfigError(f"{path}: invalid YAML: {exc}") from exc
    if not isinstance(raw, dict):
        raise ConfigError(f"{path}: top level must be a mapping")

    cfg = Config(path=path, _raw=raw)
    house = raw.get("house") or {}
    cfg.house_name = str(house.get("name", "Home"))
    cfg.rooms = [_parse_room(r) for r in raw.get("rooms") or []]
    cfg.nodes = [_parse_node(n) for n in raw.get("nodes") or []]
    _validate(cfg.rooms, cfg.nodes)
    cfg.detection = _parse_section(DetectionConfig, raw.get("detection"), "detection")
    cfg.serial = _parse_section(SerialConfig, raw.get("serial"), "serial")
    cfg.server = _parse_section(ServerConfig, raw.get("server"), "server")
    cfg.mqtt = _parse_section(MqttConfig, raw.get("mqtt"), "mqtt")
    cfg.simulation = _parse_section(SimulationConfig, raw.get("simulation"), "simulation")
    data_dir = Path(str(raw.get("data_dir", "data")))
    cfg.data_dir = data_dir if data_dir.is_absolute() else path.parent / data_dir
    return cfg


# ------------------------------------------------------------------ helpers --


def _parse_section(cls, data, name):
    if data is None:
        return cls()
    if not isinstance(data, dict):
        raise ConfigError(f"'{name}' must be a mapping")
    defaults = cls()
    known = asdict(defaults)
    kwargs = {}
    for key, value in data.items():
        if key not in known:
            raise ConfigError(f"unknown setting '{name}.{key}'")
        default = known[key]
        try:
            if isinstance(default, bool):
                kwargs[key] = bool(value)
            elif isinstance(default, int):
                kwargs[key] = int(value)
            elif isinstance(default, float):
                kwargs[key] = float(value)
            else:
                kwargs[key] = "" if value is None else str(value)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"'{name}.{key}' has an invalid value: {value!r}") from exc
    return cls(**kwargs)


def _parse_room(data: Any) -> Room:
    if not isinstance(data, dict) or "id" not in data:
        raise ConfigError(f"each room needs an 'id': {data!r}")
    room_id = str(data["id"]).strip().lower()
    if not _ROOM_ID.match(room_id):
        raise ConfigError(f"room id {room_id!r}: use lower-case letters, digits, '-' or '_'")
    rect = data.get("rect")
    if rect is not None:
        try:
            rect = tuple(float(v) for v in rect)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"room {room_id}: rect must be [x, y, width, height]") from exc
        if len(rect) != 4 or rect[2] <= 0 or rect[3] <= 0:
            raise ConfigError(f"room {room_id}: rect must be [x, y, width, height] with positive size")
    try:
        hold_s = float(data.get("hold_s", 300))
    except (TypeError, ValueError) as exc:
        raise ConfigError(f"room {room_id}: hold_s must be a number") from exc
    return Room(
        id=room_id,
        name=str(data.get("name") or room_id.replace("_", " ").title())[:48],
        rect=rect,
        hold_s=max(5.0, hold_s),
    )


def _parse_node(data: Any) -> Node:
    if not isinstance(data, dict) or "id" not in data:
        raise ConfigError(f"each node needs an 'id': {data!r}")
    raw_id = data["id"]
    if not isinstance(raw_id, str):
        raise ConfigError(f'node id {raw_id!r} must be quoted so YAML keeps it as text, e.g. id: "{raw_id}"')
    try:
        node_id = parse_node_id(raw_id)
    except ValueError as exc:
        raise ConfigError(f'node id {raw_id!r} is not a 4-digit hex id like "a4f2"') from exc
    pos = data.get("pos")
    if pos is not None:
        try:
            pos = tuple(float(v) for v in pos)
        except (TypeError, ValueError) as exc:
            raise ConfigError(f"node {raw_id}: pos must be [x, y]") from exc
        if len(pos) != 2:
            raise ConfigError(f"node {raw_id}: pos must be [x, y]")
    room = data.get("room")
    return Node(
        id=node_id,
        name=str(data.get("name") or "")[:48],
        room=str(room).strip().lower() if room else None,
        pos=pos,
    )


def _validate(rooms: list[Room], nodes: list[Node]) -> None:
    room_ids = [r.id for r in rooms]
    if len(set(room_ids)) != len(room_ids):
        raise ConfigError("room ids must be unique")
    node_ids = [n.id for n in nodes]
    if len(set(node_ids)) != len(node_ids):
        raise ConfigError("node ids must be unique")
    for node in nodes:
        if node.room is not None and node.room not in room_ids:
            raise ConfigError(f"node {node_name(node.id)} refers to unknown room '{node.room}'")


def _room_to_dict(room: Room) -> dict[str, Any]:
    out: dict[str, Any] = {"id": room.id, "name": room.name}
    if room.rect is not None:
        out["rect"] = [round(v, 2) for v in room.rect]
    out["hold_s"] = round(room.hold_s)
    return out


def _node_to_dict(node: Node) -> dict[str, Any]:
    out: dict[str, Any] = {"id": node_name(node.id)}
    if node.name:
        out["name"] = node.name
    if node.room:
        out["room"] = node.room
    if node.pos is not None:
        out["pos"] = [round(v, 2) for v in node.pos]
    return out
