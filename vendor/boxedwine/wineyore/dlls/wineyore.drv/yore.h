/*
 * wineyore.drv — shared unix-side declarations.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_YORE_H
#define __WINE_YORE_H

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

/* unix_yore.c */
BOOL yore_ensure(void);
void yore_shutdown(void);
INT yore_write(const void *buf, UINT len);
INT yore_read(void *buf, UINT len, BOOL nonblock);
int yore_fd(void);

/* input.c */
BOOL YORE_ProcessEvents(DWORD mask);
/** Nonblocking drain of host→guest YORE (safe to call from flush / paint).
 *  Returns TRUE when at least one frame was read. */
BOOL yore_drain_host_events(void);
/** Dedicated drain thread body (unix_read_events); never returns. */
NTSTATUS yore_read_events(void *arg);

/* yore_io.c */
BOOL yore_send_create(HWND hwnd, HWND owner, DWORD style, DWORD exstyle, INT x, INT y, INT w,
                        INT h, const char *title_utf8);
BOOL yore_send_destroy(HWND hwnd);
BOOL yore_send_pos(HWND hwnd, INT x, INT y, INT w, INT h, INT flags, HWND owner);
BOOL yore_send_title(HWND hwnd, const char *title_utf8);
BOOL yore_send_cursor(const char *name_utf8);
BOOL yore_send_fullscreen(HWND hwnd, BOOL enter);
BOOL yore_send_surface_flush(HWND hwnd, INT x, INT y, INT w, INT h, INT pitch,
                               const BYTE *pixels, UINT nbytes);

/* window.c / surface.c */
BOOL YORE_CreateWindow(HWND hwnd);
void YORE_DestroyWindow(HWND hwnd);
void YORE_WindowPosChanged(HWND hwnd, HWND insert_after, HWND owner_hint, UINT swp_flags,
                             const struct window_rects *new_rects, struct window_surface *surface);
BOOL YORE_WindowPosChanging(HWND hwnd, UINT swp_flags, BOOL shaped, const struct window_rects *rects);
UINT YORE_ShowWindow(HWND hwnd, INT cmd, RECT *rect, UINT swp);
void YORE_SetWindowText(HWND hwnd, LPCWSTR text);
void YORE_SetCursor(HWND hwnd, HCURSOR handle);
LRESULT YORE_SysCommand(HWND hwnd, WPARAM wparam, LPARAM lparam, const POINT *pos);
BOOL YORE_CreateWindowSurface(HWND hwnd, BOOL layered, const RECT *surface_rect,
                                struct window_surface **surface);

/* init.c */
NTSTATUS yore_driver_init(void *arg);

#endif /* __WINE_YORE_H */
