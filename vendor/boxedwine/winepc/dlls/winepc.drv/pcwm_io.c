/*
 * PE-side /dev/pcwm helpers via unixlib.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#include <stdarg.h>
#include "windef.h"
#include "winbase.h"
#include "wine/debug.h"
#include "unixlib.h"
#include "pcwm_codec.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

static BOOL pcwm_ready;

BOOL winepc_pcwm_ensure(void)
{
    struct pcwm_open_params p = {0};
    if (pcwm_ready)
        return TRUE;
    if (WINEPC_CALL(pcwm_open, &p) || p.result < 0)
        return FALSE;
    pcwm_ready = TRUE;
    return TRUE;
}

void winepc_pcwm_shutdown(void)
{
    struct pcwm_close_params p = {0};
    if (!pcwm_ready)
        return;
    WINEPC_CALL(pcwm_close, &p);
    pcwm_ready = FALSE;
}

INT winepc_pcwm_write(const void *buf, UINT len)
{
    struct pcwm_write_params p;
    if (!winepc_pcwm_ensure())
        return -1;
    p.buf = (UINT64)(ULONG_PTR)buf;
    p.len = len;
    p.result = -1;
    WINEPC_CALL(pcwm_write, &p);
    return p.result;
}

INT winepc_pcwm_read(void *buf, UINT len, BOOL nonblock)
{
    struct pcwm_read_params p;
    if (!winepc_pcwm_ensure())
        return -1;
    p.buf = (UINT64)(ULONG_PTR)buf;
    p.len = len;
    p.nonblock = nonblock ? 1 : 0;
    p.result = -1;
    WINEPC_CALL(pcwm_read, &p);
    return p.result;
}

BOOL winepc_send_create(HWND hwnd, HWND parent, DWORD style, DWORD exstyle, INT x, INT y, INT w,
                        INT h, const char *title_utf8)
{
    UINT title_len = title_utf8 ? (UINT)strlen(title_utf8) : 0;
    UINT payload = 8 * 4 + 4 + title_len;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = HeapAlloc(GetProcessHeap(), 0, total);
    BYTE *o;
    if (!buf)
        return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CREATE, payload);
    o = buf + PCWM_HDR;
    pcwm_put_i32(o, (INT)(UINT_PTR)hwnd);
    o += 4;
    pcwm_put_i32(o, (INT)(UINT_PTR)parent);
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
    HeapFree(GetProcessHeap(), 0, buf);
    return TRUE;
}

BOOL winepc_send_destroy(HWND hwnd)
{
    BYTE buf[PCWM_HDR + 4];
    pcwm_write_header(buf, PCWM_G2H_DESTROY, 4);
    pcwm_put_i32(buf + PCWM_HDR, (INT)(UINT_PTR)hwnd);
    return winepc_pcwm_write(buf, sizeof(buf)) >= 0;
}

BOOL winepc_send_pos(HWND hwnd, INT x, INT y, INT w, INT h, INT flags)
{
    BYTE buf[PCWM_HDR + 24];
    BYTE *o = buf + PCWM_HDR;
    pcwm_write_header(buf, PCWM_G2H_POS, 24);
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
    return winepc_pcwm_write(buf, sizeof(buf)) >= 0;
}

BOOL winepc_send_title(HWND hwnd, const char *title_utf8)
{
    UINT title_len = title_utf8 ? (UINT)strlen(title_utf8) : 0;
    UINT payload = 4 + 4 + title_len;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = HeapAlloc(GetProcessHeap(), 0, total);
    if (!buf)
        return FALSE;
    pcwm_write_header(buf, PCWM_G2H_TITLE, payload);
    pcwm_put_i32(buf + PCWM_HDR, (INT)(UINT_PTR)hwnd);
    pcwm_put_str(buf + PCWM_HDR + 4, title_utf8 ? title_utf8 : "");
    winepc_pcwm_write(buf, total);
    HeapFree(GetProcessHeap(), 0, buf);
    return TRUE;
}

BOOL winepc_send_cursor(const char *name_utf8)
{
    UINT n = name_utf8 ? (UINT)strlen(name_utf8) : 0;
    UINT payload = 4 + n;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = HeapAlloc(GetProcessHeap(), 0, total);
    if (!buf)
        return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CURSOR, payload);
    pcwm_put_str(buf + PCWM_HDR, name_utf8 ? name_utf8 : "default");
    winepc_pcwm_write(buf, total);
    HeapFree(GetProcessHeap(), 0, buf);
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
    BYTE *buf = HeapAlloc(GetProcessHeap(), 0, total);
    if (!buf)
        return FALSE;
    pcwm_write_header(buf, PCWM_G2H_CLIPBOARD_SET, payload);
    pcwm_put_str(buf + PCWM_HDR, text_utf8 ? text_utf8 : "");
    winepc_pcwm_write(buf, total);
    HeapFree(GetProcessHeap(), 0, buf);
    return TRUE;
}

BOOL winepc_send_surface_flush(HWND hwnd, INT x, INT y, INT w, INT h, INT pitch,
                               const BYTE *pixels, UINT nbytes)
{
    UINT payload = 7 * 4 + 4 + nbytes;
    UINT total = PCWM_HDR + payload;
    BYTE *buf = HeapAlloc(GetProcessHeap(), 0, total);
    BYTE *o;
    if (!buf)
        return FALSE;
    pcwm_write_header(buf, PCWM_G2H_SURFACE_FLUSH, payload);
    o = buf + PCWM_HDR;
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
    pcwm_put_i32(o, PCWM_FMT_BGRA32);
    o += 4;
    pcwm_put_i32(o, pitch);
    o += 4;
    pcwm_put_u32(o, nbytes);
    o += 4;
    if (nbytes && pixels)
        memcpy(o, pixels, nbytes);
    winepc_pcwm_write(buf, total);
    HeapFree(GetProcessHeap(), 0, buf);
    return TRUE;
}
