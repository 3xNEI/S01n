# WiFi Sense

Detect whether people are home, which rooms they're in, and roughly how many
there are, using a mesh of cheap ESP32 boards and no cameras or wearables.

**Website:** [wifi-sense.netlify.app](https://wifi-sense.netlify.app): a replay of a
simulated house through the real engine, plus this documentation at
[/docs](https://wifi-sense.netlify.app/docs/). The hub dashboard's **Docs** button
opens it too.

The boards constantly exchange tiny Wi-Fi packets. Every packet carries
*channel state information* (CSI): how each of 52 radio subcarriers arrived.
A person moving anywhere near the path between two boards changes that pattern.
A small hub program (a Raspberry Pi or any always-on computer) turns those
changes into occupancy and serves a live dashboard to your phone or browser,
optionally publishing to Home Assistant.

```
   ESP32 node ─ ─ ─ ─ ESP32 node        every node pings every other node
       │ ╲          ╱    │              50×/s over ESP-NOW and measures the
       │   ╲      ╱      │              CSI of what it hears
       │     ╲  ╱        │
       │      ╳   person │              each pair of nodes is a "link"; motion
       │     ╱  ╲   ↻    │              near a link disturbs its CSI
       │   ╱      ╲      │
   ESP32 node ─ ─ ─ ─ ESP32 node        2×/s each node reports per-link
       ┊                                features; reports hop through the mesh
   USB ┊ (gateway = whichever                    │
       ┊  node is plugged in)                    ▼
   ┌─────────────────────────────────────────────────────────────┐
   │ hub: link scores → rooms → occupied/empty, people estimate  │
   │      web dashboard :8080  ·  MQTT → Home Assistant          │
   └─────────────────────────────────────────────────────────────┘
```

![Dashboard running on the built-in simulator](docs/dashboard.png)

**Try it before buying anything.** The hub includes a physics-based house
simulator that drives the real detection code:

```bash
cd wifi-sense/hub
python3 -m venv .venv && . .venv/bin/activate
pip install -e ".[mqtt]"
wifisense --simulate          # then open http://localhost:8080
```

The [online replay](https://wifi-sense.netlify.app) shows a 19-minute simulated
session recorded from the real engine: where people really were against what the
hub detected. Its source is in [`docs/visualizer/`](docs/visualizer/).

---

## 1. Hardware

| What | Recommendation | Notes |
|---|---|---|
| Nodes | **ESP32-DevKitC with ESP32-WROOM-32E** (classic ESP32), about $5–8 each | Best-documented CSI support and a single USB port, so there's no confusion over which port to use. The **-32UE** variant takes an external 2.4 GHz antenna, which helps in large or thick-walled homes. **ESP32-S3-DevKitC-1** also works. ESP32-C5/C6 are not supported yet (different CSI format). |
| How many | One per room you want to monitor, **at least 3**; 5–8 for a typical house | More nodes means more links crossing each room and better room-level accuracy. Up to 16 per mesh. |
| Power | Any 5 V USB phone charger and cable per node | Each node draws about 0.5 W. |
| Hub | Raspberry Pi 3/4/5, a mini PC, a NAS, or a laptop that stays on | Linux, macOS or Windows with Python 3.10+. One node plugs into it over USB and acts as the gateway. |

Use a USB cable that carries data (not a charge-only cable) for flashing and
for the gateway.

### Where to put the nodes

The system sees motion best when it happens **between** two nodes.

- Put nodes **0.8–1.5 m high** (a shelf or the top of a cabinet): not on the
  floor, and not behind a TV, fridge, radiator or mirror.
- In each room, place the node away from the door, so links to other rooms
  cross the room.
- Where people sit or lie still (bed, sofa, desk), put a node **within 1–2 m**
  of that spot. Breathing-level detection only works up close.
- Aim for each room being crossed by at least two node-to-node lines. The
  dashboard's floor plan draws the links, so you can check.
- Once you've calibrated, don't move the nodes. If you do, calibrate again.

## 2. Flash the firmware

Every node runs the **same** firmware, with nothing to configure per board.
Each node's ID is derived from its MAC address.

1. Install **ESP-IDF v6.x** (tested with v6.1.1) by following Espressif's
   [getting started guide](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/get-started/),
   or use the ESP-IDF extension for VS Code.
2. Build and flash each board:

   ```bash
   cd wifi-sense/firmware
   idf.py set-target esp32        # esp32s3 for ESP32-S3 boards
   idf.py build
   idf.py -p /dev/ttyUSB0 flash monitor      # COM3 etc. on Windows
   ```

   The monitor prints a line like
   `WSB id=a4f2 fw=1.0 proto=1 ch=6 ...`. Note the **id**; a sticker on the
   board with the id written on it saves guesswork later. Press `Ctrl+]` to
   leave the monitor, then plug in the next board and run the `flash` command
   again.

Optional settings (`idf.py menuconfig` → **WiFi Sense node**): the radio
channel (default 6; pick one your router isn't using: 1, 6 or 11), ping rate,
report interval, relay hops and TX power. All nodes must use the same
settings. See [firmware/README.md](firmware/README.md).

On **ESP32-S3** boards, connect the gateway through the port labelled
**UART** (or COM), not the one labelled USB.

## 3. Run the hub

```bash
cd wifi-sense/hub
python3 -m venv .venv
. .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -e ".[mqtt]"
cp config.example.yaml config.yaml
wifisense                         # finds the gateway's serial port automatically
```

Plug one node into the hub with USB (that node becomes the gateway; it keeps
sensing as well), power the rest from chargers around the house, and open
`http://<hub-address>:8080` on your phone or computer.

Useful options: `wifisense --list-ports`, `--port /dev/ttyUSB0`,
`--record session.rec` (save the raw data), `--replay session.rec`,
`--http-port 8081`. To start the hub automatically on a Raspberry Pi, see
[docs/autostart.md](docs/autostart.md).

## 4. Set it up in the dashboard

1. **Setup tab.** Nodes appear automatically as the gateway hears them. Give
   each a name and a room. Click **Edit floor plan** to drag the rooms into
   your home's shape (sizes in metres) and drag each node to where it really
   is. Then **Save changes**, which writes to `config.yaml`. You can also edit
   `config.yaml` directly; the example explains every field.
2. Give it a minute: for each link the hub learns its normal background
   noise by itself, and detection starts after about 45 seconds.
3. **Calibrate tab → Start calibration.** Leave the house for a few minutes
   while it measures the empty home. This makes detection sharper and enables
   detecting people who are sitting or lying still. Repeat after moving
   furniture or nodes.
4. *(Optional)* **Teach the head count.** With a known number of people at
   home, press that number and let it record for 2 minutes. Do this for at
   least two different numbers (e.g. 1 and 2) and the estimate switches from
   "rooms with simultaneous activity" to a learned model.
5. *(Optional)* **Home Assistant.** Set `mqtt.enabled: true` and your broker
   in `config.yaml`. A "WiFi Sense" device appears through MQTT discovery,
   with house occupancy, a people estimate, and occupancy and motion sensors
   for every room.

Per-room **"Stay occupied"** times matter: after the last sign of someone, a
room stays occupied this long. Use long times where people sit still (bedroom
20 min, office 10 min) and short ones for hallways.

## 5. What to expect

This is motion-based sensing, and it's honest to say where it's strong and
where it's weak.

- **Whole house (occupied/empty):** the most reliable output. In simulation an
  empty house produced no false motion at all, and the house is declared empty
  about 5 minutes after the last sign of life (`empty_after_silence_s`).
- **Per room:** good for rooms where people move around. Weaker at telling
  apart adjacent rooms, and for people sitting perfectly still far from any
  node. In simulated homes with people moving between rooms every minute or
  two, the room state was right about 50–75% of the time (with longer stays
  in rooms, and in real homes with sensible node placement, expect better).
- **People count:** an estimate. Without training it counts rooms with
  simultaneous activity. Training improves it, but don't use it for anything
  safety-related.
- **Pets, fans, robot vacuums and curtains in a draught** cause motion. The
  self-learning noise floor gradually absorbs things that move constantly
  (like a fan), but not a cat.

Everything runs locally: nothing leaves your network unless you enable MQTT
to your own broker.

### Privacy and security

The dashboard reveals when your home is empty. Keep the hub on your home
network, **don't port-forward it** to the internet, and set
`server.password` if others share your Wi-Fi. The mesh's ESP-NOW packets
aren't encrypted. Someone within radio range could in principle inject fake
reports, which could only affect what the dashboard shows.

## 6. Troubleshooting

| Symptom | Fix |
|---|---|
| "No ESP32 found on any serial port" | Check the cable carries data; run `wifisense --list-ports`; pass `--port`. On Linux add yourself to the `dialout` group (`sudo usermod -aG dialout $USER`, then log in again). |
| Connected, but "no reports yet" | Are the other nodes powered? Are all nodes flashed with the same channel? A single node alone has no links to report. |
| Node shows "Heard, reports not reaching gateway" | It's out of the gateway's range. Raise `Report relay hops` in menuconfig on all nodes, or move the gateway more centrally. |
| `protocol version X, hub expects Y` in the log | Firmware and hub are from different versions; reflash the nodes. |
| A room says "No coverage" | No link passes near it. Add a node there or move one. |
| Too many false "motion" events | Raise `detection.motion_on` (e.g. 5–6), and calibrate. |
| Misses people sitting still | Calibrate, move a node closer to where they sit, lengthen the room's "Stay occupied" time. |
| Garbled text in `idf.py monitor` | The console runs at 921600 baud; `idf.py monitor` picks that up automatically, but other serial tools must be set to it. |

## 7. How it works (for the curious)

**On each node** (`firmware/main`), for every peer it hears:

- Each received ping yields 52 subcarrier amplitudes, normalised to their
  mean. That cancels the radio's automatic gain changes.
- Over each 0.5 s window it computes:
  - **motion**: mean of *1 − correlation* between consecutive frames, which
    rises when something moves;
  - **cv**: the per-subcarrier coefficient of variation;
  - a 26-bin average **amplitude profile**;
  - mean RSSI.
- Reports are broadcast over ESP-NOW and flooded through the mesh with a hop
  limit. Every node prints what it hears, so any node can be the gateway.

**On the hub** (`hub/wifisense`):

1. **Per link** (`engine.py`): motion and cv become robust z-scores against
   that link's noise floor. The floor is the larger of the self-learned one
   (lower tail of the last 30 min) and the calibrated one. After calibration,
   the change of the amplitude profile from the empty-house profile becomes a
   *still-presence* score.
2. **Rooms** (`fusion.py`): each link is sensitive in an ellipse around the
   line between its nodes. From the floor plan the hub computes how much of
   each link's ellipse lies in each room. It then solves for room activity
   with non-negative least squares, so an active link shared by two rooms is
   attributed to the room that other links also point to.
3. **States**: a room becomes occupied on sustained motion (or still
   presence). It stays occupied while there's motion, breathing-level
   activity or still presence, plus its hold time. If motion appears in
   another room right after this one went quiet and this room then shows no
   sign of life, someone walked out, and it's released after
   `transfer_hold_s`. The house is occupied while any room is, until
   `house_hold_s` after the last evidence, or sooner after
   `empty_after_silence_s` of complete silence.

The wire protocol is documented in
[`firmware/main/ws_proto.h`](firmware/main/ws_proto.h) and mirrored in
[`hub/wifisense/protocol.py`](hub/wifisense/protocol.py).

## 8. Development

```bash
cd wifi-sense/hub && pip install -e ".[dev]" && pytest      # hub tests (~1 min)
cd wifi-sense/firmware/test && cc -O2 -I../main test_features.c ../main/ws_features.c -lm -o test_features && ./test_features
```

The website (replay plus these docs rendered from the Markdown files) is built
with `pip install markdown && python tools/build_site.py` into `site/`; Netlify
runs the same command from `netlify.toml`. Regenerate the replay's data with
`python tools/export_replay.py docs/visualizer/replay.json`.

The hub tests include a cross-check that compiles the firmware's C feature
code and verifies the Python reference implementation (used by the
simulator) matches it bit for bit after quantisation. The simulator models
line-of-sight, wall loss, static reflections and a scattered path from each
person, then quantises to int8 CSI as the ESP32 does.

Project layout:

```
wifi-sense/
├── firmware/            ESP-IDF project (C), one image for all nodes
│   ├── main/            main.c (radio, mesh, tasks), ws_features.c (CSI maths), ws_proto.h
│   └── test/            host-side tests of the CSI maths
├── hub/                 Python package `wifisense`
│   ├── wifisense/       engine, fusion, simulator, serial/replay sources, web server, MQTT
│   │   └── static/      dashboard (plain HTML/CSS/JS, no build step)
│   ├── tests/
│   └── config.example.yaml
├── docs/                guides, the replay page (visualizer/) and the docs site style (site/)
├── tools/               export_replay.py (replay data), build_site.py (website)
└── netlify.toml         website build for Netlify (base directory: wifi-sense)
```
