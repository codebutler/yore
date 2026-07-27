/*
 * pc: emit PCWM frames from BoxedWine's X11 screen path into /dev/pcwm.
 * Byte-compatible with js/apps/wine/winepc-abi.ts.
 */
#ifndef __PCWM_EMIT_H__
#define __PCWM_EMIT_H__

#include "boxedwine.h"

class XWindow;

#ifdef BOXEDWINE_PC_WM
void pcwmEmitShowWindow(const std::shared_ptr<XWindow>& wnd, bool show);
void pcwmEmitMoveWindow(const std::shared_ptr<XWindow>& wnd);
void pcwmEmitFlush(U32 id, U8* bits, U32 bitsPerPixel, U32 srcPitch, S32 dstX, S32 dstY,
                   U32 width, U32 height, U32* palette, bool isDirty);
bool pcwmIsTracked(U32 id);
#else
static inline void pcwmEmitShowWindow(const std::shared_ptr<XWindow>&, bool) {}
static inline void pcwmEmitMoveWindow(const std::shared_ptr<XWindow>&) {}
static inline void pcwmEmitFlush(U32, U8*, U32, U32, S32, S32, U32, U32, U32*, bool) {}
static inline bool pcwmIsTracked(U32) { return false; }
#endif

#endif
