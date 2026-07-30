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

BOOL WINAPI DllMain(HINSTANCE instance, DWORD reason, void *reserved)
{
    (void)reserved;
    if (reason != DLL_PROCESS_ATTACH) return TRUE;

    DisableThreadLibraryCalls(instance);
    if (__wine_init_unix_call()) return FALSE;
    if (WINEPC_CALL(init, NULL)) return FALSE;
    TRACE("winepc.drv unix driver registered\n");
    return TRUE;
}
