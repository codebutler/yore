/*
 *  Copyright (C) 2012-2025  The BoxedWine Team
 *  Copyright 2026 pc contributors — PCWM frame reassembly for guest write()
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA.
 */

#include "boxedwine.h"

#include "devpcwm.h"
#include "../../io/fsvirtualopennode.h"

#include <vector>

#ifdef BOXEDWINE_PC_WM
// pc: SAB → WineRootlessHost (vendor/boxedwine/pc-wm.js)
extern "C" {
    int bw_pcwm_write(const void* buf, int len);
    int bw_pcwm_read(void* buf, int len, int nonblock);
    int bw_pcwm_poll(void);
}
#endif

// Guest write() → FsOpenNode::write → performOnMemory splits on page
// boundaries (~4KB). winepc.drv SURFACE_FLUSH frames are much larger, so we
// reassemble PCWM frames here before forwarding to the SAB bridge.
static const U32 PCWM_HDR = 12;
static const U32 PCWM_MAGIC = 0x4d574350u; /* 'PCWM' LE */
static const U32 PCWM_MAX_FRAME = 512 * 1024;

class DevPcwm : public FsVirtualOpenNode {
public:
    DevPcwm(const std::shared_ptr<FsNode>& node, U32 flags) : FsVirtualOpenNode(node, flags) {}

    U32 readNative(U8* buffer, U32 len) override;
    U32 writeNative(U8* buffer, U32 len) override;
    bool isWriteReady() override;
    bool isReadReady() override;
    void waitForEvents(BOXEDWINE_CONDITION& parentCondition, U32 events) override;

private:
#ifdef BOXEDWINE_PC_WM
    std::vector<U8> pending;
    bool flushPendingFrames();
#endif
};

#ifdef BOXEDWINE_PC_WM
bool DevPcwm::flushPendingFrames() {
    while (pending.size() >= PCWM_HDR) {
        U32 magic = (U32)pending[0] | ((U32)pending[1] << 8) | ((U32)pending[2] << 16) |
                    ((U32)pending[3] << 24);
        if (magic != PCWM_MAGIC) {
            // Resync: drop until next plausible magic byte.
            pending.erase(pending.begin());
            continue;
        }
        U32 payload = (U32)pending[8] | ((U32)pending[9] << 8) | ((U32)pending[10] << 16) |
                      ((U32)pending[11] << 24);
        if (payload > PCWM_MAX_FRAME - PCWM_HDR) {
            pending.clear();
            return false;
        }
        U32 total = PCWM_HDR + payload;
        if (pending.size() < total) {
            return true; // need more bytes
        }
        S32 result = (S32)bw_pcwm_write(pending.data(), (int)total);
        if (result < 0) {
            return false;
        }
        pending.erase(pending.begin(), pending.begin() + (std::ptrdiff_t)total);
    }
    return true;
}
#endif

U32 DevPcwm::writeNative(U8* buffer, U32 len) {
#ifdef BOXEDWINE_PC_WM
    if (!len) {
        return 0;
    }
    if (pending.size() + len > PCWM_MAX_FRAME * 2) {
        pending.clear();
        return (U32)(-K_EIO);
    }
    pending.insert(pending.end(), buffer, buffer + len);
    if (!flushPendingFrames()) {
        pending.clear();
        return (U32)(-K_EIO);
    }
    return len;
#else
    (void)buffer;
    (void)len;
    return (U32)(-K_ENODEV);
#endif
}

U32 DevPcwm::readNative(U8* buffer, U32 len) {
#ifdef BOXEDWINE_PC_WM
    if (!len) {
        return 0;
    }
    int nonblock = (this->flags & K_O_NONBLOCK) ? 1 : 0;
    S32 result = (S32)bw_pcwm_read(buffer, (int)len, nonblock);
    if (result >= 0) {
        return (U32)result;
    }
    return (U32)result;
#else
    (void)buffer;
    (void)len;
    return (U32)(-K_ENODEV);
#endif
}

bool DevPcwm::isWriteReady() {
#ifdef BOXEDWINE_PC_WM
    int p = bw_pcwm_poll();
    if (p < 0) {
        return false;
    }
    return (p & 2) != 0;
#else
    return false;
#endif
}

bool DevPcwm::isReadReady() {
#ifdef BOXEDWINE_PC_WM
    int p = bw_pcwm_poll();
    if (p < 0) {
        return false;
    }
    return (p & 1) != 0;
#else
    return false;
#endif
}

void DevPcwm::waitForEvents(BOXEDWINE_CONDITION& parentCondition, U32 events) {
    (void)parentCondition;
    (void)events;
}

FsOpenNode* openDevPcwm(const std::shared_ptr<FsNode>& node, U32 flags, U32 data) {
    (void)data;
    return new DevPcwm(node, flags);
}
