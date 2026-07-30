/*
 * Minimal PCWM frame helpers (guest side). Must stay byte-compatible with
 * js/apps/wine/winepc-abi.ts — magic 'PCWM', version 1, little-endian.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_WINEPC_PCWM_CODEC_H
#define __WINE_WINEPC_PCWM_CODEC_H

#include <stdint.h>
#include <string.h>

#define PCWM_MAGIC 0x4d574350u /* 'PCWM' LE */
#define PCWM_VERSION 1
#define PCWM_HDR 12

enum
{
    PCWM_G2H_CREATE = 1,
    PCWM_G2H_DESTROY = 2,
    PCWM_G2H_POS = 3,
    PCWM_G2H_TITLE = 4,
    PCWM_G2H_SURFACE_FLUSH = 5,
    PCWM_G2H_CURSOR = 6,
    PCWM_G2H_QUIT = 7,
    PCWM_G2H_ICON = 8,
    PCWM_G2H_CLIPBOARD_SET = 9,
    PCWM_G2H_FULLSCREEN = 13, /* keep clear of H2G 10–12 */
    PCWM_H2G_INPUT = 10,
    PCWM_H2G_CHROME = 11,
    PCWM_H2G_CLIPBOARD = 12,
};

#define PCWM_FMT_BGRA32 1

static inline void pcwm_write_header(uint8_t *buf, uint16_t opcode, uint32_t payload_len)
{
    buf[0] = (uint8_t)(PCWM_MAGIC);
    buf[1] = (uint8_t)(PCWM_MAGIC >> 8);
    buf[2] = (uint8_t)(PCWM_MAGIC >> 16);
    buf[3] = (uint8_t)(PCWM_MAGIC >> 24);
    buf[4] = PCWM_VERSION;
    buf[5] = 0;
    buf[6] = (uint8_t)opcode;
    buf[7] = (uint8_t)(opcode >> 8);
    buf[8] = (uint8_t)payload_len;
    buf[9] = (uint8_t)(payload_len >> 8);
    buf[10] = (uint8_t)(payload_len >> 16);
    buf[11] = (uint8_t)(payload_len >> 24);
}

static inline void pcwm_put_i32(uint8_t *p, int32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

static inline void pcwm_put_u32(uint8_t *p, uint32_t v)
{
    pcwm_put_i32(p, (int32_t)v);
}

/* Write length-prefixed UTF-8 string; returns bytes written. */
static inline uint32_t pcwm_put_str(uint8_t *p, const char *s)
{
    uint32_t n = s ? (uint32_t)strlen(s) : 0;
    pcwm_put_u32(p, n);
    if (n && s)
        memcpy(p + 4, s, n);
    return 4 + n;
}

#endif /* __WINE_WINEPC_PCWM_CODEC_H */
