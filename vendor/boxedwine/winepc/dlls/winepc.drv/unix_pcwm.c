/*
 * winepc.drv unixlib — open/read/write /dev/pcwm (BoxedWine char device).
 * Built as i386-unix/winepc.so inside the Wine FS zip.
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include "unixlib.h"
#include "wine/debug.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

static int pcwm_fd = -1;

static NTSTATUS winepc_pcwm_open(void *args)
{
    struct pcwm_open_params *p = args;
    if (pcwm_fd >= 0)
    {
        p->result = 0;
        return STATUS_SUCCESS;
    }
    pcwm_fd = open("/dev/pcwm", O_RDWR | O_CLOEXEC);
    p->result = pcwm_fd >= 0 ? 0 : -1;
    if (pcwm_fd < 0)
        ERR("open(/dev/pcwm) failed errno=%d\n", errno);
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_pcwm_close(void *args)
{
    (void)args;
    if (pcwm_fd >= 0)
    {
        close(pcwm_fd);
        pcwm_fd = -1;
    }
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_pcwm_write(void *args)
{
    struct pcwm_write_params *p = args;
    const void *buf = (const void *)(ULONG_PTR)p->buf;
    ssize_t n;
    if (pcwm_fd < 0)
    {
        p->result = -1;
        return STATUS_SUCCESS;
    }
    n = write(pcwm_fd, buf, p->len);
    p->result = (INT)n;
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_pcwm_read(void *args)
{
    struct pcwm_read_params *p = args;
    void *buf = (void *)(ULONG_PTR)p->buf;
    ssize_t n;
    if (pcwm_fd < 0)
    {
        p->result = -1;
        return STATUS_SUCCESS;
    }
    if (p->nonblock)
    {
        int flags = fcntl(pcwm_fd, F_GETFL, 0);
        fcntl(pcwm_fd, F_SETFL, flags | O_NONBLOCK);
        n = read(pcwm_fd, buf, p->len);
        fcntl(pcwm_fd, F_SETFL, flags);
        if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
        {
            p->result = 0;
            return STATUS_SUCCESS;
        }
    }
    else
        n = read(pcwm_fd, buf, p->len);
    p->result = (INT)n;
    return STATUS_SUCCESS;
}

const unixlib_entry_t __wine_unix_call_funcs[] = {
    winepc_pcwm_open,
    winepc_pcwm_close,
    winepc_pcwm_write,
    winepc_pcwm_read,
};

C_ASSERT(ARRAYSIZE(__wine_unix_call_funcs) == unix_funcs_count);
