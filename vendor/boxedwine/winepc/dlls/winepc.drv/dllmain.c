/*
 * winepc.drv PE entry — loads unixlib and registers the user driver.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#include <stdarg.h>
#include "windef.h"
#include "winbase.h"
#include "wine/debug.h"
#include "unixlib.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

/*
 * Host→guest events (mouse / keys / chrome) arrive on /dev/pcwm, which cannot
 * be handed to wineserver via set_queue_fd: that SAB device is polled through
 * the same turn the guest uses for SURFACE_FLUSH writes, and a wineserver poll
 * on it wedges the single-threaded emulator before any HWND exists.
 *
 * Without a queue fd the server never sets QS_DRIVER, and win32u calls
 * pProcessEvents ONLY when that bit is set (dlls/win32u/message.c,
 * process_driver_events) — so the driver's ProcessEvents hook never runs. Read
 * a dedicated thread instead, exactly like winewayland.drv's read_events
 * thread: it drains the device and injects hardware input regardless of what
 * the app's message loop is doing. Draining from surface flush alone meant
 * input only moved while the guest happened to be painting — an app sitting on
 * a static modal dialog (no caret, no animation) never saw a single click.
 */
static DWORD WINAPI winepc_read_events_thread(void *arg)
{
    (void)arg;
    WINEPC_CALL(read_events, NULL);
    return 0;
}

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, void *reserved)
{
    DWORD tid;

    (void)reserved;
    if (reason != DLL_PROCESS_ATTACH) return TRUE;

    DisableThreadLibraryCalls(instance);
    if (__wine_init_unix_call()) return FALSE;
    if (WINEPC_CALL(init, NULL)) return FALSE;
    CloseHandle(CreateThread(NULL, 0, winepc_read_events_thread, NULL, 0, &tid));
    TRACE("winepc.drv unix driver registered\n");
    return TRUE;
}
