/*
 * WiFi Sense node firmware.
 *
 * The same image runs on every node; there is no per-node configuration.
 *  - ping task:    broadcasts an ESP-NOW ping CONFIG_WS_PING_HZ times a second.
 *  - Wi-Fi task:   (ESP-IDF's) calls csi_cb for each frame received from a known
 *                  peer, and recv_cb for each ESP-NOW packet.
 *  - csi task:     turns raw CSI into per-link window statistics and emits a
 *                  REPORT every CONFIG_WS_REPORT_MS.
 *  - output task:  de-duplicates reports (own and heard), prints them to the
 *                  console for the hub, and floods them onward while TTL > 0.
 *
 * Whichever node is plugged into the hub over USB acts as the gateway.
 */
#include <inttypes.h>
#include <stdio.h>
#include <string.h>

#include "esp_event.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_now.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "nvs_flash.h"
#include "sdkconfig.h"

#include "ws_features.h"
#include "ws_proto.h"

#if CONFIG_SOC_WIFI_HE_SUPPORT
#error "Wi-Fi 6 targets (ESP32-C5/C6/C61) use a different CSI format and are not supported yet. Use ESP32 or ESP32-S3."
#endif

static const char *TAG = "wifisense";

#define PING_PERIOD_MS      (1000 / CONFIG_WS_PING_HZ)
/* Consecutive frames further apart than this don't count as a motion pair. */
#define MAX_PAIR_GAP_MS     (3 * PING_PERIOD_MS + 20)
/* Forget a peer we haven't heard for this long, freeing its slot. */
#define PEER_EXPIRE_MS      60000
/* With no links to report, still send an empty report this often (heartbeat). */
#define HEARTBEAT_MS        2000
#define BOOT_LINE_MS        30000
#define CSI_QUEUE_LEN       64
#define OUT_QUEUE_LEN       24
#define SEEN_CACHE_LEN      96

static const uint8_t BCAST[ESP_NOW_ETH_ALEN] = {0xff, 0xff, 0xff, 0xff, 0xff, 0xff};

typedef struct {
    uint8_t  mac[6];
    uint16_t id;
    uint16_t gen;
    uint32_t last_seen_ms;
    bool     used;
} peer_slot_t;

typedef struct {
    uint8_t  slot;
    uint8_t  fwi;           /* first_word_invalid */
    int8_t   rssi;
    uint16_t gen;
    uint32_t t_ms;
    int8_t   buf[WS_CSI_LLTF_BYTES];
} csi_item_t;

typedef struct {
    uint8_t  len;
    bool     local;         /* originated by this node */
    uint8_t  data[WS_ESPNOW_MAX];
} out_item_t;

typedef struct {
    uint16_t src;
    uint16_t seq;
    uint8_t  boot;
    bool     used;
} seen_t;

static uint16_t s_my_id;
static uint8_t s_boot;
static peer_slot_t s_peers[WS_MAX_PEERS];
static portMUX_TYPE s_peer_mux = portMUX_INITIALIZER_UNLOCKED;
static QueueHandle_t s_csi_q;
static QueueHandle_t s_out_q;
static volatile uint32_t s_csi_dropped;
static volatile uint32_t s_out_dropped;

static inline uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

static inline uint16_t id_from_mac(const uint8_t mac[6])
{
    return (uint16_t)((mac[4] << 8) | mac[5]);
}

/* ---------------------------------------------------------------- peers -- */

/* Wi-Fi task. Returns the slot of a known peer, or -1. */
static int peer_lookup(const uint8_t mac[6], uint16_t *gen)
{
    int found = -1;
    portENTER_CRITICAL(&s_peer_mux);
    for (int i = 0; i < WS_MAX_PEERS; i++) {
        if (s_peers[i].used && memcmp(s_peers[i].mac, mac, 6) == 0) {
            found = i;
            *gen = s_peers[i].gen;
            break;
        }
    }
    portEXIT_CRITICAL(&s_peer_mux);
    return found;
}

/* Wi-Fi task. Record that a ping from this peer was heard. */
static void peer_seen(const uint8_t mac[6], uint16_t id)
{
    const uint32_t now = now_ms();
    int free_slot = -1;
    portENTER_CRITICAL(&s_peer_mux);
    for (int i = 0; i < WS_MAX_PEERS; i++) {
        if (s_peers[i].used && memcmp(s_peers[i].mac, mac, 6) == 0) {
            s_peers[i].last_seen_ms = now;
            portEXIT_CRITICAL(&s_peer_mux);
            return;
        }
        if (free_slot < 0 && (!s_peers[i].used ||
                              (uint32_t)(now - s_peers[i].last_seen_ms) > PEER_EXPIRE_MS)) {
            free_slot = i;
        }
    }
    if (free_slot >= 0) {
        peer_slot_t *p = &s_peers[free_slot];
        memcpy(p->mac, mac, 6);
        p->id = id;
        p->gen++;
        p->last_seen_ms = now;
        p->used = true;
    }
    portEXIT_CRITICAL(&s_peer_mux);
}

static int peer_count(void)
{
    const uint32_t now = now_ms();
    int n = 0;
    portENTER_CRITICAL(&s_peer_mux);
    for (int i = 0; i < WS_MAX_PEERS; i++) {
        if (s_peers[i].used && (uint32_t)(now - s_peers[i].last_seen_ms) <= PEER_EXPIRE_MS) {
            n++;
        }
    }
    portEXIT_CRITICAL(&s_peer_mux);
    return n;
}

/* ------------------------------------------------------------ callbacks -- */

static void csi_cb(void *ctx, wifi_csi_info_t *info)
{
    (void)ctx;
    if (info == NULL || info->buf == NULL || info->len < WS_CSI_LLTF_BYTES) {
        return;
    }
    uint16_t gen = 0;
    const int slot = peer_lookup(info->mac, &gen);
    if (slot < 0) {
        return; /* not one of our nodes (e.g. the home router or a phone) */
    }
    csi_item_t item = {
        .slot = (uint8_t)slot,
        .fwi = info->first_word_invalid ? 1 : 0,
        .rssi = (int8_t)info->rx_ctrl.rssi,
        .gen = gen,
        .t_ms = now_ms(),
    };
    memcpy(item.buf, info->buf, WS_CSI_LLTF_BYTES);
    if (xQueueSend(s_csi_q, &item, 0) != pdTRUE) {
        s_csi_dropped++;
    }
}

static void recv_cb(const esp_now_recv_info_t *info, const uint8_t *data, int len)
{
    if (info == NULL || data == NULL || len < (int)sizeof(ws_hdr_t) || len > WS_ESPNOW_MAX) {
        return;
    }
    const ws_hdr_t *h = (const ws_hdr_t *)data;
    if (h->magic != WS_MAGIC || h->ver != WS_PROTO_VER) {
        return;
    }
    if (h->type == WS_PKT_PING && len >= (int)sizeof(ws_ping_t)) {
        /* Trust the MAC, not the payload, for the id. */
        peer_seen(info->src_addr, id_from_mac(info->src_addr));
    } else if (h->type == WS_PKT_REPORT && len >= WS_REPORT_HDR_LEN) {
        const ws_report_t *r = (const ws_report_t *)data;
        if (len != WS_REPORT_HDR_LEN + r->n_links * (int)sizeof(ws_link_t) ||
            r->n_links > WS_LINKS_PER_PKT || h->src == s_my_id) {
            return;
        }
        out_item_t item = {.len = (uint8_t)len, .local = false};
        memcpy(item.data, data, len);
        if (xQueueSend(s_out_q, &item, 0) != pdTRUE) {
            s_out_dropped++;
        }
    }
}

/* ---------------------------------------------------------------- tasks -- */

static void ping_task(void *arg)
{
    (void)arg;
    ws_ping_t ping = {
        .h = {.magic = WS_MAGIC, .ver = WS_PROTO_VER, .type = WS_PKT_PING, .src = s_my_id},
        .fw_major = WS_FW_MAJOR,
        .fw_minor = WS_FW_MINOR,
        .channel = CONFIG_WS_CHANNEL,
    };
    while (true) {
        ping.h.seq++;
        ping.uptime_ms = now_ms();
        ping.n_peers = (uint8_t)peer_count();
        esp_err_t err = esp_now_send(BCAST, (const uint8_t *)&ping, sizeof(ping));
        if (err != ESP_OK && err != ESP_ERR_ESPNOW_NO_MEM) {
            ESP_LOGW(TAG, "ping send failed: %s", esp_err_to_name(err));
        }
        /* +-20% jitter so nodes don't stay phase-locked and collide repeatedly. */
        const uint32_t jitter = esp_random() % (PING_PERIOD_MS * 2 / 5 + 1);
        const uint32_t delay = PING_PERIOD_MS - PING_PERIOD_MS / 5 + jitter;
        vTaskDelay(pdMS_TO_TICKS(delay > 0 ? delay : 1));
    }
}

static ws_link_acc_t s_acc[WS_MAX_PEERS];

static void queue_report(uint8_t *pkt, int n_links, uint16_t *seq, int n_peers, uint32_t window_ms)
{
    ws_report_t *r = (ws_report_t *)pkt;
    r->h = (ws_hdr_t){.magic = WS_MAGIC, .ver = WS_PROTO_VER, .type = WS_PKT_REPORT,
                      .src = s_my_id, .seq = ++(*seq)};
    r->ttl = CONFIG_WS_RELAY_HOPS;
    r->boot = s_boot;
    r->window_ms = (uint16_t)window_ms;
    r->uptime_ms = now_ms();
    r->n_links = (uint8_t)n_links;
    r->n_peers = (uint8_t)n_peers;

    out_item_t item = {.len = (uint8_t)(WS_REPORT_HDR_LEN + n_links * sizeof(ws_link_t)), .local = true};
    memcpy(item.data, pkt, item.len);
    if (xQueueSend(s_out_q, &item, pdMS_TO_TICKS(20)) != pdTRUE) {
        s_out_dropped++;
    }
}

static void emit_reports(uint16_t *seq, uint32_t window_ms, uint32_t *last_sent_ms)
{
    uint8_t pkt[WS_ESPNOW_MAX];
    ws_report_t *r = (ws_report_t *)pkt;
    int n = 0;
    int total = 0;
    const int n_peers = peer_count();

    for (int i = 0; i < WS_MAX_PEERS; i++) {
        if (ws_acc_emit(&s_acc[i], &r->links[n])) {
            n++;
            total++;
            if (n == WS_LINKS_PER_PKT) {
                queue_report(pkt, n, seq, n_peers, window_ms);
                n = 0;
            }
        }
    }
    const uint32_t now = now_ms();
    if (n > 0 || (total == 0 && (uint32_t)(now - *last_sent_ms) >= HEARTBEAT_MS)) {
        queue_report(pkt, n, seq, n_peers, window_ms);
    }
    if (n > 0 || total > 0 || (uint32_t)(now - *last_sent_ms) >= HEARTBEAT_MS) {
        *last_sent_ms = now;
    }
}

static void csi_task(void *arg)
{
    (void)arg;
    uint16_t seq = 0;
    uint32_t last_sent = 0;
    uint32_t window_start = now_ms();
    uint32_t next_report = window_start + CONFIG_WS_REPORT_MS;
    csi_item_t item;
    float amp[WS_N_SC];

    while (true) {
        const int32_t wait = (int32_t)(next_report - now_ms());
        if (xQueueReceive(s_csi_q, &item, pdMS_TO_TICKS(wait > 0 ? wait : 0)) == pdTRUE) {
            ws_link_acc_t *a = &s_acc[item.slot];
            if (a->gen != item.gen || a->tx == 0) {
                /* Slot (re)assigned to a different peer since we last saw it. */
                uint16_t id;
                portENTER_CRITICAL(&s_peer_mux);
                id = s_peers[item.slot].id;
                portEXIT_CRITICAL(&s_peer_mux);
                ws_acc_init(a, id, item.gen);
            }
            if (ws_csi_amplitude(item.buf, item.fwi, amp)) {
                ws_acc_add(a, amp, item.rssi, item.t_ms, MAX_PAIR_GAP_MS);
            }
        }

        const uint32_t now = now_ms();
        if ((int32_t)(now - next_report) >= 0) {
            emit_reports(&seq, now - window_start, &last_sent);
            window_start = now;
            next_report += CONFIG_WS_REPORT_MS;
            if ((int32_t)(now - next_report) >= 0) {
                next_report = now + CONFIG_WS_REPORT_MS; /* fell behind; resync */
            }
        }
    }
}

static bool seen_check_add(seen_t *cache, int *pos, uint16_t src, uint8_t boot, uint16_t seq)
{
    for (int i = 0; i < SEEN_CACHE_LEN; i++) {
        if (cache[i].used && cache[i].src == src && cache[i].seq == seq && cache[i].boot == boot) {
            return true;
        }
    }
    cache[*pos] = (seen_t){.src = src, .seq = seq, .boot = boot, .used = true};
    *pos = (*pos + 1) % SEEN_CACHE_LEN;
    return false;
}

static void print_packet(const uint8_t *data, size_t len)
{
    static char line[4 + 2 * (WS_ESPNOW_MAX + 2) + 2];
    const uint16_t crc = ws_crc16(data, len);
    const uint8_t crc_be[2] = {(uint8_t)(crc >> 8), (uint8_t)(crc & 0xFF)};
    size_t p = 0;
    memcpy(line, "WS1 ", 4);
    p += 4;
    p += ws_hex(data, len, line + p);
    p += ws_hex(crc_be, 2, line + p);
    line[p++] = '\n';
    fwrite(line, 1, p, stdout);
    fflush(stdout);
}

static void print_boot_line(void)
{
    printf("WSB id=%04x fw=%d.%d proto=%d ch=%d ping_hz=%d report_ms=%d hops=%d target=%s\n",
           s_my_id, WS_FW_MAJOR, WS_FW_MINOR, WS_PROTO_VER, CONFIG_WS_CHANNEL,
           CONFIG_WS_PING_HZ, CONFIG_WS_REPORT_MS, CONFIG_WS_RELAY_HOPS, CONFIG_IDF_TARGET);
    fflush(stdout);
}

static void output_task(void *arg)
{
    (void)arg;
    static seen_t seen[SEEN_CACHE_LEN];
    int seen_pos = 0;
    out_item_t item;
    uint32_t last_boot_line = now_ms();
    uint32_t last_stats = now_ms();

    while (true) {
        if (xQueueReceive(s_out_q, &item, pdMS_TO_TICKS(1000)) == pdTRUE) {
            ws_report_t *r = (ws_report_t *)item.data;
            if (!seen_check_add(seen, &seen_pos, r->h.src, r->boot, r->h.seq)) {
                print_packet(item.data, item.len);
                /* Own reports go out once; heard reports are relayed while TTL lasts. */
                bool send = item.local;
                if (!item.local && r->ttl > 0) {
                    r->ttl--;
                    send = true;
                }
                if (send) {
                    esp_err_t err = esp_now_send(BCAST, item.data, item.len);
                    if (err != ESP_OK && err != ESP_ERR_ESPNOW_NO_MEM) {
                        ESP_LOGW(TAG, "report send failed: %s", esp_err_to_name(err));
                    }
                }
            }
        }

        const uint32_t now = now_ms();
        if ((uint32_t)(now - last_boot_line) >= BOOT_LINE_MS) {
            print_boot_line();
            last_boot_line = now;
        }
        if ((uint32_t)(now - last_stats) >= 60000) {
            if (s_csi_dropped || s_out_dropped) {
                ESP_LOGW(TAG, "dropped: csi=%" PRIu32 " out=%" PRIu32, s_csi_dropped, s_out_dropped);
                s_csi_dropped = 0;
                s_out_dropped = 0;
            }
            last_stats = now;
        }
    }
}

/* ---------------------------------------------------------------- setup -- */

static void radio_init(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_ERROR_CHECK(nvs_flash_erase());
        err = nvs_flash_init();
    }
    ESP_ERROR_CHECK(err);

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_bandwidth(WIFI_IF_STA, WIFI_BW20));
    ESP_ERROR_CHECK(esp_wifi_start());
    /* Power save would make us miss most peer frames. */
    ESP_ERROR_CHECK(esp_wifi_set_ps(WIFI_PS_NONE));
    ESP_ERROR_CHECK(esp_wifi_set_promiscuous(true));
    ESP_ERROR_CHECK(esp_wifi_set_channel(CONFIG_WS_CHANNEL, WIFI_SECOND_CHAN_NONE));

    wifi_csi_config_t csi = {
        .lltf_en = true,
        .htltf_en = false,
        .stbc_htltf2_en = false,
        .ltf_merge_en = false,
        .channel_filter_en = false,
        .manu_scale = false,
        .shift = 0,
        .dump_ack_en = false,
    };
    ESP_ERROR_CHECK(esp_wifi_set_csi_config(&csi));
    ESP_ERROR_CHECK(esp_wifi_set_csi_rx_cb(csi_cb, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_csi(true));

    ESP_ERROR_CHECK(esp_now_init());
    ESP_ERROR_CHECK(esp_now_register_recv_cb(recv_cb));
    esp_now_peer_info_t peer = {
        .channel = 0, /* current channel */
        .ifidx = WIFI_IF_STA,
        .encrypt = false,
    };
    memcpy(peer.peer_addr, BCAST, ESP_NOW_ETH_ALEN);
    ESP_ERROR_CHECK(esp_now_add_peer(&peer));

    /* CSI is only captured for OFDM frames; ESP-NOW defaults to 1 Mbps DSSS. */
    esp_now_rate_config_t rate = {
        .phymode = WIFI_PHY_MODE_HT20,
        .rate = WIFI_PHY_RATE_MCS0_LGI,
        .ersu = false,
        .dcm = false,
    };
    ESP_ERROR_CHECK(esp_now_set_peer_rate_config(BCAST, &rate));

#if CONFIG_WS_TX_POWER_QDBM > 0
    ESP_ERROR_CHECK(esp_wifi_set_max_tx_power(CONFIG_WS_TX_POWER_QDBM));
#endif
}

void app_main(void)
{
    radio_init();

    uint8_t mac[6];
    ESP_ERROR_CHECK(esp_read_mac(mac, ESP_MAC_WIFI_STA));
    s_my_id = id_from_mac(mac);
    s_boot = (uint8_t)(esp_random() & 0xFF);

    ESP_LOGI(TAG, "node %04x (" MACSTR ") on channel %d, ping %d Hz, report %d ms, relay hops %d",
             s_my_id, MAC2STR(mac), CONFIG_WS_CHANNEL, CONFIG_WS_PING_HZ,
             CONFIG_WS_REPORT_MS, CONFIG_WS_RELAY_HOPS);
    print_boot_line();

    s_csi_q = xQueueCreate(CSI_QUEUE_LEN, sizeof(csi_item_t));
    s_out_q = xQueueCreate(OUT_QUEUE_LEN, sizeof(out_item_t));
    configASSERT(s_csi_q && s_out_q);

    xTaskCreate(csi_task, "ws_csi", 4096, NULL, 5, NULL);
    xTaskCreate(output_task, "ws_out", 4096, NULL, 4, NULL);
    xTaskCreate(ping_task, "ws_ping", 3072, NULL, 6, NULL);
}
