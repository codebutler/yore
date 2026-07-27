/*
 * pc: X11 showWindow / putBitsOnWnd → PCWM CREATE / DESTROY / POS / SURFACE_FLUSH.
 * Wired under BOXEDWINE_PC_WM so Wine 6 + winex11.drv get rootless pc windows
 * without a guest winepc.drv PE (Wine 11 path still preferred long-term).
 */

#include "boxedwine.h"

#ifdef BOXEDWINE_PC_WM

#include "pcwm_emit.h"
#include "../../source/x11/x11.h"
#include "../../source/x11/xwindow.h"
#include "../../source/x11/xserver.h"
#include "../../source/x11/xproperties.h"

#include <vector>
#include <cstring>
#include <unordered_set>

extern "C" {
int bw_pcwm_write(const void* buf, int len);
}

namespace {

constexpr U32 PCWM_MAGIC = 0x4d574350u;
constexpr U16 PCWM_VERSION = 1;
constexpr U32 PCWM_HDR = 12;
constexpr U16 PCWM_CREATE = 1;
constexpr U16 PCWM_DESTROY = 2;
constexpr U16 PCWM_POS = 3;
constexpr U16 PCWM_TITLE = 4;
constexpr U16 PCWM_SURFACE_FLUSH = 5;
constexpr S32 PCWM_FMT_BGRA32 = 1;

std::unordered_set<U32> g_tracked;
BOXEDWINE_MUTEX g_trackedMutex;

void put_u16(U8* p, U16 v) {
    p[0] = (U8)v;
    p[1] = (U8)(v >> 8);
}
void put_u32(U8* p, U32 v) {
    p[0] = (U8)v;
    p[1] = (U8)(v >> 8);
    p[2] = (U8)(v >> 16);
    p[3] = (U8)(v >> 24);
}
void put_i32(U8* p, S32 v) { put_u32(p, (U32)v); }

void write_header(U8* buf, U16 opcode, U32 payloadLen) {
    put_u32(buf, PCWM_MAGIC);
    put_u16(buf + 4, PCWM_VERSION);
    put_u16(buf + 6, opcode);
    put_u32(buf + 8, payloadLen);
}

U32 put_str(U8* p, const char* s) {
    U32 n = s ? (U32)strlen(s) : 0;
    put_u32(p, n);
    if (n && s) memcpy(p + 4, s, n);
    return 4 + n;
}

bool write_frame(const U8* buf, U32 len) {
    S32 n = (S32)bw_pcwm_write(buf, (int)len);
    return n >= 0;
}

bool is_top_level(const XWindowPtr& wnd) {
    if (!wnd || wnd->c_class != InputOutput) return false;
    XWindowPtr parent = wnd->getParent();
    if (!parent) return false; // root
    XServer* server = XServer::getServer();
    if (!server) return false;
    return parent->id == server->getRoot()->id;
}

BString window_title(const XWindowPtr& wnd) {
    XPropertyPtr utf8 = wnd->getProperty(_NET_WM_NAME);
    if (utf8 && utf8->format == 8 && utf8->length && utf8->value) {
        return BString::copy((const char*)utf8->value, utf8->length);
    }
    XPropertyPtr name = wnd->getProperty(XA_WM_NAME);
    if (name && name->format == 8 && name->length && name->value) {
        return BString::copy((const char*)name->value, name->length);
    }
    return BString::empty;
} // BString::empty is a static instance

void emit_create(const XWindowPtr& wnd) {
    BString title = window_title(wnd);
    const char* t = title.c_str();
    U32 tlen = title.length();
    U32 payload = 8 * 4 + 4 + tlen;
    std::vector<U8> buf(PCWM_HDR + payload);
    write_header(buf.data(), PCWM_CREATE, payload);
    U8* o = buf.data() + PCWM_HDR;
    put_i32(o, (S32)wnd->id);
    o += 4;
    put_i32(o, 0); // parent hwnd — top-level
    o += 4;
    put_i32(o, 0); // style
    o += 4;
    put_i32(o, 0); // exstyle
    o += 4;
    // left/top are private — use public accessors via windowToScreen
    S32 x = 0, y = 0;
    wnd->windowToScreen(x, y);
    put_i32(o, x);
    o += 4;
    put_i32(o, y);
    o += 4;
    put_i32(o, (S32)wnd->width());
    o += 4;
    put_i32(o, (S32)wnd->height());
    o += 4;
    put_str(o, t ? t : "");
    write_frame(buf.data(), (U32)buf.size());
    klog_fmt("pcwm: CREATE id=%x %ux%u \"%s\"", wnd->id, wnd->width(), wnd->height(), t ? t : "");
}

void emit_destroy(U32 id) {
    U8 buf[PCWM_HDR + 4];
    write_header(buf, PCWM_DESTROY, 4);
    put_i32(buf + PCWM_HDR, (S32)id);
    write_frame(buf, sizeof(buf));
    klog_fmt("pcwm: DESTROY id=%x", id);
}

void emit_pos(const XWindowPtr& wnd) {
    U8 buf[PCWM_HDR + 24];
    write_header(buf, PCWM_POS, 24);
    U8* o = buf + PCWM_HDR;
    S32 x = 0, y = 0;
    wnd->windowToScreen(x, y);
    put_i32(o, (S32)wnd->id);
    o += 4;
    put_i32(o, x);
    o += 4;
    put_i32(o, y);
    o += 4;
    put_i32(o, (S32)wnd->width());
    o += 4;
    put_i32(o, (S32)wnd->height());
    o += 4;
    put_i32(o, 0);
    write_frame(buf, sizeof(buf));
}

void emit_title(U32 id, const BString& title) {
    U32 tlen = title.length();
    U32 payload = 4 + 4 + tlen;
    std::vector<U8> buf(PCWM_HDR + payload);
    write_header(buf.data(), PCWM_TITLE, payload);
    put_i32(buf.data() + PCWM_HDR, (S32)id);
    put_str(buf.data() + PCWM_HDR + 4, title.c_str());
    write_frame(buf.data(), (U32)buf.size());
}

} // namespace

void pcwmEmitShowWindow(const std::shared_ptr<XWindow>& wnd, bool show) {
    if (!wnd || !is_top_level(wnd)) return;
    BOXEDWINE_CRITICAL_SECTION_WITH_MUTEX(g_trackedMutex);
    if (show) {
        if (g_tracked.find(wnd->id) != g_tracked.end()) return;
        g_tracked.insert(wnd->id);
        emit_create(wnd);
        BString title = window_title(wnd);
        if (title.length()) emit_title(wnd->id, title);
    } else {
        if (g_tracked.find(wnd->id) == g_tracked.end()) return;
        g_tracked.erase(wnd->id);
        emit_destroy(wnd->id);
    }
}

void pcwmEmitMoveWindow(const std::shared_ptr<XWindow>& wnd) {
    if (!wnd) return;
    BOXEDWINE_CRITICAL_SECTION_WITH_MUTEX(g_trackedMutex);
    if (g_tracked.find(wnd->id) == g_tracked.end()) return;
    emit_pos(wnd);
}

bool pcwmIsTracked(U32 id) {
    BOXEDWINE_CRITICAL_SECTION_WITH_MUTEX(g_trackedMutex);
    return g_tracked.find(id) != g_tracked.end();
}

void pcwmEmitFlush(U32 id, U8* bits, U32 bitsPerPixel, U32 srcPitch, S32 dstX, S32 dstY,
                   U32 width, U32 height, U32* palette, bool isDirty) {
    if (!isDirty || !bits || !width || !height) return;
    if (!pcwmIsTracked(id)) {
        // Untracked blits (child windows / DD overlays) — log once per id so we
        // can see whether SkiFree paint bypasses the top-level X window.
        static std::unordered_set<U32> g_untrackedLogged;
        if (g_untrackedLogged.insert(id).second) {
            klog_fmt("pcwm: FLUSH skip untracked id=%x %ux%u bpp=%u dst=%d,%d", id, width, height,
                     bitsPerPixel, dstX, dstY);
        }
        return;
    }

    // Convert to 32bpp BGRA in a temp buffer when needed.
    U32 dstPitch = (width * 4 + 3) & ~3;
    std::vector<U8> converted;
    U8* src = bits;
    U32 pitch = srcPitch;

    if (bitsPerPixel == 8 && palette) {
        converted.resize(dstPitch * height);
        for (U32 y = 0; y < height; y++) {
            U8* srcLine = bits + srcPitch * y;
            U32* dstLine = (U32*)(converted.data() + dstPitch * y);
            for (U32 x = 0; x < width; x++) dstLine[x] = palette[srcLine[x]];
        }
        src = converted.data();
        pitch = dstPitch;
    } else if (bitsPerPixel == 16) {
        converted.resize(dstPitch * height);
        for (U32 y = 0; y < height; y++) {
            U16* srcLine = (U16*)(bits + srcPitch * y);
            U32* dstLine = (U32*)(converted.data() + dstPitch * y);
            for (U32 x = 0; x < width; x++) {
                U32 r = (srcLine[x] & 0xF800) >> 11;
                U32 g = (srcLine[x] & 0x07E0) >> 5;
                U32 b = srcLine[x] & 0x001F;
                r = (r * 255) / 31;
                g = (g * 255) / 63;
                b = (b * 255) / 31;
                dstLine[x] = (r << 16) | (g << 8) | b | 0xff000000u;
            }
        }
        src = converted.data();
        pitch = dstPitch;
    } else if (bitsPerPixel != 32) {
        return;
    }

    // Tile rows so each frame fits ~480KB payload (SAB is 512KB).
    constexpr U32 MAX_PAYLOAD = 480 * 1024;
    U32 headerOverhead = 7 * 4 + 4; // flush fields + nbytes
    U32 maxBytes = MAX_PAYLOAD > headerOverhead ? MAX_PAYLOAD - headerOverhead : 0;
    if (!maxBytes) return;
    U32 rowsPerTile = pitch ? maxBytes / pitch : 0;
    if (rowsPerTile == 0) rowsPerTile = 1;

    for (U32 row0 = 0; row0 < height; row0 += rowsPerTile) {
        U32 rows = height - row0;
        if (rows > rowsPerTile) rows = rowsPerTile;
        U32 nbytes = pitch * rows;
        U32 payload = headerOverhead + nbytes;
        std::vector<U8> buf(PCWM_HDR + payload);
        write_header(buf.data(), PCWM_SURFACE_FLUSH, payload);
        U8* o = buf.data() + PCWM_HDR;
        put_i32(o, (S32)id);
        o += 4;
        // putBitsOnWnd's dstX/dstY are SDL *screen* coords (XWindow::left/top).
        // Rootless host windows are per-id — flush in client space (0,row).
        put_i32(o, 0);
        o += 4;
        put_i32(o, (S32)row0);
        o += 4;
        put_i32(o, (S32)width);
        o += 4;
        put_i32(o, (S32)rows);
        o += 4;
        put_i32(o, PCWM_FMT_BGRA32);
        o += 4;
        put_i32(o, (S32)pitch);
        o += 4;
        put_u32(o, nbytes);
        o += 4;
        memcpy(o, src + pitch * row0, nbytes);
        if (!write_frame(buf.data(), (U32)buf.size())) break;
    }
    (void)dstX;
    (void)dstY;
}

#endif // BOXEDWINE_PC_WM
