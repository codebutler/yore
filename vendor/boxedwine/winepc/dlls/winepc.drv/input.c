/*
 * winepc.drv — drain host→guest INPUT / CHROME / CLIPBOARD from /dev/pcwm
 * and inject via NtUserSendHardwareInput (android/wayland pattern).
 *
 * Copyright 2026 pc contributors
 * License: LGPL-2.1+ (Wine)
 */

#if 0
#pragma makedep unix
#endif

#include "config.h"

#include <stdlib.h>
#include <string.h>

#include "winepc.h"
#include "pcwm_codec.h"
#include "wine/server.h"

WINE_DEFAULT_DEBUG_CHANNEL(winepc);

enum
{
    PCWM_INPUT_DOWN = 1,
    PCWM_INPUT_UP = 2,
    PCWM_INPUT_MOVE = 3,
    PCWM_INPUT_WHEEL = 4,
    PCWM_INPUT_KEYDOWN = 5,
    PCWM_INPUT_KEYUP = 6,
    PCWM_INPUT_KEYPRESS = 7,
};

enum
{
    PCWM_CHROME_CLOSE = 1,
    PCWM_CHROME_MINIMIZE = 2,
    PCWM_CHROME_RESTORE = 3,
    PCWM_CHROME_RESIZE = 4,
    PCWM_CHROME_MOVE = 5,
};

#define PCWM_INPUT_FLAG_ABS 1
#define PCWM_INPUT_FLAG_DBL 2

static inline INT32 pcwm_get_i32(const BYTE *p)
{
    return (INT32)((UINT32)p[0] | ((UINT32)p[1] << 8) | ((UINT32)p[2] << 16) | ((UINT32)p[3] << 24));
}

static inline UINT16 pcwm_get_u16(const BYTE *p)
{
    return (UINT16)((UINT32)p[0] | ((UINT32)p[1] << 8));
}

static inline double pcwm_get_f64(const BYTE *p)
{
    union
    {
        UINT64 u;
        double d;
    } v;
    v.u = (UINT64)p[0] | ((UINT64)p[1] << 8) | ((UINT64)p[2] << 16) | ((UINT64)p[3] << 24) |
          ((UINT64)p[4] << 32) | ((UINT64)p[5] << 40) | ((UINT64)p[6] << 48) | ((UINT64)p[7] << 56);
    return v.d;
}

/*
 * Do NOT set_queue_fd(/dev/pcwm). BoxedWine ST polls that fd via SAB rounds;
 * wineserver waiting on it deadlocks the single emulator thread before any
 * HWND is created (boot hangs after "Launching wine putty.exe"). Input is
 * drained from surface flush (caret/paint) and from pProcessEvents when
 * win32u calls it for other reasons.
 */

static void send_mouse(HWND hwnd, INT x, INT y, DWORD flags, DWORD data)
{
    INPUT input = {0};

    input.type = INPUT_MOUSE;
    input.mi.dx = x;
    input.mi.dy = y;
    input.mi.mouseData = data;
    input.mi.dwFlags = flags | MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
    input.mi.time = 0;

    if (hwnd && (flags & (MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_RIGHTDOWN | MOUSEEVENTF_MIDDLEDOWN)))
    {
        RECT rect;
        SetRect(&rect, x, y, x + 1, y + 1);
        SERVER_START_REQ(update_window_zorder)
        {
            req->window = wine_server_user_handle(hwnd);
            req->rect = wine_server_rectangle(rect);
            wine_server_call(req);
        }
        SERVER_END_REQ;
    }
    NtUserSendHardwareInput(hwnd, 0, &input, 0);
}

static void handle_input(const BYTE *p, UINT len)
{
    HWND hwnd;
    UINT16 kind, flags;
    INT x, y, button, vk;
    double delta_y;
    DWORD mf = 0;
    WORD scan;

    if (len < 36) return;
    hwnd = LongToHandle(pcwm_get_i32(p));
    kind = pcwm_get_u16(p + 4);
    flags = pcwm_get_u16(p + 6);
    x = pcwm_get_i32(p + 8);
    y = pcwm_get_i32(p + 12);
    button = pcwm_get_i32(p + 16);
    delta_y = pcwm_get_f64(p + 20);
    vk = pcwm_get_i32(p + 28);
    (void)pcwm_get_i32(p + 32);

    if (!(flags & PCWM_INPUT_FLAG_ABS) && hwnd)
    {
        RECT rc;
        if (NtUserGetWindowRect(hwnd, &rc, NtUserGetWinMonitorDpi(hwnd, MDT_RAW_DPI)))
        {
            x += rc.left;
            y += rc.top;
        }
    }

    switch (kind)
    {
    case PCWM_INPUT_MOVE:
        send_mouse(hwnd, x, y, 0, 0);
        break;
    case PCWM_INPUT_DOWN:
        if (button == 1) mf = MOUSEEVENTF_MIDDLEDOWN;
        else if (button == 2) mf = MOUSEEVENTF_RIGHTDOWN;
        else mf = MOUSEEVENTF_LEFTDOWN;
        send_mouse(hwnd, x, y, mf, 0);
        break;
    case PCWM_INPUT_UP:
        if (button == 1) mf = MOUSEEVENTF_MIDDLEUP;
        else if (button == 2) mf = MOUSEEVENTF_RIGHTUP;
        else mf = MOUSEEVENTF_LEFTUP;
        send_mouse(hwnd, x, y, mf, 0);
        break;
    case PCWM_INPUT_WHEEL:
    {
        INT notches = 0;
        if (delta_y > 0) notches = -1;
        else if (delta_y < 0) notches = 1;
        if (notches)
            send_mouse(hwnd, x, y, MOUSEEVENTF_WHEEL, (DWORD)(notches * WHEEL_DELTA));
        break;
    }
    case PCWM_INPUT_KEYDOWN:
    case PCWM_INPUT_KEYUP:
    {
        INPUT input = {0};
        if (!vk) return;
        scan = (WORD)NtUserMapVirtualKeyEx((UINT)vk, MAPVK_VK_TO_VSC_EX, 0);
        input.type = INPUT_KEYBOARD;
        input.ki.wVk = (WORD)vk;
        input.ki.wScan = scan & 0xff;
        input.ki.dwFlags = (scan & ~0xff) ? KEYEVENTF_EXTENDEDKEY : 0;
        if (kind == PCWM_INPUT_KEYUP) input.ki.dwFlags |= KEYEVENTF_KEYUP;
        NtUserSendHardwareInput(0, 0, &input, 0);
        break;
    }
    case PCWM_INPUT_KEYPRESS:
        break;
    default:
        TRACE("unknown input kind %u\n", kind);
        break;
    }
    (void)flags;
}

static void handle_chrome(const BYTE *p, UINT len)
{
    HWND hwnd;
    UINT16 action;
    INT x, y, w, h;

    /* hwnd i32, action u16, flags u16, x i32, y i32, w i32, h i32 */
    if (len < 24) return;
    hwnd = LongToHandle(pcwm_get_i32(p));
    action = pcwm_get_u16(p + 4);
    x = pcwm_get_i32(p + 8);
    y = pcwm_get_i32(p + 12);
    w = pcwm_get_i32(p + 16);
    h = pcwm_get_i32(p + 20);

    /*
     * EVERY call here must be asynchronous. This runs on the drain thread,
     * which never owns the window: cross-thread NtUserSetWindowPos and
     * NtUserShowWindow both fall through to a BLOCKING inter-thread
     * send_message(WM_WINE_SETWINDOWPOS / WM_WINE_SHOWWINDOW), and the drain
     * thread is the only thing feeding this guest input — so it blocks, stops
     * draining, and the app goes deaf. A single window drag did exactly that:
     * reads froze on the first CHROME move and never resumed while the guest
     * happily kept painting.
     *
     * SWP_ASYNCWINDOWPOS and NtUserShowWindowAsync are the documented escapes
     * (both route through NtUserSendNotifyMessage instead), and WM_CLOSE was
     * already posted rather than sent.
     */
    switch (action)
    {
    case PCWM_CHROME_CLOSE:
        NtUserPostMessage(hwnd, WM_CLOSE, 0, 0);
        break;
    case PCWM_CHROME_MINIMIZE:
        NtUserShowWindowAsync(hwnd, SW_MINIMIZE);
        break;
    case PCWM_CHROME_RESTORE:
        NtUserShowWindowAsync(hwnd, SW_RESTORE);
        break;
    case PCWM_CHROME_RESIZE:
        if (w > 0 && h > 0)
            NtUserSetWindowPos(hwnd, 0, 0, 0, w, h,
                               SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        break;
    case PCWM_CHROME_MOVE:
        /* Host-driven native caption drag — keep guest HWND in sync. */
        NtUserSetWindowPos(hwnd, 0, x, y, 0, 0,
                           SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS);
        break;
    default:
        break;
    }
}

static void handle_clipboard(const BYTE *p, UINT len)
{
    (void)p;
    (void)len;
}

BOOL winepc_drain_host_events(void)
{
    BYTE buf[4096];
    BOOL any = FALSE;
    INT n;

    if (!winepc_pcwm_ensure()) return FALSE;

    for (;;)
    {
        const BYTE *p;
        UINT16 opcode;
        UINT32 payload;

        n = winepc_pcwm_read(buf, sizeof(buf), TRUE);
        if (n <= 0) break;
        any = TRUE;
        if (n < (INT)PCWM_HDR) continue;
        if (pcwm_get_i32(buf) != (INT32)PCWM_MAGIC) continue;
        if (pcwm_get_u16(buf + 4) != PCWM_VERSION) continue;
        opcode = pcwm_get_u16(buf + 6);
        payload = (UINT32)pcwm_get_i32(buf + 8);
        if ((UINT)n < PCWM_HDR + payload) continue;
        p = buf + PCWM_HDR;

        switch (opcode)
        {
        case PCWM_H2G_INPUT:
            handle_input(p, payload);
            break;
        case PCWM_H2G_CHROME:
            handle_chrome(p, payload);
            break;
        case PCWM_H2G_CLIPBOARD:
            handle_clipboard(p, payload);
            break;
        default:
            TRACE("ignored h2g opcode %u\n", opcode);
            break;
        }
    }

    return any;
}

BOOL WINEPC_ProcessEvents(DWORD mask)
{
    (void)mask;
    winepc_drain_host_events();
    return TRUE;
}

/*
 * Dedicated host→guest event thread (started from DllMain — see the comment
 * there for why pProcessEvents and the flush-time drain are not enough).
 *
 * Polls rather than blocks: a blocking read holds the /dev/pcwm SAB turn, and
 * that turn is shared with the guest's own SURFACE_FLUSH writes, so a blocked
 * reader stalls painting for the whole emulator. Idle polling is cheap (one
 * SAB round that the host answers immediately); back off to IDLE_SLEEP_US when
 * nothing is arriving and tighten to BUSY_SLEEP_US right after a frame so a
 * drag or a key repeat streams smoothly.
 */
#define WINEPC_IDLE_SLEEP_US 20000
#define WINEPC_BUSY_SLEEP_US 4000

NTSTATUS winepc_read_events(void *arg)
{
    (void)arg;

    if (!winepc_pcwm_ensure()) return STATUS_SUCCESS;

    for (;;)
    {
        LARGE_INTEGER timeout;
        BOOL busy = winepc_drain_host_events();

        timeout.QuadPart = -10LL * (busy ? WINEPC_BUSY_SLEEP_US : WINEPC_IDLE_SLEEP_US);
        NtDelayExecution(FALSE, &timeout);
    }

    return STATUS_SUCCESS;
}
