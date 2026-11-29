#include "ws_features.h"

#include <math.h>
#include <string.h>

static inline float sc_mag(const int8_t *iq)
{
    /* Each subcarrier is stored as (imaginary, real); magnitude doesn't care. */
    const float im = (float)iq[0];
    const float re = (float)iq[1];
    return sqrtf(im * im + re * re);
}

bool ws_csi_amplitude(const int8_t *buf, bool first_word_invalid, float amp[WS_N_SC])
{
    /*
     * L-LTF buffer order for a 20 MHz frame without a secondary channel:
     * subcarrier index 0..31 then -32..-1, two bytes each.  The usable
     * subcarriers are -26..-1 (buffer slots 38..63) and +1..+26 (slots 1..26).
     */
    for (int k = 0; k < 26; k++) {
        amp[k] = sc_mag(&buf[2 * (38 + k)]);
        amp[26 + k] = sc_mag(&buf[2 * (1 + k)]);
    }
    if (first_word_invalid) {
        /* Hardware quirk: the first 4 bytes (subcarriers 0 and +1) are garbage. */
        amp[26] = amp[27];
    }

    float sum = 0.0f;
    for (int k = 0; k < WS_N_SC; k++) {
        sum += amp[k];
    }
    const float mean = sum / (float)WS_N_SC;
    if (mean < 0.5f) {
        return false;
    }
    const float inv = 1.0f / mean;
    for (int k = 0; k < WS_N_SC; k++) {
        amp[k] *= inv;
    }
    return true;
}

float ws_pearson(const float *x, const float *y, int n)
{
    float mx = 0.0f, my = 0.0f;
    for (int i = 0; i < n; i++) {
        mx += x[i];
        my += y[i];
    }
    mx /= (float)n;
    my /= (float)n;

    float sxy = 0.0f, sxx = 0.0f, syy = 0.0f;
    for (int i = 0; i < n; i++) {
        const float dx = x[i] - mx;
        const float dy = y[i] - my;
        sxy += dx * dy;
        sxx += dx * dx;
        syy += dy * dy;
    }
    if (sxx <= 1e-12f || syy <= 1e-12f) {
        return 1.0f;
    }
    float r = sxy / sqrtf(sxx * syy);
    if (r > 1.0f) {
        r = 1.0f;
    } else if (r < -1.0f) {
        r = -1.0f;
    }
    return r;
}

static void acc_reset_window(ws_link_acc_t *a)
{
    a->n = 0;
    a->n_pairs = 0;
    a->sum_dist = 0.0f;
    a->rssi_sum = 0;
    a->rssi_sum2 = 0;
    memset(a->sum, 0, sizeof(a->sum));
    memset(a->sum2, 0, sizeof(a->sum2));
}

void ws_acc_init(ws_link_acc_t *a, uint16_t tx, uint16_t gen)
{
    memset(a, 0, sizeof(*a));
    a->tx = tx;
    a->gen = gen;
}

void ws_acc_add(ws_link_acc_t *a, const float amp[WS_N_SC], int rssi,
                uint32_t t_ms, uint32_t max_gap_ms)
{
    if (a->has_prev && (uint32_t)(t_ms - a->prev_ms) <= max_gap_ms) {
        a->sum_dist += 1.0f - ws_pearson(a->prev, amp, WS_N_SC);
        if (a->n_pairs < UINT16_MAX) {
            a->n_pairs++;
        }
    }
    memcpy(a->prev, amp, sizeof(a->prev));
    a->prev_ms = t_ms;
    a->has_prev = true;

    if (a->n == UINT16_MAX) {
        return;
    }
    a->n++;
    for (int k = 0; k < WS_N_SC; k++) {
        a->sum[k] += amp[k];
        a->sum2[k] += amp[k] * amp[k];
    }
    a->rssi_sum += rssi;
    a->rssi_sum2 += rssi * rssi;
}

static uint16_t clamp_u16(float v)
{
    if (v <= 0.0f) {
        return 0;
    }
    if (v >= 65535.0f) {
        return 65535;
    }
    return (uint16_t)lroundf(v);
}

static uint8_t clamp_u8(float v)
{
    if (v <= 0.0f) {
        return 0;
    }
    if (v >= 255.0f) {
        return 255;
    }
    return (uint8_t)lroundf(v);
}

bool ws_acc_emit(ws_link_acc_t *a, ws_link_t *out)
{
    if (a->n == 0) {
        return false;
    }
    const float n = (float)a->n;

    memset(out, 0, sizeof(*out));
    out->tx = a->tx;
    out->n_frames = a->n > 255 ? 255 : (uint8_t)a->n;

    const float rssi_mean = (float)a->rssi_sum / n;
    const float rssi_var = (float)a->rssi_sum2 / n - rssi_mean * rssi_mean;
    out->rssi = (int8_t)lroundf(rssi_mean);
    out->rssi_sd = clamp_u8(sqrtf(rssi_var > 0.0f ? rssi_var : 0.0f) * 10.0f);

    if (a->n_pairs > 0) {
        out->flags |= WS_LINK_MOTION_OK;
        out->motion = clamp_u16(a->sum_dist / (float)a->n_pairs * WS_MOTION_SCALE);
    }

    float mean[WS_N_SC];
    float cv_sum = 0.0f;
    for (int k = 0; k < WS_N_SC; k++) {
        mean[k] = a->sum[k] / n;
        const float var = a->sum2[k] / n - mean[k] * mean[k];
        const float sd = sqrtf(var > 0.0f ? var : 0.0f);
        cv_sum += mean[k] > 1e-6f ? sd / mean[k] : 0.0f;
    }
    if (a->n >= 3) {
        out->flags |= WS_LINK_CV_OK;
        out->cv = clamp_u16(cv_sum / (float)WS_N_SC * WS_CV_SCALE);
    }

    for (int b = 0; b < WS_PROFILE_BINS; b++) {
        out->prof[b] = clamp_u8(0.5f * (mean[2 * b] + mean[2 * b + 1]) * WS_PROFILE_UNIT);
    }

    acc_reset_window(a);
    return true;
}

uint16_t ws_crc16(const uint8_t *data, size_t len)
{
    uint16_t crc = 0xFFFF;
    for (size_t i = 0; i < len; i++) {
        crc ^= (uint16_t)data[i] << 8;
        for (int b = 0; b < 8; b++) {
            crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
        }
    }
    return crc;
}

size_t ws_hex(const uint8_t *in, size_t n, char *out)
{
    static const char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < n; i++) {
        out[2 * i] = digits[in[i] >> 4];
        out[2 * i + 1] = digits[in[i] & 0x0F];
    }
    out[2 * n] = '\0';
    return 2 * n;
}
