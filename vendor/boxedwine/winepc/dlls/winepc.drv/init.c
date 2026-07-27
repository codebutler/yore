/*
 * winepc.drv — register user_driver_funcs for the pc rootless host.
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
#include "unixlib.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

BOOL winepc_pcwm_ensure(void);
void winepc_pcwm_shutdown(void);

BOOL CDECL WINEPC_CreateWindow(HWND hwnd);
void CDECL WINEPC_DestroyWindow(HWND hwnd);
void CDECL WINEPC_WindowPosChanged(HWND hwnd, HWND insert_after, UINT swp_flags, const RECT *window_rect,
                                   const RECT *client_rect, const RECT *visible_rect,
                                   const RECT *valid_rects, struct window_surface *surface);
BOOL CDECL WINEPC_ShowWindow(HWND hwnd, INT cmd, RECT *rect, UINT swp);
void CDECL WINEPC_SetWindowText(HWND hwnd, LPCWSTR text);
void CDECL WINEPC_SetCursor(HCURSOR handle);
LRESULT CDECL WINEPC_SysCommand(HWND hwnd, WPARAM wparam, LPARAM lparam);
struct window_surface *CDECL WINEPC_CreateWindowSurface(HWND hwnd, BOOL layered, const RECT *surface_rect,
                                                        struct window_surface *old);

static void CDECL WINEPC_UpdateDisplayDevices(const struct gdi_device_manager *manager, BOOL force,
                                              void *param)
{
    /* Single virtual monitor sized by the host desktop — host sends CHROME
     * resize when the pc desktop changes. Report a 1280×800 placeholder. */
    static const struct gdi_gpu gpu = {.id = 0, .name = {'p', 'c', 0}};
    static struct gdi_adapter adapter = {.id = 0};
    static struct gdi_monitor monitor;
    (void)force;
    (void)param;
    memset(&monitor, 0, sizeof(monitor));
    SetRect(&monitor.rc_monitor, 0, 0, 1280, 800);
    SetRect(&monitor.rc_work, 0, 0, 1280, 800);
    manager->add_gpu(&gpu, param);
    manager->add_adapter(&adapter, param);
    manager->add_monitor(&monitor, param);
}

static BOOL CDECL WINEPC_WindowPosChanging(HWND hwnd, HWND insert_after, UINT swp_flags,
                                           const RECT *window_rect, const RECT *client_rect,
                                           RECT *visible_rect, struct window_surface **surface)
{
    (void)hwnd;
    (void)insert_after;
    (void)swp_flags;
    (void)window_rect;
    (void)client_rect;
    *visible_rect = *window_rect;
    (void)surface;
    return TRUE;
}

static BOOL CDECL WINEPC_ProcessEvents(DWORD mask)
{
    /* Drain host→guest INPUT/CHROME from /dev/pcwm in a follow-up; for v1 the
     * host posts nothing until the PE is in the FS. Returning FALSE means
     * "no events" so win32u keeps polling. */
    (void)mask;
    return FALSE;
}

static const struct user_driver_funcs winepc_drv_funcs = {
    .pUpdateDisplayDevices = WINEPC_UpdateDisplayDevices,
    .pCreateWindow = WINEPC_CreateWindow,
    .pDestroyWindow = WINEPC_DestroyWindow,
    .pWindowPosChanging = WINEPC_WindowPosChanging,
    .pWindowPosChanged = WINEPC_WindowPosChanged,
    .pShowWindow = WINEPC_ShowWindow,
    .pSetWindowText = WINEPC_SetWindowText,
    .pSetCursor = WINEPC_SetCursor,
    .pSysCommand = WINEPC_SysCommand,
    .pCreateWindowSurface = WINEPC_CreateWindowSurface,
    .pProcessEvents = WINEPC_ProcessEvents,
};

static BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, LPVOID reserved)
{
    (void)reserved;
    switch (reason)
    {
    case DLL_PROCESS_ATTACH:
        DisableThreadLibraryCalls(instance);
        if (__wine_init_unix_call())
            return FALSE;
        winepc_pcwm_ensure();
        __wine_set_user_driver(&winepc_drv_funcs, WINE_GDI_DRIVER_VERSION);
        TRACE("winepc.drv registered\n");
        break;
    case DLL_PROCESS_DETACH:
        winepc_pcwm_shutdown();
        break;
    }
    return TRUE;
}
