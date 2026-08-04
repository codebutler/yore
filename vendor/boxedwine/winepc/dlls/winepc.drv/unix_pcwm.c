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

#include "ntstatus.h"
#define WIN32_NO_STATUS
#include "winternl.h"
#include "wine/debug.h"

#include "unixlib.h"
#include "winepc.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

static int pcwm_fd = -1;

BOOL winepc_pcwm_ensure(void)
{
    if (pcwm_fd >= 0) return TRUE;
    pcwm_fd = open("/dev/pcwm", O_RDWR | O_CLOEXEC);
    if (pcwm_fd < 0)
    {
        ERR("open(/dev/pcwm) failed errno=%d\n", errno);
        return FALSE;
    }
    return TRUE;
}

int winepc_pcwm_fd(void)
{
    return winepc_pcwm_ensure() ? pcwm_fd : -1;
}

void winepc_pcwm_shutdown(void)
{
    if (pcwm_fd < 0) return;
    close(pcwm_fd);
    pcwm_fd = -1;
}

INT winepc_pcwm_write(const void *buf, UINT len)
{
    ssize_t n;
    if (!winepc_pcwm_ensure()) return -1;
    n = write(pcwm_fd, buf, len);
    return (INT)n;
}

INT winepc_pcwm_read(void *buf, UINT len, BOOL nonblock)
{
    ssize_t n;
    if (!winepc_pcwm_ensure()) return -1;
    if (nonblock)
    {
        int flags = fcntl(pcwm_fd, F_GETFL, 0);
        fcntl(pcwm_fd, F_SETFL, flags | O_NONBLOCK);
        n = read(pcwm_fd, buf, len);
        fcntl(pcwm_fd, F_SETFL, flags);
        if (n < 0 && errno == EAGAIN) return 0;
    }
    else
        n = read(pcwm_fd, buf, len);
    return (INT)n;
}

static NTSTATUS winepc_pcwm_open(void *args)
{
    struct pcwm_open_params *p = args;
    p->result = winepc_pcwm_ensure() ? 0 : -1;
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_pcwm_close(void *args)
{
    (void)args;
    winepc_pcwm_shutdown();
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_unix_pcwm_write(void *args)
{
    struct pcwm_write_params *p = args;
    const void *buf = (const void *)(ULONG_PTR)p->buf;
    p->result = winepc_pcwm_write(buf, p->len);
    return STATUS_SUCCESS;
}

static NTSTATUS winepc_unix_pcwm_read(void *args)
{
    struct pcwm_read_params *p = args;
    void *buf = (void *)(ULONG_PTR)p->buf;
    p->result = winepc_pcwm_read(buf, p->len, p->nonblock != 0);
    return STATUS_SUCCESS;
}

const unixlib_entry_t __wine_unix_call_funcs[] = {
    winepc_driver_init,
    winepc_pcwm_open,
    winepc_pcwm_close,
    winepc_unix_pcwm_write,
    winepc_unix_pcwm_read,
    winepc_read_events,
};

C_ASSERT(ARRAYSIZE(__wine_unix_call_funcs) == unix_funcs_count);
