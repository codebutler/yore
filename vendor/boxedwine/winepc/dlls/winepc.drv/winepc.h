/*
 * winepc.drv — shared unix-side declarations.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_WINEPC_H
#define __WINE_WINEPC_H

#include <stdarg.h>
#include "ntstatus.h"
#define WIN32_NO_STATUS
#include "windef.h"
#include "winbase.h"
#include "wingdi.h"
#include "winuser.h"
#include "ntgdi.h"
#include "ntuser.h"
#include "wine/gdi_driver.h"
#include "wine/debug.h"

/* unix_pcwm.c */
BOOL winepc_pcwm_ensure(void);
void winepc_pcwm_shutdown(void);
INT winepc_pcwm_write(const void *buf, UINT len);
INT winepc_pcwm_read(void *buf, UINT len, BOOL nonblock);
int winepc_pcwm_fd(void);

/* input.c */
BOOL WINEPC_ProcessEvents(DWORD mask);
/** Nonblocking drain of host→guest PCWM (safe to call from flush / paint).
 *  Returns TRUE when at least one frame was read. */
BOOL winepc_drain_host_events(void);
/** Dedicated drain thread body (unix_read_events); never returns. */
NTSTATUS winepc_read_events(void *arg);

/* pcwm_io.c */
BOOL winepc_send_create(HWND hwnd, HWND owner, DWORD style, DWORD exstyle, INT x, INT y, INT w,
                        INT h, const char *title_utf8);
BOOL winepc_send_destroy(HWND hwnd);
BOOL winepc_send_pos(HWND hwnd, INT x, INT y, INT w, INT h, INT flags, HWND owner);
BOOL winepc_send_title(HWND hwnd, const char *title_utf8);
BOOL winepc_send_cursor(const char *name_utf8);
BOOL winepc_send_fullscreen(HWND hwnd, BOOL enter);
BOOL winepc_send_surface_flush(HWND hwnd, INT x, INT y, INT w, INT h, INT pitch,
                               const BYTE *pixels, UINT nbytes);

/* window.c / surface.c */
BOOL WINEPC_CreateWindow(HWND hwnd);
void WINEPC_DestroyWindow(HWND hwnd);
void WINEPC_WindowPosChanged(HWND hwnd, HWND insert_after, HWND owner_hint, UINT swp_flags,
                             const struct window_rects *new_rects, struct window_surface *surface);
BOOL WINEPC_WindowPosChanging(HWND hwnd, UINT swp_flags, BOOL shaped, const struct window_rects *rects);
UINT WINEPC_ShowWindow(HWND hwnd, INT cmd, RECT *rect, UINT swp);
void WINEPC_SetWindowText(HWND hwnd, LPCWSTR text);
void WINEPC_SetCursor(HWND hwnd, HCURSOR handle);
LRESULT WINEPC_SysCommand(HWND hwnd, WPARAM wparam, LPARAM lparam, const POINT *pos);
BOOL WINEPC_CreateWindowSurface(HWND hwnd, BOOL layered, const RECT *surface_rect,
                                struct window_surface **surface);

/* init.c */
NTSTATUS winepc_driver_init(void *arg);

#endif /* __WINE_WINEPC_H */
