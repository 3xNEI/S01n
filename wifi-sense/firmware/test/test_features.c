/*
 * Host-side tests for ws_features.c (no ESP32 needed).
 *
 *   cc -O2 -Wall -Wextra -I../main test_features.c ../main/ws_features.c -lm -o test_features
 *   ./test_features            run self-tests
 *   ./test_features --stream   feature extractor driven by stdin (used by the hub's
 *                              Python tests to check that both implementations agree):
 *       F <t_ms> <rssi> <first_word_invalid> <256 hex chars of L-LTF CSI>
 *       E                      -> prints "L <72 hex chars>" or "L none"
 */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ws_features.h"

static int failures;

#define CHECK(cond)                                                     \
    do {                                                                \
        if (!(cond)) {                                                  \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
            failures++;                                                 \
        }                                                               \
    } while (0)

static uint32_t rng_state = 12345;
static float frand(void)
{
    rng_state = rng_state * 1664525u + 1013904223u;
    return (float)(rng_state >> 8) / 16777216.0f;
}

/* Fill an L-LTF buffer from per-subcarrier complex values (index = buffer slot). */
static void make_frame(int8_t buf[WS_CSI_LLTF_BYTES], float scale, float noise, float phase_shift)
{
    memset(buf, 0, WS_CSI_LLTF_BYTES);
    for (int slot = 0; slot < 64; slot++) {
        const int sc = slot < 32 ? slot : slot - 64;
        if (sc == 0 || sc < -26 || sc > 26) {
            continue;
        }
        /* Two-path channel: fixed path plus one whose delay moves with phase_shift. */
        const float re = 1.0f + 0.6f * cosf(0.35f * sc + phase_shift);
        const float im = 0.6f * sinf(0.35f * sc + phase_shift);
        float vr = scale * re + noise * (frand() - 0.5f);
        float vi = scale * im + noise * (frand() - 0.5f);
        vr = vr > 127 ? 127 : (vr < -128 ? -128 : vr);
        vi = vi > 127 ? 127 : (vi < -128 ? -128 : vi);
        buf[2 * slot] = (int8_t)lroundf(vi);
        buf[2 * slot + 1] = (int8_t)lroundf(vr);
    }
}

static void test_crc(void)
{
    const uint8_t v[] = "123456789";
    CHECK(ws_crc16(v, 9) == 0x29B1);
    char hex[7];
    const uint8_t b[] = {0x00, 0xab, 0x7f};
    CHECK(ws_hex(b, 3, hex) == 6 && strcmp(hex, "00ab7f") == 0);
}

static void test_amplitude_order_and_norm(void)
{
    int8_t buf[WS_CSI_LLTF_BYTES] = {0};
    /* Encode the subcarrier number into the real part so we can check ordering. */
    for (int slot = 0; slot < 64; slot++) {
        const int sc = slot < 32 ? slot : slot - 64;
        buf[2 * slot + 1] = (int8_t)(sc + 40);
    }
    float amp[WS_N_SC];
    CHECK(ws_csi_amplitude(buf, false, amp));
    float mean = 0;
    for (int k = 0; k < WS_N_SC; k++) {
        mean += amp[k];
    }
    mean /= WS_N_SC;
    CHECK(fabsf(mean - 1.0f) < 1e-5f);
    /* amp[] runs from subcarrier -26 to +26, so it must be strictly increasing here. */
    for (int k = 1; k < WS_N_SC; k++) {
        CHECK(amp[k] > amp[k - 1]);
    }
    /* first_word_invalid replaces subcarrier +1 with +2. */
    float amp2[WS_N_SC];
    CHECK(ws_csi_amplitude(buf, true, amp2));

    int8_t zero[WS_CSI_LLTF_BYTES] = {0};
    CHECK(!ws_csi_amplitude(zero, false, amp));
}

static void test_static_vs_moving(void)
{
    ws_link_acc_t acc;
    ws_link_t out;
    int8_t buf[WS_CSI_LLTF_BYTES];
    float amp[WS_N_SC];

    /* Static channel, AGC changing the scale: motion and cv must stay tiny. */
    ws_acc_init(&acc, 0x1234, 1);
    for (int i = 0; i < 25; i++) {
        make_frame(buf, 30.0f + 10.0f * (i % 3), 0.0f, 0.0f);
        CHECK(ws_csi_amplitude(buf, false, amp));
        ws_acc_add(&acc, amp, -50, (uint32_t)(i * 20), 80);
    }
    CHECK(ws_acc_emit(&acc, &out));
    CHECK(out.tx == 0x1234);
    CHECK(out.n_frames == 25);
    CHECK(out.rssi == -50 && out.rssi_sd == 0);
    CHECK(out.flags == (WS_LINK_MOTION_OK | WS_LINK_CV_OK));
    const uint16_t static_motion = out.motion;
    const uint16_t static_cv = out.cv;
    CHECK(static_motion < 50);

    /* Window is reset after emit. */
    CHECK(!ws_acc_emit(&acc, &out));

    /* Moving reflector: much higher motion and cv. */
    for (int i = 0; i < 25; i++) {
        make_frame(buf, 35.0f, 1.0f, 0.4f * i);
        CHECK(ws_csi_amplitude(buf, false, amp));
        ws_acc_add(&acc, amp, -50 + (i % 5), (uint32_t)(500 + i * 20), 80);
    }
    CHECK(ws_acc_emit(&acc, &out));
    CHECK(out.motion > 20 * (static_motion + 10));
    CHECK(out.cv > 5 * (static_cv + 10));
    CHECK(out.rssi_sd > 0);

    /* Profile averages to ~64. */
    int sum = 0;
    for (int b = 0; b < WS_PROFILE_BINS; b++) {
        sum += out.prof[b];
    }
    CHECK(abs(sum / WS_PROFILE_BINS - 64) <= 2);

    /* Gaps longer than max_gap_ms don't produce motion pairs. */
    ws_acc_init(&acc, 1, 1);
    make_frame(buf, 30.0f, 0.0f, 0.0f);
    ws_csi_amplitude(buf, false, amp);
    ws_acc_add(&acc, amp, -60, 0, 80);
    ws_acc_add(&acc, amp, -60, 1000, 80);
    CHECK(ws_acc_emit(&acc, &out));
    CHECK(!(out.flags & WS_LINK_MOTION_OK));
    CHECK(!(out.flags & WS_LINK_CV_OK));
}

static int hexval(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

static int run_stream(void)
{
    ws_link_acc_t acc;
    ws_acc_init(&acc, 0x0001, 1);
    char line[1024];
    while (fgets(line, sizeof(line), stdin)) {
        if (line[0] == 'F') {
            unsigned long t;
            int rssi, fwi;
            char hex[300];
            if (sscanf(line, "F %lu %d %d %299s", &t, &rssi, &fwi, hex) != 4 ||
                strlen(hex) != 2 * WS_CSI_LLTF_BYTES) {
                fprintf(stderr, "bad line: %s", line);
                return 2;
            }
            int8_t buf[WS_CSI_LLTF_BYTES];
            for (int i = 0; i < WS_CSI_LLTF_BYTES; i++) {
                buf[i] = (int8_t)(hexval(hex[2 * i]) << 4 | hexval(hex[2 * i + 1]));
            }
            float amp[WS_N_SC];
            if (ws_csi_amplitude(buf, fwi != 0, amp)) {
                ws_acc_add(&acc, amp, rssi, (uint32_t)t, 80);
            }
        } else if (line[0] == 'E') {
            ws_link_t out;
            if (ws_acc_emit(&acc, &out)) {
                char hex[2 * sizeof(out) + 1];
                ws_hex((const uint8_t *)&out, sizeof(out), hex);
                printf("L %s\n", hex);
            } else {
                printf("L none\n");
            }
        }
    }
    return 0;
}

int main(int argc, char **argv)
{
    if (argc > 1 && strcmp(argv[1], "--stream") == 0) {
        return run_stream();
    }
    test_crc();
    test_amplitude_order_and_norm();
    test_static_vs_moving();
    if (failures) {
        fprintf(stderr, "%d check(s) failed\n", failures);
        return 1;
    }
    printf("all firmware feature tests passed\n");
    return 0;
}
