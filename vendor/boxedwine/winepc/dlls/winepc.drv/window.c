/*
 * winepc.drv — windowing hooks (user_driver_funcs subset for GDI rootless v1).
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

/* Declared in pcwm_io.c */
BOOL winepc_pcwm_ensure(void);
BOOL winepc_send_create(HWND hwnd, HWND parent, DWORD style, DWORD exstyle, INT x, INT y, INT w,
                        INT h, const char *title_utf8);
BOOL winepc_send_destroy(HWND hwnd);
BOOL winepc_send_pos(HWND hwnd, INT x, INT y, INT w, INT h, INT flags);
BOOL winepc_send_title(HWND hwnd, const char *title_utf8);
BOOL winepc_send_cursor(const char *name_utf8);
BOOL winepc_send_fullscreen(HWND hwnd, BOOL enter);

static char *hwnd_title_utf8(HWND hwnd)
{
    WCHAR wbuf[256];
    char *utf8;
    int n, nbytes;
    n = GetWindowTextW(hwnd, wbuf, ARRAY_SIZE(wbuf));
    if (n < 0)
        n = 0;
    nbytes = WideCharToMultiByte(CP_UTF8, 0, wbuf, n, NULL, 0, NULL, NULL);
    utf8 = HeapAlloc(GetProcessHeap(), 0, nbytes + 1);
    if (!utf8)
        return NULL;
    WideCharToMultiByte(CP_UTF8, 0, wbuf, n, utf8, nbytes, NULL, NULL);
    utf8[nbytes] = 0;
    return utf8;
}

BOOL CDECL WINEPC_CreateWindow(HWND hwnd)
{
    HWND parent;
    DWORD style, exstyle;
    RECT rc;
    char *title;
    INT w, h;

    if (!winepc_pcwm_ensure())
        return TRUE; /* allow create even if host idle — framed fallback */

    parent = GetAncestor(hwnd, GA_PARENT);
    if (parent == GetDesktopWindow())
        parent = 0;
    style = GetWindowLongW(hwnd, GWL_STYLE);
    exstyle = GetWindowLongW(hwnd, GWL_EXSTYLE);
    GetWindowRect(hwnd, &rc);
    w = rc.right - rc.left;
    h = rc.bottom - rc.top;
    title = hwnd_title_utf8(hwnd);
    winepc_send_create(hwnd, parent, style, exstyle, rc.left, rc.top, w > 0 ? w : 320,
                       h > 0 ? h : 240, title ? title : "");
    HeapFree(GetProcessHeap(), 0, title);
    return TRUE;
}

void CDECL WINEPC_DestroyWindow(HWND hwnd)
{
    winepc_send_destroy(hwnd);
}

void CDECL WINEPC_WindowPosChanged(HWND hwnd, HWND insert_after, UINT swp_flags, const RECT *window_rect,
                                   const RECT *client_rect, const RECT *visible_rect,
                                   const RECT *valid_rects, struct window_surface *surface)
{
    INT w = window_rect->right - window_rect->left;
    INT h = window_rect->bottom - window_rect->top;
    (void)insert_after;
    (void)client_rect;
    (void)visible_rect;
    (void)valid_rects;
    (void)surface;
    winepc_send_pos(hwnd, window_rect->left, window_rect->top, w, h, (INT)swp_flags);
}

BOOL CDECL WINEPC_ShowWindow(HWND hwnd, INT cmd, RECT *rect, UINT swp)
{
    (void)rect;
    (void)swp;
    if (cmd == SW_SHOWMAXIMIZED || cmd == SW_MAXIMIZE)
        winepc_send_fullscreen(hwnd, TRUE);
    else if (cmd == SW_RESTORE || cmd == SW_SHOWNORMAL)
        winepc_send_fullscreen(hwnd, FALSE);
    return TRUE; /* let win32u continue */
}

void CDECL WINEPC_SetWindowText(HWND hwnd, LPCWSTR text)
{
    char *utf8;
    int nbytes;
    (void)text;
    utf8 = hwnd_title_utf8(hwnd);
    if (!utf8 && text)
    {
        nbytes = WideCharToMultiByte(CP_UTF8, 0, text, -1, NULL, 0, NULL, NULL);
        utf8 = HeapAlloc(GetProcessHeap(), 0, nbytes);
        if (utf8)
            WideCharToMultiByte(CP_UTF8, 0, text, -1, utf8, nbytes, NULL, NULL);
    }
    winepc_send_title(hwnd, utf8 ? utf8 : "");
    HeapFree(GetProcessHeap(), 0, utf8);
}

void CDECL WINEPC_SetCursor(HCURSOR handle)
{
    /* Map common stock cursors to css/cursors.css names. */
    const char *name = "default";
    if (handle == LoadCursorW(0, (LPCWSTR)IDC_ARROW))
        name = "default";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_IBEAM))
        name = "text";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_WAIT))
        name = "wait";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_CROSS))
        name = "crosshair";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_HAND))
        name = "pointer";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_SIZEWE))
        name = "col-resize";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_SIZENS))
        name = "row-resize";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_SIZEALL))
        name = "move";
    else if (handle == LoadCursorW(0, (LPCWSTR)IDC_NO))
        name = "not-allowed";
    winepc_send_cursor(name);
}

LRESULT CDECL WINEPC_SysCommand(HWND hwnd, WPARAM wparam, LPARAM lparam)
{
    (void)lparam;
    switch (wparam & 0xfff0)
    {
    case SC_CLOSE:
        /* Host CHROME close → DefWindowProc path; guest already posts WM_CLOSE
         * when it receives CHROME. Nothing extra here. */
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
