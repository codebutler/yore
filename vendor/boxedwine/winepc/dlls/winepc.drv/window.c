/*
 * winepc.drv — windowing hooks (user_driver_funcs subset for GDI rootless v1).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"

#include <stdlib.h>

#include "wine/unixlib.h" /* ntdll_wcsicmp → wcsicmp inside the unix lib */
#include "winepc.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

/* OEM cursor resource ids (winuser OCR_*); not always exposed without OEMRESOURCE. */
#ifndef OCR_NORMAL
#define OCR_NORMAL   32512
#define OCR_IBEAM    32513
#define OCR_WAIT     32514
#define OCR_CROSS    32515
#define OCR_SIZE     32640
#define OCR_SIZEALL  32646
#define OCR_SIZENS   32645
#define OCR_SIZEWE   32644
#define OCR_NO       32648
#define OCR_HAND     32649
#endif

static char *wchar_to_utf8(const WCHAR *wstr, INT wlen)
{
    char *utf8;
    DWORD nbytes = 0;

    if (!wstr) return NULL;
    if (wlen < 0) wlen = lstrlenW(wstr);
    if (RtlUnicodeToUTF8N(NULL, 0, &nbytes, wstr, wlen * sizeof(WCHAR))) return NULL;
    if (!(utf8 = malloc(nbytes + 1))) return NULL;
    if (RtlUnicodeToUTF8N(utf8, nbytes, &nbytes, wstr, wlen * sizeof(WCHAR)))
    {
        free(utf8);
        return NULL;
    }
    utf8[nbytes] = 0;
    return utf8;
}

static char *hwnd_title_utf8(HWND hwnd)
{
    WCHAR wbuf[256];
    INT n = NtUserInternalGetWindowText(hwnd, wbuf, ARRAY_SIZE(wbuf));
    if (n < 0) n = 0;
    return wchar_to_utf8(wbuf, n);
}

/*
 * Wine's own shell chrome (explorer.exe's systray strip and the per-icon
 * windows it hosts) is emulator furniture, not a guest program window: pc
 * supplies the desktop's taskbar and tray. On a framed Wine desktop the strip
 * is part of the desktop; rootless, it maps as a stray captioned 166x52 box in
 * the corner — and it only appears once some program calls Shell_NotifyIcon,
 * so it reads as "that app opened a blank window".
 *
 * Class-based, not app-based: these two classes are registered by Wine itself
 * (programs/explorer/systray.c), same category as the desktop HWND skipped
 * below. No guest program's windows are matched here. Forwarding guest tray
 * icons into pc's own tray is the follow-up that makes this strip redundant
 * rather than merely hidden.
 */
static BOOL is_wine_shell_chrome(HWND hwnd)
{
    static const WCHAR shell_traywnd[] = {'S','h','e','l','l','_','T','r','a','y','W','n','d',0};
    static const WCHAR wine_tray_icon[] =
        {'_','_','w','i','n','e','_','t','r','a','y','_','i','c','o','n',0};
    WCHAR buf[64];
    UNICODE_STRING name;

    name.Buffer = buf;
    name.Length = 0;
    name.MaximumLength = sizeof(buf);
    /* Returns the length in chars and null-terminates Buffer itself; it never
     * writes name.Length, so don't re-terminate from it (that truncates to ""
     * and silently matches nothing). */
    if (NtUserGetClassName(hwnd, FALSE, &name) <= 0) return FALSE;
    return !wcsicmp(buf, shell_traywnd) || !wcsicmp(buf, wine_tray_icon);
}

BOOL WINEPC_CreateWindow(HWND hwnd)
{
    HWND parent, desktop;
    DWORD style, exstyle;
    RECT rc;
    char *title;
    INT w, h;

    /* Don't TRACE every HWND: Wine calls this for every child control too,
     * and with WINEDEBUG=+winepc each TRACE is a JS console/strace line.
     * Thousands of those freeze the desktop (DevTools + main-thread ingest).
     * Log only when we actually send CREATE below. */
    if (!winepc_pcwm_ensure())
        return TRUE; /* allow create even if host idle — framed fallback */

    desktop = NtUserGetDesktopWindow();
    if (hwnd == desktop)
        return TRUE;
    if (is_wine_shell_chrome(hwnd))
        return TRUE;

    style = NtUserGetWindowLongW(hwnd, GWL_STYLE);
    /* Message-only / child HWNDs aren't product windows — host filters too. */
    if (style & WS_CHILD)
        return TRUE;

    parent = NtUserGetAncestor(hwnd, GA_PARENT);
    /* HWND_MESSAGE hierarchy — not a desktop product window. */
    if (!parent || parent == HWND_MESSAGE)
        return TRUE;

    if (parent == desktop)
        parent = 0;
    exstyle = NtUserGetWindowLongW(hwnd, GWL_EXSTYLE);
    if (!NtUserGetWindowRect(hwnd, &rc, NtUserGetWinMonitorDpi(hwnd, MDT_RAW_DPI)))
        SetRect(&rc, 0, 0, 320, 240);
    w = rc.right - rc.left;
    h = rc.bottom - rc.top;
    /* Publish zero-size windows too: Wine creates menu popups (class #32768)
     * at 0x0 and sizes them only when the menu is tracked, so skipping them
     * here meant the host never heard about a menu at all. The host defers the
     * real window until the first SURFACE_FLUSH, and WindowPosChanged carries
     * the geometry, so an hwnd that never paints costs nothing. */
    if (w == 1 && h == 1)
        return TRUE;
    /* Tool / no-activate shells (IME, tip, OLE) — host also defers until FLUSH,
     * but skipping CREATE here avoids pointless SAB traffic for never-painted
     * helpers Wine creates at boot. */
    if ((exstyle & WS_EX_TOOLWINDOW) && !(style & (WS_CAPTION | WS_SYSMENU | WS_THICKFRAME)) &&
        w < 200 && h < 200)
        return TRUE;
    if ((exstyle & WS_EX_NOACTIVATE) && !(style & WS_VISIBLE) && w < 64 && h < 64)
        return TRUE;
    title = hwnd_title_utf8(hwnd);
    /* Report the real size, zero included — the host keeps unsized hwnds out of
     * the primary-window slot and picks up the geometry from WindowPosChanged. */
    /* Ownership is NOT reported here: a dialog's parent is the desktop, and
     * asking for the owner mid-creation is a query into a half-built window.
     * WindowPosChanged hands us win32u's own owner_hint instead, always before
     * the window can paint. */
    TRACE("CreateWindow hwnd=%p owner=%p style=%08lx ex=%08lx %dx%d+%d+%d\n",
          hwnd, parent, (long)style, (long)exstyle, w, h, rc.left, rc.top);
    winepc_send_create(hwnd, parent, style, exstyle, rc.left, rc.top, w, h,
                       title ? title : "");
    free(title);
    return TRUE;
}

void WINEPC_DestroyWindow(HWND hwnd)
{
    DWORD style = NtUserGetWindowLongW(hwnd, GWL_STYLE);
    if (style & WS_CHILD)
        return;
    winepc_send_destroy(hwnd);
}

BOOL WINEPC_WindowPosChanging(HWND hwnd, UINT swp_flags, BOOL shaped, const struct window_rects *rects)
{
    (void)hwnd;
    (void)swp_flags;
    (void)shaped;
    (void)rects;
    return TRUE;
}

void WINEPC_WindowPosChanged(HWND hwnd, HWND insert_after, HWND owner_hint, UINT swp_flags,
                             const struct window_rects *new_rects, struct window_surface *surface)
{
    const RECT *window_rect = &new_rects->window;
    INT w = window_rect->right - window_rect->left;
    INT h = window_rect->bottom - window_rect->top;
    HWND owner;
    DWORD style;
    (void)insert_after;
    (void)owner_hint;
    (void)surface;
    style = NtUserGetWindowLongW(hwnd, GWL_STYLE);
    if (style & WS_CHILD)
        return;
    /* Ownership for pc's window manager, which keeps an owned window stacked
     * above its owner so a modal dialog can't hide behind what it disables.
     *
     * Deliberately NOT owner_hint, even though it's right here: win32u falls
     * that back to "any window right below our top left corner" when a window
     * has no owner (a positioning hint for wayland subsurfaces). Taking it at
     * face value would make two independent top-levels that merely overlap
     * look like an owner/owned pair and pin one above the other forever.
     * GW_OWNER is the same call win32u makes two lines earlier, before its
     * fallback — outside the creation path, so it's safe to ask here. */
    owner = NtUserGetWindowRelative(hwnd, GW_OWNER);
    if (owner == hwnd)
        owner = 0;
    winepc_send_pos(hwnd, window_rect->left, window_rect->top, w, h, (INT)swp_flags, owner);
    if (swp_flags & WINE_SWP_FULLSCREEN)
        winepc_send_fullscreen(hwnd, TRUE);
}

UINT WINEPC_ShowWindow(HWND hwnd, INT cmd, RECT *rect, UINT swp)
{
    (void)rect;
    if (cmd == SW_MAXIMIZE)
        winepc_send_fullscreen(hwnd, TRUE);
    else if (cmd == SW_RESTORE || cmd == SW_SHOWNORMAL)
        winepc_send_fullscreen(hwnd, FALSE);
    return swp; /* let win32u continue */
}

void WINEPC_SetWindowText(HWND hwnd, LPCWSTR text)
{
    DWORD style = NtUserGetWindowLongW(hwnd, GWL_STYLE);
    char *utf8;
    if (style & WS_CHILD)
        return;
    utf8 = wchar_to_utf8(text, -1);
    if (!utf8) utf8 = hwnd_title_utf8(hwnd);
    winepc_send_title(hwnd, utf8 ? utf8 : "");
    free(utf8);
}

void WINEPC_SetCursor(HWND hwnd, HCURSOR handle)
{
    /* Map common stock cursors (OCR_*) to css/cursors.css names. */
    const char *name = "default";
    ICONINFO info;
    UNICODE_STRING module, res_name;
    WCHAR module_buf[MAX_PATH], res_buf[MAX_PATH];
    WORD res_id;

    (void)hwnd;
    if (!handle)
    {
        winepc_send_cursor(name);
        return;
    }

    module.Buffer = module_buf;
    module.MaximumLength = sizeof(module_buf) - sizeof(WCHAR);
    module.Length = 0;
    res_name.Buffer = res_buf;
    res_name.MaximumLength = sizeof(res_buf) - sizeof(WCHAR);
    res_name.Length = 0;
    memset(&info, 0, sizeof(info));
    if (NtUserGetIconInfo(handle, &info, &module, &res_name, NULL, 0))
    {
        /* Integer resource: Length==0 and Buffer holds the MAKEINTRESOURCE id. */
        if (!res_name.Length)
        {
            res_id = LOWORD(res_name.Buffer);
            switch (res_id)
            {
            case OCR_NORMAL:  name = "default"; break;
            case OCR_IBEAM:   name = "text"; break;
            case OCR_WAIT:    name = "wait"; break;
            case OCR_CROSS:   name = "crosshair"; break;
            case OCR_HAND:    name = "pointer"; break;
            case OCR_SIZEWE:  name = "col-resize"; break;
            case OCR_SIZENS:  name = "row-resize"; break;
            case OCR_SIZEALL: name = "move"; break;
            case OCR_NO:      name = "not-allowed"; break;
            default: break;
            }
        }
        if (info.hbmColor) NtGdiDeleteObjectApp(info.hbmColor);
        if (info.hbmMask) NtGdiDeleteObjectApp(info.hbmMask);
    }
    winepc_send_cursor(name);
}

LRESULT WINEPC_SysCommand(HWND hwnd, WPARAM wparam, LPARAM lparam, const POINT *pos)
{
    (void)lparam;
    (void)pos;
    switch (wparam & 0xfff0)
    {
    case SC_CLOSE:
        break;
    case SC_MAXIMIZE:
        winepc_send_fullscreen(hwnd, TRUE);
        break;
    case SC_RESTORE:
        winepc_send_fullscreen(hwnd, FALSE);
        break;
    }
    return -1; /* not handled — win32u default */
}
