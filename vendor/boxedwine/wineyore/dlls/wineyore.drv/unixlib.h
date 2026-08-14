/*
 * wineyore.drv unixlib ABI — PE ↔ unix (.so) calls for /dev/yorewm.
 * Drop into a Wine tree next to unix_yore.c (see BUILD.md).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */
#ifndef __WINE_YORE_UNIXLIB_H
#define __WINE_YORE_UNIXLIB_H

#include <stdarg.h>
#include "winternl.h"
#include "wine/unixlib.h"

enum yore_funcs
{
    unix_init,
    unix_yore_open,
    unix_yore_close,
    unix_yore_write,
    unix_yore_read,
    unix_read_events,
    unix_funcs_count
};

#define YORE_CALL(func, params) WINE_UNIX_CALL(unix_##func, params)

struct yore_open_params
{
    INT result; /* 0 ok, -1 fail */
};

struct yore_close_params
{
    INT unused;
};

struct yore_write_params
{
    UINT64 buf; /* guest pointer */
    UINT32 len;
    INT result;
};

struct yore_read_params
{
    UINT64 buf;
    UINT32 len;
    INT nonblock;
    INT result;
};

#endif /* __WINE_YORE_UNIXLIB_H */
