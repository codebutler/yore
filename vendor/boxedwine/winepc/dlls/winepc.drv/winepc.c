/*
 * winepc.drv — skeleton Wine user driver for the pc desktop (rootless).
 *
 * NOT a complete driver. Documents the hook surface and /dev/pcwm open path
 * for the real i386 build (see ../BUILD.md). Compiling this file outside a
 * Wine tree is unsupported.
 *
 * License: LGPL (Wine) for the eventual in-tree driver; this stub is
 * documentation-shaped source shipped with pc.
 */

#include <stdint.h>
#include <fcntl.h>
#include <unistd.h>

/* Opaque: real driver uses wine/gdi_driver.h user_driver_funcs. */
struct winepc_device {
    int pcwm_fd;
};

static struct winepc_device g_dev = { .pcwm_fd = -1 };

int winepc_open_device(void)
{
    if (g_dev.pcwm_fd >= 0)
        return 0;
    g_dev.pcwm_fd = open("/dev/pcwm", O_RDWR | O_CLOEXEC);
    return g_dev.pcwm_fd >= 0 ? 0 : -1;
}

void winepc_close_device(void)
{
    if (g_dev.pcwm_fd >= 0) {
        close(g_dev.pcwm_fd);
        g_dev.pcwm_fd = -1;
    }
}

/* Write a raw PCWM frame (already encoded by the PE side / unixlib). */
int winepc_pcwm_write(const void *buf, int len)
{
    if (g_dev.pcwm_fd < 0 && winepc_open_device() < 0)
        return -1;
    return (int)write(g_dev.pcwm_fd, buf, (size_t)len);
}

int winepc_pcwm_read(void *buf, int len)
{
    if (g_dev.pcwm_fd < 0 && winepc_open_device() < 0)
        return -1;
    return (int)read(g_dev.pcwm_fd, buf, (size_t)len);
}

/*
 * Required user_driver_funcs for GDI rootless v1 (implement in Wine tree):
 *   pUpdateDisplayDevices / pChangeDisplaySettings
 *   pCreateDesktop / pSetDesktopWindow
 *   pCreateWindow / pDestroyWindow
 *   pShowWindow / pWindowPosChanging / pWindowPosChanged
 *   pSetWindowText / pSetWindowIcons
 *   pSetParent / pSetCapture / pActivateWindow
 *   pProcessEvents
 *   pCreateWindowSurface + window_surface_funcs (flush → SURFACE_FLUSH)
 *   pSetCursor
 *   pSysCommand (SC_CLOSE ↔ CHROME)
 *
 * Defer: pOpenGLInit / pVulkanInit / layered windows / exclusive DDraw
 * (fullscreen policy: one maximized pc window — see integration report §4.4).
 */
