/*
 * winepc.drv unixlib ABI — PE ↔ unix (.so) calls for /dev/pcwm.
 * Drop into a Wine tree next to unix_pcwm.c (see BUILD.md).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_WINEPC_UNIXLIB_H
#define __WINE_WINEPC_UNIXLIB_H

#include <stdarg.h>
#include "winternl.h"
#include "wine/unixlib.h"

enum winepc_funcs
{
    unix_init,
    unix_pcwm_open,
    unix_pcwm_close,
    unix_pcwm_write,
    unix_pcwm_read,
    unix_read_events,
    unix_funcs_count
};

#define WINEPC_CALL(func, params) WINE_UNIX_CALL(unix_##func, params)

struct pcwm_open_params
{
    INT result; /* 0 ok, -1 fail */
};

struct pcwm_close_params
{
    INT unused;
};

struct pcwm_write_params
{
    UINT64 buf; /* guest pointer */
    UINT32 len;
    INT result;
};

struct pcwm_read_params
{
    UINT64 buf;
    UINT32 len;
    INT nonblock;
    INT result;
};

#endif /* __WINE_WINEPC_UNIXLIB_H */
