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

/* Register /dev/pcwm with the message queue so QS_DRIVER wakes ProcessEvents. */
void winepc_register_queue_fd(void)
{
    HANDLE handle;
    int unix_fd;
    int ret;

    if (!winepc_pcwm_ensure()) return;
    unix_fd = winepc_pcwm_fd();
    if (unix_fd < 0) return;

    if (wine_server_fd_to_handle(unix_fd, GENERIC_READ | SYNCHRONIZE, 0, &handle))
    {
        ERR("Can't allocate handle for /dev/pcwm\n");
        return;
    }
    SERVER_START_REQ(set_queue_fd)
    {
        req->handle = wine_server_obj_handle(handle);
        ret = wine_server_call(req);
    }
    SERVER_END_REQ;
    NtClose(handle);
    if (ret == STATUS_ACCESS_DENIED)
        TRACE("queue fd already set\n");
    else if (ret)
        ERR("set_queue_fd failed %x\n", ret);
    else
        TRACE("registered /dev/pcwm as queue fd\n");
}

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
    /* Capture is owned by win32u once a button is down; pass the target hwnd. */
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

    /* hwnd i32, kind u16, flags u16, x i32, y i32, button i32, deltaY f64, vk i32, ch i32 */
    if (len < 36) return;
    hwnd = LongToHandle(pcwm_get_i32(p));
    kind = pcwm_get_u16(p + 4);
    flags = pcwm_get_u16(p + 6);
    x = pcwm_get_i32(p + 8);
    y = pcwm_get_i32(p + 12);
    button = pcwm_get_i32(p + 16);
    delta_y = pcwm_get_f64(p + 20);
    vk = pcwm_get_i32(p + 28);
    (void)pcwm_get_i32(p + 32); /* ch — WM_CHAR synthesized from keydown */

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
        /* Ignored — Wine synthesizes WM_CHAR from keydown. */
        break;
    default:
        TRACE("unknown input kind %u\n", kind);
        break;
    }
    (void)flags; /* DBL reserved; system synthesizes from click timing */
}

static void handle_chrome(const BYTE *p, UINT len)
{
    HWND hwnd;
    UINT16 action;
    INT w, h;

    if (len < 16) return;
    hwnd = LongToHandle(pcwm_get_i32(p));
    action = pcwm_get_u16(p + 4);
    w = pcwm_get_i32(p + 8);
    h = pcwm_get_i32(p + 12);
    (void)w;
    (void)h;

    switch (action)
    {
    case PCWM_CHROME_CLOSE:
        NtUserPostMessage(hwnd, WM_CLOSE, 0, 0);
        break;
    case PCWM_CHROME_MINIMIZE:
        NtUserShowWindow(hwnd, SW_MINIMIZE);
        break;
    case PCWM_CHROME_RESTORE:
        NtUserShowWindow(hwnd, SW_RESTORE);
        break;
    case PCWM_CHROME_RESIZE:
        /* Host already sized the view; guest POS follows from win32u. */
        break;
    default:
        break;
    }
}

static void handle_clipboard(const BYTE *p, UINT len)
{
    /* Host→guest CLIPBOARD paste — v1.1. Payload is length-prefixed UTF-8. */
    (void)p;
    (void)len;
}

BOOL WINEPC_ProcessEvents(DWORD mask)
{
    BYTE buf[4096];
    INT n;

    (void)mask;
    if (!winepc_pcwm_ensure()) return TRUE;

    for (;;)
    {
        const BYTE *p;
        UINT16 opcode;
        UINT32 payload;

        n = winepc_pcwm_read(buf, sizeof(buf), TRUE);
        if (n <= 0) break; /* 0 / EAGAIN → drained */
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

    /* TRUE = fully drained (X11/android contract). */
    return TRUE;
}
