/*
 * WiFi Sense - per-link CSI feature extraction.
 *
 * Pure C (no ESP-IDF dependencies) so it can be unit-tested on a PC:
 *     cc -O2 -Imain test/test_features.c main/ws_features.c -lm
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "ws_proto.h"

/* Usable 20 MHz L-LTF subcarriers: -26..-1 and +1..+26. */
#define WS_N_SC             52
/* Bytes of L-LTF CSI at the start of the buffer: 64 subcarriers x (imag, real). */
#define WS_CSI_LLTF_BYTES   128

/* Running statistics for one link (one transmitting peer) over a report window. */
typedef struct {
    uint16_t tx;                /* peer node id */
    uint16_t gen;               /* peer-table generation this accumulator belongs to */
    uint16_t n;                 /* frames in the current window */
    uint16_t n_pairs;           /* consecutive-frame pairs in the current window */
    float    sum_dist;          /* sum of (1 - pearson) over pairs */
    float    sum[WS_N_SC];
    float    sum2[WS_N_SC];
    int32_t  rssi_sum;
    int32_t  rssi_sum2;
    float    prev[WS_N_SC];     /* previous frame, kept across windows */
    uint32_t prev_ms;
    bool     has_prev;
} ws_link_acc_t;

/*
 * Convert a raw L-LTF CSI buffer (>= WS_CSI_LLTF_BYTES bytes, 20 MHz, no
 * secondary channel) into WS_N_SC amplitudes ordered by frequency and
 * normalised to a mean of 1.0, which removes automatic-gain-control jumps.
 * Returns false if the frame carries no usable signal.
 */
bool ws_csi_amplitude(const int8_t *buf, bool first_word_invalid, float amp[WS_N_SC]);

/* Pearson correlation of two vectors; 1.0 if either has zero variance. */
float ws_pearson(const float *x, const float *y, int n);

void ws_acc_init(ws_link_acc_t *a, uint16_t tx, uint16_t gen);

/* Add one frame. Pairs further apart than max_gap_ms don't count towards motion. */
void ws_acc_add(ws_link_acc_t *a, const float amp[WS_N_SC], int rssi,
                uint32_t t_ms, uint32_t max_gap_ms);

/*
 * Write the window's summary to *out and start a new window.
 * Returns false (and writes nothing) if no frames arrived in this window.
 */
bool ws_acc_emit(ws_link_acc_t *a, ws_link_t *out);

/* CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF). */
uint16_t ws_crc16(const uint8_t *data, size_t len);

/* Lower-case hex encode; writes 2*n chars plus a NUL. Returns 2*n. */
size_t ws_hex(const uint8_t *in, size_t n, char *out);
