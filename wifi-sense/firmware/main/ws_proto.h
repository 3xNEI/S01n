/*
 * WiFi Sense - on-air and serial protocol shared by every node.
 *
 * Every node broadcasts small ESP-NOW "ping" frames.  Each node measures the
 * Channel State Information (CSI) of the pings it hears from its peers and,
 * once per report window, broadcasts a compact REPORT with one entry per peer
 * ("link").  Reports are flooded through the mesh (bounded by a TTL) so they
 * reach the gateway, i.e. whichever node is plugged into the hub over USB.
 *
 * Every node prints each report it originates or hears to its console as one
 * text line:
 *
 *     WS1 <hex of packet bytes><hex of CRC16-CCITT(packet), big endian>\n
 *
 * The hub (hub/wifisense/protocol.py) parses these lines.  KEEP BOTH SIDES IN
 * SYNC: if you change anything here, bump WS_PROTO_VER and update protocol.py.
 *
 * All multi-byte fields are little endian (native for every ESP32 variant).
 */
#pragma once

#include <stdint.h>

#define WS_MAGIC            0x57    /* 'W' */
#define WS_PROTO_VER        1

#define WS_PKT_PING         1
#define WS_PKT_REPORT       2

#define WS_FW_MAJOR         1
#define WS_FW_MINOR         0

/* Amplitude-profile bins per link; each bin averages two adjacent subcarriers. */
#define WS_PROFILE_BINS     26
/* Maximum nodes in one mesh, including this one. */
#define WS_MAX_NODES        16
#define WS_MAX_PEERS        (WS_MAX_NODES - 1)
/* ESP-NOW v1 payload limit. */
#define WS_ESPNOW_MAX       250

/* ws_link_t.flags */
#define WS_LINK_MOTION_OK   0x01    /* motion field is valid (>= 1 consecutive pair) */
#define WS_LINK_CV_OK       0x02    /* cv field is valid (>= 3 frames) */

/* Fixed-point scales used on the wire. */
#define WS_MOTION_SCALE     100000.0f   /* motion = mean(1 - corr) * 1e5 */
#define WS_CV_SCALE         10000.0f    /* cv     = mean coeff. of variation * 1e4 */
#define WS_PROFILE_UNIT     64.0f       /* prof   = normalised amplitude * 64 */

typedef struct __attribute__((packed)) {
    uint8_t  magic;         /* WS_MAGIC */
    uint8_t  ver;           /* WS_PROTO_VER */
    uint8_t  type;          /* WS_PKT_* */
    uint8_t  flags;         /* reserved, 0 */
    uint16_t src;           /* node id of the originator (low 16 bits of its Wi-Fi MAC) */
    uint16_t seq;           /* per-originator sequence number */
} ws_hdr_t;                 /* 8 bytes */

typedef struct __attribute__((packed)) {
    ws_hdr_t h;             /* type = WS_PKT_PING */
    uint32_t uptime_ms;
    uint8_t  fw_major;
    uint8_t  fw_minor;
    uint8_t  n_peers;       /* peers this node currently hears */
    uint8_t  channel;
} ws_ping_t;                /* 16 bytes */

/* One measured link: pings sent by `tx`, received and measured by the report's src. */
typedef struct __attribute__((packed)) {
    uint16_t tx;            /* node id of the transmitter */
    uint8_t  n_frames;      /* CSI frames captured in the window (saturates at 255) */
    int8_t   rssi;          /* mean RSSI, dBm */
    uint8_t  rssi_sd;       /* RSSI standard deviation, 0.1 dB units (saturates) */
    uint8_t  flags;         /* WS_LINK_* */
    uint16_t motion;        /* mean over consecutive frames of (1 - pearson(a_t, a_t-1)), * 1e5 */
    uint16_t cv;            /* mean over subcarriers of temporal std/mean, * 1e4 */
    uint8_t  prof[WS_PROFILE_BINS]; /* mean normalised amplitude per bin; 64 == frame mean */
} ws_link_t;                /* 36 bytes */

typedef struct __attribute__((packed)) {
    ws_hdr_t h;             /* type = WS_PKT_REPORT, src = measuring (receiving) node */
    uint8_t  ttl;           /* remaining relay hops */
    uint8_t  boot;          /* random per boot; (src, boot, seq) de-duplicates floods */
    uint16_t window_ms;     /* length of the measurement window */
    uint32_t uptime_ms;     /* originator uptime at the end of the window */
    uint8_t  n_links;       /* entries in links[] */
    uint8_t  n_peers;       /* peers the originator currently hears (may exceed n_links) */
    ws_link_t links[];
} ws_report_t;              /* 18-byte header + n_links * 36 */

#define WS_REPORT_HDR_LEN   ((int)sizeof(ws_report_t))
#define WS_LINKS_PER_PKT    ((WS_ESPNOW_MAX - WS_REPORT_HDR_LEN) / (int)sizeof(ws_link_t))

_Static_assert(sizeof(ws_hdr_t) == 8, "ws_hdr_t layout");
_Static_assert(sizeof(ws_ping_t) == 16, "ws_ping_t layout");
_Static_assert(sizeof(ws_link_t) == 36, "ws_link_t layout");
_Static_assert(sizeof(ws_report_t) == 18, "ws_report_t layout");
_Static_assert(WS_LINKS_PER_PKT == 6, "links per packet");
