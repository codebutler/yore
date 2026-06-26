/* WASM entry: render dial-up modem audio using the REAL spandsp stack.
 *
 *   render_dial()      — DTMF touch-tones of 867-5309.
 *   render_handshake() — ANSam answer tone → V.8 CM/JM negotiation →
 *                        V.34 line probe + equalizer training + scrambled
 *                        data carrier, with real v34_restart renegotiations
 *                        ("rounds") for the authentic back-and-forth.
 *
 * Both return mono float32 @ 8 kHz (telephone bandwidth). Driven by the
 * same spandsp TX/RX that produced the native reference render — no
 * transcription, no guessed parameters. spandsp is LGPL 2.1; see SOURCE.md.
 */
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#define SPANDSP_SUPPORT_V34 1
#include "spandsp_modem.h"
#include <emscripten/emscripten.h>

#define CHUNK 160
#define SR 8000
static const int BPS = 33600, BAUD = 3429;

static void v8_handler(void *u, v8_parms_t *r) {
    v34_state_t *s = (v34_state_t *) u;
    if (r->status == V8_STATUS_V8_CALL && r->jm_cm.call_function == V8_CALL_V_SERIES)
        v34_restart(s, BAUD, BPS, true);
}
static int get_bit(void *u) { return rand() & 1; }
static void put_bit(void *u, int b) { (void) u; (void) b; }
static int get_aux(void *u) { return 1; }
static void put_aux(void *u, int b) { (void) u; (void) b; }

/* Real DTMF dial of 867-5309. Returns a malloc'd float buffer; *out_len
 * receives the sample count. Free via free_buf. */
EMSCRIPTEN_KEEPALIVE
float *render_dial(int *out_len) {
    int cap = SR * 4;
    float *out = (float *) malloc(sizeof(float) * cap);
    int n = 0, i;
    int16_t a[CHUNK];
    dtmf_tx_state_t *dt = dtmf_tx_init(NULL, NULL, NULL);
    dtmf_tx_put(dt, "8675309", -1);
    for (;;) {
        int got = dtmf_tx(dt, a, CHUNK);
        if (got <= 0) break;
        for (i = 0; i < got && n < cap; i++) out[n++] = a[i] / 32768.0f;
    }
    dtmf_tx_free(dt);
    *out_len = n;
    return out;
}

/* The handshake. `seed` varies the scrambled carrier per connect; `rounds`
 * is the number of V.34 train passes (each extra round is a real
 * v34_restart renegotiation → another line-probe ladder + carrier);
 * `seg_ms` is the carrier length per round. Returns a malloc'd float
 * buffer; *out_len receives the sample count. Free via free_buf. */
EMSCRIPTEN_KEEPALIVE
float *render_handshake(int seed, int rounds, int seg_ms, int *out_len) {
    srand(seed);
    int cap = SR * 40;
    float *out = (float *) malloc(sizeof(float) * cap);
    int n = 0, i;
    int16_t a[CHUNK], b[CHUNK];

    v8_parms_t cp;
    memset(&cp, 0, sizeof(cp));
    cp.modem_connect_tone = MODEM_CONNECT_TONES_NONE;
    cp.send_ci = true;
    cp.v92 = -1;
    cp.jm_cm.call_function = V8_CALL_V_SERIES;
    cp.jm_cm.modulations = V8_MOD_V32 | V8_MOD_V34;
    cp.jm_cm.protocols = V8_PROTOCOL_LAPM_V42;
    cp.jm_cm.pcm_modem_availability = 0;
    cp.jm_cm.pstn_access = 0;
    cp.jm_cm.nsf = -1;
    cp.jm_cm.t66 = -1;

    /* init V.34 BEFORE V.8 so the handler's user_data pointer is valid */
    v34_state_t *v34c = v34_init(NULL, BAUD, BPS, true, true, get_bit, NULL, put_bit, NULL);
    v34_set_get_aux_bit(v34c, get_aux, NULL);
    v34_set_put_aux_bit(v34c, put_aux, NULL);
    v34_tx_power(v34c, -13.0f);
    v8_state_t *v8c = v8_init(NULL, true, &cp, v8_handler, v34c);

    cp.modem_connect_tone = MODEM_CONNECT_TONES_ANSAM_PR;
    v34_state_t *v34a = v34_init(NULL, BAUD, BPS, false, true, get_bit, NULL, put_bit, NULL);
    v34_set_get_aux_bit(v34a, get_aux, NULL);
    v34_set_put_aux_bit(v34a, put_aux, NULL);
    v34_tx_power(v34a, -13.0f);
    v8_state_t *v8a = v8_init(NULL, false, &cp, v8_handler, v34a);

    int cphase = 0, aphase = 0, both_since = -1, round = 0;
    int seg = (seg_ms * SR) / 1000;
    if (rounds < 1) rounds = 1;
    while (n < cap) {
        int cs = 0, as = 0;
        if (cphase == 0) { cs = v8_tx(v8c, a, CHUNK); if (cs < CHUNK) cphase = 1; }
        if (cs < CHUNK) cs += v34_tx(v34c, &a[cs], CHUNK - cs);
        if (cs < CHUNK) { memset(&a[cs], 0, (CHUNK - cs) * 2); cs = CHUNK; }
        if (aphase == 0) { as = v8_tx(v8a, b, CHUNK); if (as < CHUNK) aphase = 1; }
        if (as < CHUNK) as += v34_tx(v34a, &b[as], CHUNK - as);
        if (as < CHUNK) { memset(&b[as], 0, (CHUNK - as) * 2); as = CHUNK; }
        if (aphase == 0) v8_rx(v8a, a, CHUNK); else v34_rx(v34a, a, CHUNK);
        if (cphase == 0) v8_rx(v8c, b, CHUNK); else v34_rx(v34c, b, CHUNK);
        for (i = 0; i < CHUNK && n < cap; i++) {
            int v = (a[i] + b[i]) / 2;
            out[n++] = v / 32768.0f;
        }
        if (cphase == 1 && aphase == 1) {
            if (both_since < 0) {
                both_since = n;
            } else if (n - both_since > seg) {
                if (round < rounds - 1) {
                    v34_restart(v34c, BAUD, BPS, true);
                    v34_restart(v34a, BAUD, BPS, true);
                    round++;
                    both_since = n;
                } else {
                    break;
                }
            }
        }
    }
    v8_free(v8c); v8_free(v8a); v34_free(v34c); v34_free(v34a);
    *out_len = n;
    return out;
}

EMSCRIPTEN_KEEPALIVE
void free_buf(float *p) { free(p); }
