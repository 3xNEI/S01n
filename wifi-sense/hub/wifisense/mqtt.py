"""Optional MQTT publisher with Home Assistant discovery.

Creates, under one "WiFi Sense" device:
  binary_sensor  <house> occupancy           wifisense/house/occupancy   ON/OFF
  sensor         <house> people (estimate)   wifisense/house/people      integer
  binary_sensor  <room> occupancy            wifisense/room/<id>/occupancy
  binary_sensor  <room> motion               wifisense/room/<id>/motion
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any

from .config import Config

log = logging.getLogger(__name__)


class MqttPublisher:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.m = cfg.mqtt
        self.client = None
        self.connected = False
        self.error: str | None = None
        self._last: dict[str, str] = {}
        self._rooms_announced: set[str] = set()

    @property
    def avail_topic(self) -> str:
        return f"{self.m.topic_prefix}/status"

    def start(self) -> None:
        try:
            import paho.mqtt.client as mqtt
        except ImportError:
            self.error = "paho-mqtt is not installed (pip install paho-mqtt)"
            log.error(self.error)
            return
        client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=f"wifisense-{uuid.uuid4().hex[:8]}",
        )
        if self.m.username:
            client.username_pw_set(self.m.username, self.m.password or None)
        client.will_set(self.avail_topic, "offline", qos=1, retain=True)
        client.on_connect = self._on_connect
        client.on_disconnect = self._on_disconnect
        client.reconnect_delay_set(min_delay=2, max_delay=60)
        try:
            client.connect_async(self.m.host, self.m.port, keepalive=30)
        except (OSError, ValueError) as exc:
            self.error = f"MQTT: {exc}"
            log.error(self.error)
            return
        client.loop_start()
        self.client = client

    def stop(self) -> None:
        if self.client is not None:
            self.client.publish(self.avail_topic, "offline", qos=1, retain=True)
            self.client.loop_stop()
            self.client.disconnect()

    def status(self) -> dict[str, Any]:
        return {"enabled": True, "connected": self.connected, "error": self.error}

    # ------------------------------------------------------------ callbacks --

    def _on_connect(self, client, userdata, flags, reason_code, properties=None):
        if getattr(reason_code, "is_failure", False):
            self.error = f"MQTT connect refused: {reason_code}"
            log.warning(self.error)
            return
        self.connected, self.error = True, None
        log.info("connected to MQTT broker %s:%d", self.m.host, self.m.port)
        client.publish(self.avail_topic, "online", qos=1, retain=True)
        self._rooms_announced.clear()
        self._announce()
        self._last.clear()  # republish every state

    def _on_disconnect(self, client, userdata, flags, reason_code, properties=None):
        self.connected = False

    # ------------------------------------------------------------ discovery --

    def _device(self) -> dict[str, Any]:
        return {
            "identifiers": ["wifisense_hub"],
            "name": f"WiFi Sense {self.cfg.house_name}",
            "manufacturer": "WiFi Sense",
            "model": "ESP32 CSI mesh",
        }

    def _config(self, component: str, object_id: str, payload: dict[str, Any] | None) -> None:
        topic = f"{self.m.discovery_prefix}/{component}/wifisense/{object_id}/config"
        body = "" if payload is None else json.dumps(payload)
        self.client.publish(topic, body, qos=1, retain=True)

    def _announce(self) -> None:
        if self.client is None:
            return
        p = self.m.topic_prefix
        common = {"availability_topic": self.avail_topic, "device": self._device()}
        self._config(
            "binary_sensor",
            "house_occupancy",
            {
                "name": "Occupancy",
                "unique_id": "wifisense_house_occupancy",
                "device_class": "occupancy",
                "state_topic": f"{p}/house/occupancy",
                **common,
            },
        )
        self._config(
            "sensor",
            "house_people",
            {
                "name": "People (estimate)",
                "unique_id": "wifisense_house_people",
                "state_topic": f"{p}/house/people",
                "state_class": "measurement",
                "icon": "mdi:account-group",
                **common,
            },
        )
        current = {r.id for r in self.cfg.rooms}
        for room in self.cfg.rooms:
            for kind, cls in (("occupancy", "occupancy"), ("motion", "motion")):
                self._config(
                    "binary_sensor",
                    f"{room.id}_{kind}",
                    {
                        "name": f"{room.name} {kind}",
                        "unique_id": f"wifisense_{room.id}_{kind}",
                        "device_class": cls,
                        "state_topic": f"{p}/room/{room.id}/{kind}",
                        **common,
                    },
                )
        for gone in self._rooms_announced - current:
            self._config("binary_sensor", f"{gone}_occupancy", None)
            self._config("binary_sensor", f"{gone}_motion", None)
        self._rooms_announced = current

    def layout_changed(self) -> None:
        if self.connected:
            self._announce()
            self._last.clear()

    # --------------------------------------------------------------- states --

    def publish(self, snap: dict[str, Any]) -> None:
        if self.client is None or not self.connected:
            return
        house = snap["house"]
        if house["state"] == "starting":
            return
        p = self.m.topic_prefix
        states = {
            f"{p}/house/occupancy": "ON" if house["state"] == "occupied" else "OFF",
            f"{p}/house/people": str(house["people"]),
        }
        for room in snap["rooms"]:
            states[f"{p}/room/{room['id']}/occupancy"] = "ON" if room["state"] == "occupied" else "OFF"
            states[f"{p}/room/{room['id']}/motion"] = "ON" if room["active"] else "OFF"
        for topic, value in states.items():
            if self._last.get(topic) != value:
                self.client.publish(topic, value, qos=0, retain=True)
                self._last[topic] = value
