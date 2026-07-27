/*
 * winepc.drv — register user_driver_funcs for the pc rootless host.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"
#include "winepc.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

static UINT WINEPC_UpdateDisplayDevices(const struct gdi_device_manager *manager, void *param)
{
    /* Single virtual monitor sized by the host desktop — host sends CHROME
     * resize when the pc desktop changes. Report a 1280×800 placeholder. */
    static const DWORD source_flags =
        DISPLAY_DEVICE_ATTACHED_TO_DESKTOP | DISPLAY_DEVICE_PRIMARY_DEVICE | DISPLAY_DEVICE_VGA_COMPATIBLE;
    static const DEVMODEW mode =
    {
        .dmSize = sizeof(DEVMODEW),
        .dmFields = DM_DISPLAYORIENTATION | DM_PELSWIDTH | DM_PELSHEIGHT | DM_BITSPERPEL |
                    DM_DISPLAYFLAGS | DM_DISPLAYFREQUENCY | DM_POSITION,
        .dmBitsPerPel = 32,
        .dmPelsWidth = 1280,
        .dmPelsHeight = 800,
        .dmDisplayFrequency = 60,
    };
    struct pci_id pci_id = {0};
    struct gdi_monitor monitor =
    {
        .rc_monitor = {0, 0, 1280, 800},
        .rc_work = {0, 0, 1280, 800},
    };
    UINT dpi = NtUserGetSystemDpiForProcess(NULL);
    DEVMODEW current = mode;

    manager->add_gpu(NULL, &pci_id, NULL, param);
    manager->add_source("Default", source_flags, dpi, param);
    manager->add_monitor(&monitor, param);
    manager->add_modes(&current, 1, &mode, param);
    return STATUS_SUCCESS;
}

static BOOL WINEPC_ProcessEvents(DWORD mask)
{
    /* Drain host→guest INPUT/CHROME from /dev/pcwm in a follow-up; for v1 the
     * host posts nothing until the PE is in the FS. Returning FALSE means
     * "no events" so win32u keeps polling. */
    (void)mask;
    return FALSE;
}

static const struct user_driver_funcs winepc_drv_funcs =
{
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

NTSTATUS winepc_driver_init(void *arg)
{
    (void)arg;
    winepc_pcwm_ensure(); /* best-effort; framed fallback if /dev/pcwm missing */
    __wine_set_user_driver(&winepc_drv_funcs, WINE_GDI_DRIVER_VERSION);
    TRACE("winepc user driver registered\n");
    return STATUS_SUCCESS;
}
