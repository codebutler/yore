/*
 * wineyore.drv unixlib — open/read/write /dev/yorewm (BoxedWine char device).
 * Built as i386-unix/wineyore.so inside the Wine FS zip.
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
#include "yore.h"

WINE_DEFAULT_DEBUG_CHANNEL(yore);

static int s_devfd = -1;

BOOL yore_ensure(void)
{
    if (s_devfd >= 0) return TRUE;
    /* O_NONBLOCK once, at open. Two threads drain this fd — the dedicated
     * read_events thread and yore_surface_flush — and the old
     * fcntl(F_SETFL)/read/fcntl(restore) dance around every read raced between
     * them: one thread could restore blocking mode while the other was mid-
     * read, and a blocking read on /dev/yorewm holds the SAB turn and stalls the
     * whole emulator. (It never worked anyway — BoxedWine reads the flag from
     * the open node, so F_SETFL after the fact was silently ignored: every
     * "nonblocking" read logged nb=0.) */
    s_devfd = open("/dev/yorewm", O_RDWR | O_NONBLOCK | O_CLOEXEC);
    if (s_devfd < 0)
    {
        ERR("open(/dev/yorewm) failed errno=%d\n", errno);
        return FALSE;
    }
    TRACE("open(/dev/yorewm) ok fd=%d\n", s_devfd);
    return TRUE;
}

int yore_fd(void)
{
    return yore_ensure() ? s_devfd : -1;
}

void yore_shutdown(void)
{
    if (s_devfd < 0) return;
    close(s_devfd);
    s_devfd = -1;
}

INT yore_write(const void *buf, UINT len)
{
    ssize_t n;
    if (!yore_ensure()) return -1;
    n = write(s_devfd, buf, len);
    TRACE("yore_write len=%u => %d errno=%d\n", len, (int)n, n < 0 ? errno : 0);
    return (INT)n;
}

/* The device is always nonblocking (see yore_ensure) — `nonblock` is
 * kept for ABI shape only. A blocking read here would hold the /dev/yorewm SAB
 * turn, which is shared with the guest's own SURFACE_FLUSH writes. */
INT yore_read(void *buf, UINT len, BOOL nonblock)
{
    ssize_t n;
    (void)nonblock;
    if (!yore_ensure()) return -1;
    n = read(s_devfd, buf, len);
    if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) return 0;
    return (INT)n;
}

static NTSTATUS yore_open(void *args)
{
    struct yore_open_params *p = args;
    p->result = yore_ensure() ? 0 : -1;
    return STATUS_SUCCESS;
}

static NTSTATUS yore_close(void *args)
{
    (void)args;
    yore_shutdown();
    return STATUS_SUCCESS;
}

static NTSTATUS yore_unix_write(void *args)
{
    struct yore_write_params *p = args;
    const void *buf = (const void *)(ULONG_PTR)p->buf;
    p->result = yore_write(buf, p->len);
    return STATUS_SUCCESS;
}

static NTSTATUS yore_unix_read(void *args)
{
    struct yore_read_params *p = args;
    void *buf = (void *)(ULONG_PTR)p->buf;
    p->result = yore_read(buf, p->len, p->nonblock != 0);
    return STATUS_SUCCESS;
}

const unixlib_entry_t __wine_unix_call_funcs[] = {
    yore_driver_init,
    yore_open,
    yore_close,
    yore_unix_write,
    yore_unix_read,
    yore_read_events,
};

C_ASSERT(ARRAYSIZE(__wine_unix_call_funcs) == unix_funcs_count);
