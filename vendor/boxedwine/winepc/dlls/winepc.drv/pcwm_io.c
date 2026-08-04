/*
 * Unix-side /dev/pcwm frame helpers (via winepc_pcwm_write).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"

#include <stdlib.h>
#include <string.h>

#include "winepc.h"
#include "pcwm_codec.h"

BOOL winepc_send_create(HWND hwnd, HWND owner, DWORD style, DWORD exstyle, INT x, INT y, INT w,
                        INT h, const char *title_utf8)
{
    UINT title_len = title_utf8 ? (UINT)strlen(title_utf8) : 0;
    UINT payload = 8 * 4 + 4 + title_len;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = malloc(total);
    BYTE *o;
    if (!buf) return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CREATE, payload);
    o = buf + PCWM_HDR;
    pcwm_put_i32(o, (INT)(UINT_PTR)hwnd);
    o += 4;
    pcwm_put_i32(o, (INT)(UINT_PTR)owner);
    o += 4;
    pcwm_put_i32(o, (INT)style);
    o += 4;
    pcwm_put_i32(o, (INT)exstyle);
    o += 4;
    pcwm_put_i32(o, x);
    o += 4;
    pcwm_put_i32(o, y);
    o += 4;
    pcwm_put_i32(o, w);
    o += 4;
    pcwm_put_i32(o, h);
    o += 4;
    pcwm_put_str(o, title_utf8 ? title_utf8 : "");
    winepc_pcwm_write(buf, total);
    free(buf);
    return TRUE;
}

BOOL winepc_send_destroy(HWND hwnd)
{
    BYTE buf[PCWM_HDR + 4];
    pcwm_write_header(buf, PCWM_G2H_DESTROY, 4);
    pcwm_put_i32(buf + PCWM_HDR, (INT)(UINT_PTR)hwnd);
    return winepc_pcwm_write(buf, sizeof(buf)) >= 0;
}

BOOL winepc_send_pos(HWND hwnd, INT x, INT y, INT w, INT h, INT flags, HWND owner)
{
    BYTE buf[PCWM_HDR + 28];
    BYTE *o = buf + PCWM_HDR;
    pcwm_write_header(buf, PCWM_G2H_POS, 28);
    pcwm_put_i32(o, (INT)(UINT_PTR)hwnd);
    o += 4;
    pcwm_put_i32(o, x);
    o += 4;
    pcwm_put_i32(o, y);
    o += 4;
    pcwm_put_i32(o, w);
    o += 4;
    pcwm_put_i32(o, h);
    o += 4;
    pcwm_put_i32(o, flags);
    o += 4;
    /* Owner (0 = none) — appended after the original 6-field POS; the host
     * decoder tolerates the shorter frame from an older guest. */
    pcwm_put_i32(o, (INT)(UINT_PTR)owner);
    return winepc_pcwm_write(buf, sizeof(buf)) >= 0;
}

BOOL winepc_send_title(HWND hwnd, const char *title_utf8)
{
    UINT title_len = title_utf8 ? (UINT)strlen(title_utf8) : 0;
    UINT payload = 4 + 4 + title_len;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = malloc(total);
    if (!buf) return FALSE;
    pcwm_write_header(buf, PCWM_G2H_TITLE, payload);
    pcwm_put_i32(buf + PCWM_HDR, (INT)(UINT_PTR)hwnd);
    pcwm_put_str(buf + PCWM_HDR + 4, title_utf8 ? title_utf8 : "");
    winepc_pcwm_write(buf, total);
    free(buf);
    return TRUE;
}

BOOL winepc_send_cursor(const char *name_utf8)
{
    UINT n = name_utf8 ? (UINT)strlen(name_utf8) : 0;
    UINT payload = 4 + n;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = malloc(total);
    if (!buf) return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CURSOR, payload);
    pcwm_put_str(buf + PCWM_HDR, name_utf8 ? name_utf8 : "default");
    winepc_pcwm_write(buf, total);
    free(buf);
    return TRUE;
}

BOOL winepc_send_fullscreen(HWND hwnd, BOOL enter)
{
    BYTE buf[PCWM_HDR + 8];
    pcwm_write_header(buf, PCWM_G2H_FULLSCREEN, 8);
    pcwm_put_i32(buf + PCWM_HDR, (INT)(UINT_PTR)hwnd);
    pcwm_put_i32(buf + PCWM_HDR + 4, enter ? 1 : 0);
    return winepc_pcwm_write(buf, sizeof(buf)) >= 0;
}

BOOL winepc_send_clipboard_set(const char *text_utf8)
{
    UINT n = text_utf8 ? (UINT)strlen(text_utf8) : 0;
    UINT payload = 4 + n;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = malloc(total);
    if (!buf) return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CLIPBOARD_SET, payload);
    pcwm_put_str(buf + PCWM_HDR, text_utf8 ? text_utf8 : "");
    winepc_pcwm_write(buf, total);
    free(buf);
    return TRUE;
}

BOOL winepc_send_surface_flush(HWND hwnd, INT x, INT y, INT w, INT h, INT pitch,
                               const BYTE *pixels, UINT nbytes)
{
    /* Tile rows so each frame fits ~480KB (host SAB is 512KB). */
    const UINT max_payload = 480 * 1024;
    const UINT header_overhead = 7 * 4 + 4;
    UINT max_bytes, rows_per_tile, row0;

    if (!pixels || w <= 0 || h <= 0 || pitch <= 0) return FALSE;
    (void)nbytes;

    max_bytes = max_payload > header_overhead ? max_payload - header_overhead : 0;
    if (!max_bytes) return FALSE;
    rows_per_tile = max_bytes / (UINT)pitch;
    if (!rows_per_tile) rows_per_tile = 1;

    for (row0 = 0; row0 < (UINT)h; row0 += rows_per_tile)
    {
        UINT rows = (UINT)h - row0;
        UINT tile_bytes, payload, total;
        BYTE *buf, *o;
        if (rows > rows_per_tile) rows = rows_per_tile;
        tile_bytes = (UINT)pitch * rows;
        payload = header_overhead + tile_bytes;
        total = PCWM_HDR + payload;
        buf = malloc(total);
        if (!buf) return FALSE;
        pcwm_write_header(buf, PCWM_G2H_SURFACE_FLUSH, payload);
        o = buf + PCWM_HDR;
        pcwm_put_i32(o, (INT)(UINT_PTR)hwnd);
        o += 4;
        pcwm_put_i32(o, x);
        o += 4;
        pcwm_put_i32(o, y + (INT)row0);
        o += 4;
        pcwm_put_i32(o, w);
        o += 4;
        pcwm_put_i32(o, (INT)rows);
        o += 4;
        pcwm_put_i32(o, PCWM_FMT_BGRA32);
        o += 4;
        pcwm_put_i32(o, pitch);
        o += 4;
        pcwm_put_u32(o, tile_bytes);
        o += 4;
        memcpy(o, pixels + (UINT)pitch * row0, tile_bytes);
        winepc_pcwm_write(buf, total);
        free(buf);
    }
    return TRUE;
}
