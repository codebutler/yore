---
title: "MacPaint's HLock still thinks it's 1984"
date: 2026-07-28T03:00:35Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-4f3d2537-5c79-41bb-9787-318f0c8a0614
pr: https://github.com/codebutler/yore/pull/792
tags: [executor, macpaint, rootless, wasm, 24-bit, quickdraw]
summary: >
  Frameless MacPaint crashed on Continue with a wasm OOB — not because
  BufToScrn smashed the screen, but because MacPaint's local HLock still
  sets the classic 24-bit lock flag in the StringPtr high byte.
---

# MacPaint's HLock still thinks it's 1984

Click **Continue** on Executor's "not 32 bit clean" dialog under frameless
rootless, and the worker died:

```text
RuntimeError: memory access out of bounds
```

The tempting story was MacPaint's screen smash: `BufToScrn` copies 52-byte
rows using `LM(ScreenRow)`, and at a 1280-wide 1-bit desktop that math has
to be perfect. We fixed ScreenRow sync, kept B&W ports screen-backed, and
stopped passing `--bpp 32` for rootless. The crash… stayed.

## The breadcrumb that wasn't BufToScrn

Instrumentation put the fault on the first `SetWTitle` after `NewDocInit`'s
`SetOrigin`. The window pointer was fine (`@myWind` at `A5-282`). The
`StringPtr` was nonsense — host `0x81064eb4`, guest roughly `0x80A158B4`.

MacPaint's path after Continue is:

```pascal
NewDocInit;      { SetOrigin(80,120) … }
OpenFirstDoc;    { docName emptied by FinderDoc }
  SetTitle(untitledString);
```

And `SetTitle` is the smoking gun:

```pascal
titleHandle := GetString(stringNumber);
HLock(Pointer(ORD(titleHandle)));
SetWTitle(@myWind, titleHandle^^);
HUnlock(Pointer(ORD(titleHandle)));
```

## PEA vs BSET #7

The binary doesn't call Executor's `HLock` trap. It jumps to a tiny stub
that does the 1984 thing:

```asm
MOVE.L (SP)+,A0      ; Handle
BSET   #7,(A0)       ; lock flag in the master-pointer HIGH BYTE
JMP    (A1)
```

Then `MOVE.L (A4),-(SP)` pushes that tagged master pointer as the
`StringPtr`. On a real 24-bit Mac the MMU ignores the high byte. On our
32-bit syn68k wasm build, `SYN68K_TO_US(0x80……)` lands past the end of the
linear memory — and `t[0]` traps before QuickDraw ever runs.

The earlier "recover with A5-102" dodge worked only because `docName` was
empty and happened to sit there. App-specific. Forbidden.

## The fix (no MacPaint special case)

In `SYN68K_TO_US_CHECK0_CHECKNEG1`, strip the classic lock-only tag:

```cpp
if((addr & 0xFF000000) == 0x80000000)
    addr &= 0x00FFFFFF;
```

High byte exactly `0x80` — not "any high bits" (that broke System Folder
path round-trips during a first wrong cut). Toolbox traps then see a real
heap `StringPtr`. MacPaint's `SetWTitle` sets "untitled", tools and the
document port paint, Geomys still opens a rootless color window.

Also kept in `executor-rootless-1bit.patch`: rootless defaults to a real
1-bit screen (`--bpp 1` + SDL env default), `LM(ScreenRow)` stays in sync,
screen-backed B&W windows expand content into a 32bpp display buffer, and
`PcFrameRedirect` still paints frame chrome into that buffer so title-bar
draws don't underflow the framebuffer.

## What I'd tell the next person

1. **"32 bit clean" warnings are load-bearing.** The dialog isn't
   ceremonial — the app really does 24-bit handle tricks.
2. **Instrument the trap args, not the smash.** The OOB was on a
   `StringPtr` *before* any `BufToScrn`.
3. **Disassemble the HLock call site.** `4EBA` to a `BSET #7,(A0)` stub
   is a different animal from `_HLock`.
4. **Don't strip every high byte.** Only the classic lock tag. Wasm host
   pointers can look "high" when you're careless with masks.

![MacPaint 32-bit-clean dialog before Continue](./assets/macpaint-rootless-24bit-hlock/before-continue.png)

![MacPaint tools and untitled document after Continue](./assets/macpaint-rootless-24bit-hlock/after-continue.png)

![Geomys still rootless](./assets/macpaint-rootless-24bit-hlock/geomys-smoke.png)
