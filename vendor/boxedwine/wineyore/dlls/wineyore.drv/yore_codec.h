/*
 * Minimal YORE frame helpers (guest side). Must stay byte-compatible with
 * js/apps/wine/yore-abi.ts — magic 'YORE', version 1, little-endian.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_YORE_CODEC_H
#define __WINE_YORE_CODEC_H

#include <stdint.h>
#include <string.h>

#define YORE_MAGIC 0x45524f59u /* 'YORE' LE */
#define YORE_VERSION 1
#define YORE_HDR 12

enum
{
    YORE_G2H_CREATE = 1,
    YORE_G2H_DESTROY = 2,
    YORE_G2H_POS = 3,
    YORE_G2H_TITLE = 4,
    YORE_G2H_SURFACE_FLUSH = 5,
    YORE_G2H_CURSOR = 6,
    YORE_G2H_QUIT = 7,
    YORE_G2H_ICON = 8,
    YORE_G2H_CLIPBOARD_SET = 9,
    YORE_G2H_FULLSCREEN = 13, /* keep clear of H2G 10–12 */
    YORE_H2G_INPUT = 10,
    YORE_H2G_CHROME = 11,
    YORE_H2G_CLIPBOARD = 12,
};

#define YORE_FMT_BGRA32 1

static inline void yore_write_header(uint8_t *buf, uint16_t opcode, uint32_t payload_len)
{
    buf[0] = (uint8_t)(YORE_MAGIC);
    buf[1] = (uint8_t)(YORE_MAGIC >> 8);
    buf[2] = (uint8_t)(YORE_MAGIC >> 16);
    buf[3] = (uint8_t)(YORE_MAGIC >> 24);
    buf[4] = YORE_VERSION;
    buf[5] = 0;
    buf[6] = (uint8_t)opcode;
    buf[7] = (uint8_t)(opcode >> 8);
    buf[8] = (uint8_t)payload_len;
    buf[9] = (uint8_t)(payload_len >> 8);
    buf[10] = (uint8_t)(payload_len >> 16);
    buf[11] = (uint8_t)(payload_len >> 24);
}

static inline void yore_put_i32(uint8_t *p, int32_t v)
{
    p[0] = (uint8_t)v;
    p[1] = (uint8_t)(v >> 8);
    p[2] = (uint8_t)(v >> 16);
    p[3] = (uint8_t)(v >> 24);
}

static inline void yore_put_u32(uint8_t *p, uint32_t v)
{
    yore_put_i32(p, (int32_t)v);
}

/* Write length-prefixed UTF-8 string; returns bytes written. */
static inline uint32_t yore_put_str(uint8_t *p, const char *s)
{
    uint32_t n = s ? (uint32_t)strlen(s) : 0;
    yore_put_u32(p, n);
    if (n && s)
        memcpy(p + 4, s, n);
    return 4 + n;
}

#endif /* __WINE_YORE_CODEC_H */
