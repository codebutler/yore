/*
 * winepc.drv — window_surface flush → SURFACE_FLUSH (BGRA copy-out).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"

#include <stdlib.h>

#include "winepc.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

struct winepc_surface
{
    struct window_surface header;
};

static void winepc_surface_set_clip(struct window_surface *window_surface, const RECT *rects, UINT count)
{
    (void)window_surface;
    (void)rects;
    (void)count;
}

static BOOL winepc_surface_flush(struct window_surface *window_surface, const RECT *rect, const RECT *dirty,
                                 const BITMAPINFO *color_info, const void *color_bits, BOOL shape_changed,
                                 const BITMAPINFO *shape_info, const void *shape_bits)
{
    INT width, height, pitch;
    const BYTE *src;
    UINT nbytes;
    (void)shape_changed;
    (void)shape_info;
    (void)shape_bits;

    if (!color_info || !color_bits) return FALSE;

    width = dirty->right - dirty->left;
    height = dirty->bottom - dirty->top;
    if (width <= 0 || height <= 0) return TRUE;

    /* Wine 11 passes `dirty` in surface-local coords and `rect` in screen
     * coords (see win32u dce.c OffsetRect). Index color_bits with dirty only —
     * subtracting rect underruns the DIB whenever the HWND isn't at (0,0).
     * Match winewayland's (0,0)–(biWidth,biHeight) bitmap space. */
    (void)rect;
    pitch = color_info->bmiHeader.biWidth * 4;
    src = (const BYTE *)color_bits + dirty->top * pitch + dirty->left * 4;
    nbytes = (UINT)pitch * height;

    /* Full-stride slice: host addresses rows with pitch; x/y are surface-local. */
    winepc_send_surface_flush(window_surface->hwnd, dirty->left, dirty->top, width, height, pitch, src,
                              nbytes);
    /* Opportunistic input drain — we can't set_queue_fd on the SAB /dev/pcwm
     * (ST deadlock), so paint/caret flushes are what wake host→guest INPUT. */
    winepc_drain_host_events();
    return TRUE;
}

static void winepc_surface_destroy(struct window_surface *window_surface)
{
    TRACE("surface=%p hwnd=%p\n", window_surface, window_surface->hwnd);
}

static const struct window_surface_funcs winepc_surface_funcs =
{
    winepc_surface_set_clip,
    winepc_surface_flush,
    winepc_surface_destroy,
};

static struct window_surface *create_surface(HWND hwnd, const RECT *rect)
{
    char buffer[FIELD_OFFSET(BITMAPINFO, bmiColors[256])];
    BITMAPINFO *info = (BITMAPINFO *)buffer;
    struct window_surface *window_surface;
    INT width = rect->right - rect->left;
    INT height = rect->bottom - rect->top;

    if (width <= 0) width = 1;
    if (height <= 0) height = 1;

    memset(info, 0, sizeof(*info));
    info->bmiHeader.biSize = sizeof(info->bmiHeader);
    info->bmiHeader.biWidth = width;
    info->bmiHeader.biHeight = -height; /* top-down */
    info->bmiHeader.biPlanes = 1;
    info->bmiHeader.biBitCount = 32;
    info->bmiHeader.biSizeImage = (DWORD)width * height * 4;
    info->bmiHeader.biCompression = BI_RGB;

    window_surface = window_surface_create(sizeof(struct winepc_surface), &winepc_surface_funcs, hwnd, rect,
                                           info, 0);
    TRACE("hwnd %p rect %s -> %p\n", hwnd, wine_dbgstr_rect(rect), window_surface);
    return window_surface;
}

BOOL WINEPC_CreateWindowSurface(HWND hwnd, BOOL layered, const RECT *surface_rect,
                                struct window_surface **surface)
{
    struct window_surface *previous;
    (void)layered;

    TRACE("hwnd %p layered %u rect %s surface %p\n", hwnd, layered, wine_dbgstr_rect(surface_rect), surface);

    if ((previous = *surface) && previous->funcs == &winepc_surface_funcs) return TRUE;
    if (previous) window_surface_release(previous);

    *surface = create_surface(hwnd, surface_rect);
    return TRUE;
}
