# WiFi Sense node firmware

One ESP-IDF image for every node in the mesh. Requires **ESP-IDF v6.x**
(built and tested against v6.1.1) and an **ESP32** or **ESP32-S3**.

```bash
idf.py set-target esp32          # or esp32s3
idf.py build
idf.py -p PORT flash monitor
```

## What it does

| Task | Job |
|---|---|
| `ws_ping` | Broadcasts a 16-byte ESP-NOW ping `CONFIG_WS_PING_HZ` times a second, with ±20% jitter, at HT20 MCS0. CSI is only captured for OFDM frames, so the default 1 Mbps ESP-NOW rate wouldn't work. |
| Wi-Fi callbacks | `recv_cb` learns peers from their pings and queues reports heard from other nodes. `csi_cb` copies the L-LTF CSI of frames from known peers into a queue; frames from other devices (your router, phones) are dropped. |
| `ws_csi` | Per peer: amplitudes → window statistics (`ws_features.c`). Every `CONFIG_WS_REPORT_MS` it emits a report of up to 6 links per ESP-NOW packet. |
| `ws_out` | De-duplicates reports by (node, boot id, sequence number), prints each one to the console as a `WS1 …` line, and re-broadcasts reports from others while their TTL allows. |

The nodes never join your Wi-Fi network. They sit on a fixed channel in
station mode with promiscuous reception enabled, so CSI is reported for
every frame.

The node ID is the last two bytes of the station MAC address, printed at boot
and every 30 s as `WSB id=xxxx …`.

## Options (`idf.py menuconfig` → WiFi Sense node)

| Option | Default | |
|---|---|---|
| `WS_CHANNEL` | 6 | Must be the same on every node. Prefer a channel your router doesn't use. |
| `WS_PING_HZ` | 50 | Pings per second per node. About 0.1 ms airtime each. |
| `WS_REPORT_MS` | 500 | Measurement window and report interval. |
| `WS_RELAY_HOPS` | 1 | How far reports are re-broadcast towards the gateway. 0 = no relaying. |
| `WS_TX_POWER_QDBM` | 0 | Max TX power in 0.25 dBm (0 = ESP-IDF default). |

`sdkconfig.defaults` enables CSI, a 1 kHz FreeRTOS tick, more Wi-Fi RX
buffers, and a 921600-baud console (a big mesh produces more than 115200
baud can carry). On ESP32-S3 the console is UART-only, because writing to
the native USB port with no PC attached stalls.

## Wire format

See [`main/ws_proto.h`](main/ws_proto.h). The hub's
[`protocol.py`](../hub/wifisense/protocol.py) must match it; bump
`WS_PROTO_VER` on any change.

## Tests

The CSI maths is plain C and runs on a PC:

```bash
cd test
cc -O2 -Wall -Wextra -I../main test_features.c ../main/ws_features.c -lm -o test_features
./test_features
```

The hub's test suite also compiles this and checks its Python twin against it.
