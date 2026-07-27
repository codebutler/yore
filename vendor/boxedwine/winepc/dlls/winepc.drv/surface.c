/*
 * winepc.drv — window_surface flush → SURFACE_FLUSH (BGRA copy-out).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#include <stdarg.h>
#include "windef.h"
#include "winbase.h"
#include "wingdi.h"
#include "winuser.h"
#include "wine/gdi_driver.h"
#include "wine/debug.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

BOOL winepc_send_surface_flush(HWND hwnd, INT x, INT y, INT w, INT h, INT pitch,
                               const BYTE *pixels, UINT nbytes);

struct winepc_surface
{
    struct window_surface header;
    HWND hwnd;
    RECT bounds;
    BYTE *bits;
    INT pitch;
};

static struct winepc_surface *impl_from_window_surface(struct window_surface *s)
{
    return CONTAINING_RECORD(s, struct winepc_surface, header);
}

static void CDECL winepc_surface_lock(struct window_surface *window_surface)
{
    (void)window_surface;
}

static void CDECL winepc_surface_unlock(struct window_surface *window_surface)
{
    (void)window_surface;
}

static void *CDECL winepc_surface_get_bitmap_info(struct window_surface *window_surface, BITMAPINFO *info)
{
    struct winepc_surface *s = impl_from_window_surface(window_surface);
    INT w = s->bounds.right - s->bounds.left;
    INT h = s->bounds.bottom - s->bounds.top;
    memset(info, 0, sizeof(*info));
    info->bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info->bmiHeader.biWidth = w;
    info->bmiHeader.biHeight = -h; /* top-down */
    info->bmiHeader.biPlanes = 1;
    info->bmiHeader.biBitCount = 32;
    info->bmiHeader.biCompression = BI_RGB;
    return s->bits;
}

static RECT *CDECL winepc_surface_get_bounds(struct window_surface *window_surface)
{
    struct winepc_surface *s = impl_from_window_surface(window_surface);
    return &s->bounds;
}

static void CDECL winepc_surface_set_region(struct window_surface *window_surface, HRGN region)
{
    (void)window_surface;
    (void)region;
}

static void CDECL winepc_surface_flush(struct window_surface *window_surface)
{
    struct winepc_surface *s = impl_from_window_surface(window_surface);
    INT w = s->bounds.right - s->bounds.left;
    INT h = s->bounds.bottom - s->bounds.top;
    UINT nbytes;
    if (w <= 0 || h <= 0 || !s->bits)
        return;
    nbytes = (UINT)(s->pitch * h);
    winepc_send_surface_flush(s->hwnd, 0, 0, w, h, s->pitch, s->bits, nbytes);
}

static void CDECL winepc_surface_destroy(struct window_surface *window_surface)
{
    struct winepc_surface *s = impl_from_window_surface(window_surface);
    HeapFree(GetProcessHeap(), 0, s->bits);
    HeapFree(GetProcessHeap(), 0, s);
}

static const struct window_surface_funcs winepc_surface_funcs = {
    winepc_surface_lock,
    winepc_surface_unlock,
    winepc_surface_get_bitmap_info,
    winepc_surface_get_bounds,
    winepc_surface_set_region,
    winepc_surface_flush,
    winepc_surface_destroy,
};

struct window_surface *CDECL WINEPC_CreateWindowSurface(HWND hwnd, BOOL layered, const RECT *surface_rect,
                                                        struct window_surface *old)
{
    struct winepc_surface *s;
    INT w, h;
    (void)layered;
    if (old)
        window_surface_release(old);
    w = surface_rect->right - surface_rect->left;
    h = surface_rect->bottom - surface_rect->top;
    if (w <= 0)
        w = 1;
    if (h <= 0)
        h = 1;
    s = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(*s));
    if (!s)
        return NULL;
    s->header.funcs = &winepc_surface_funcs;
    s->header.ref = 1;
    s->hwnd = hwnd;
    s->bounds = *surface_rect;
    s->pitch = w * 4;
    s->bits = HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, (SIZE_T)s->pitch * h);
    if (!s->bits)
    {
        HeapFree(GetProcessHeap(), 0, s);
        return NULL;
    }
    return &s->header;
}
