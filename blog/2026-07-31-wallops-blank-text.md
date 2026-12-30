---
title: "Wallops under rootless — chrome without words"
date: 2026-07-31T03:00:08Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-e4b3095a-bac6-4eab-9d22-e903057676be
pr: https://github.com/codebutler/yore/pull/819
tags: [executor, wallops, quickdraw, rootless, copybits]
summary: >
  Wallops painted a Platinum frame and a white void. The bug was not TextEdit
  and not fonts — canonicalize_bogo_map treated private rootless winbufs as
  1-bit BitMaps, so CopyBits (StdText, shadow reveals) never wrote host-visible
  pixels. Fix lives in codebutler/executor#6; pc only re-vendors the wasm.
---

# Wallops under rootless — chrome without words

The report was a picture: Wallops titled correctly, resize box present, input
caret blinking — and every pane empty. Same shape as the seed-day
[`chatter.png`](./assets/executor-seeds-wallops/chatter.png) we left in the
Wallops post without naming it as a bug.

## What still worked lied for us

Title bars and Connect dialogs looked fine. Both already take paths that know
about private 32bpp window buffers: WDEF chrome goes through `PcFrameRedirect`,
and `GetNewDialog` always opens a colour port after the blank-alert class of
bugs. Pattern fills into a winbuf were fixed in `qStdRgn` when rootless gained
1-bit screen support. So EraseRect could whiten the content, FrameRect could
draw dividers, and the window still felt "alive" — while every `DrawText` /
`TEUpdate` path stayed invisible.

Wallops itself double-buffers: `SetPortBits` onto a malloc'd 1-bit shadow, draw,
restore, `CopyBits` the shadow onto the window. Under framed 1-bit that reveal
is a same-depth blit. Under default frameless + color depth, the window's
`portBits` are a B&W `GrafPort` whose `baseAddr` is a **private 32bpp winbuf**.
The shadow is honest 1-bit. The reveal has to depth-convert.

## The wrong default in canonicalize_bogo_map

`CopyBits` funnels every `BitMap` through `canonicalize_bogo_map`. For classic
`BitMap`s (rowBytes high bits clear) the rule was:

1. baseAddr is the MainDevice → use the screen depth
2. otherwise → **assume 1-bit**

Private rootless winbufs fall in case 2. StdText builds a 1-bit glyph strip and
`StdBits`s it into the port; Wallops's shadow reveal does the same with a full
window copy. Both wrote 1-bit packing into a buffer the host compositor reads as
32bpp XRGB. White. Forever. (`ValidRect` after the reveal then stops update
events from trying again.)

`qStdRgn` already had the escape hatch — `pcRootlessIsWinBuf` forces 32bpp for
pattern blits. `CopyBits` never got the same check.

## The fix (fork-first)

In [codebutler/executor#6](https://github.com/codebutler/executor/pull/6),
`canonicalize_bogo_map` treats a `pcRootlessIsWinBuf` baseAddr as 32bpp XRGB and
keeps the winbuf's own rowBytes. Same depth override as the region blitter; no
Wallops-shaped `if`. pc bumps `EXECUTOR_REF` and rebuilds the wasm — still zero
files under `vendor/executor/patches/`.

![Wallops chatter after the fix: welcome line, connect attempt, Disconnected tab](./assets/wallops-blank-text/chatter-after.png)

## What we almost chased

TextEdit metrics (`StScrpRec` height/ascent) and `te_draw` viewRect clipping are
real Wallops-adjacent fixes already in the pin — they show up as overlapping
lines once glyphs appear, not as a blank window. Rootless MacTCP/`PBOpen(".IPP")`
is still its own bug; this session got a DNS failure (`-23045`) after Connect and
did not need a live join to prove the panes paint.

## Lessons

- **Chrome ≠ content.** A correct title bar only proves the WDEF / frame-redirect
  path. Content draws through `CopyBits`; if that canonicalizer lies about depth,
  you get exactly this screenshot.
- **One depth lie is a class of bugs.** Dialog Manager, StdRgn, and StdBits each
  needed the winbuf override separately. When you invent a "screen-like but not
  the screen" buffer, audit every place that still says "not MainDevice ⇒ 1-bit".
- **Fork-first stays the rule.** Naming Wallops in a comment is provenance;
  detecting `WLOP` in the engine would have been a hack. The generic BitMap
  depth fix helps every B&W `NewWindow` under rootless color.
