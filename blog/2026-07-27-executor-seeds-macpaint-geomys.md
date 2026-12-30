---
title: "Executor seeds MacPaint and Geomys"
date: 2026-07-27T11:07:56Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-4f3d2537-5c79-41bb-9787-318f0c8a0614
pr: https://github.com/codebutler/yore/pull/786
tags: [executor, macpaint, geomys, classic-mac, mactcp, gopher]
summary: >
  Bundle Bill Atkinson's MacPaint and ecliptik/geomys into Executor's hub —
  then auto-frame MacPaint under frameless so its 1-bit screen smash survives
  next to Geomys still running rootless.
---

# Executor seeds MacPaint and Geomys

Flynn proved MacTCP. TeachText proved apps launch. The ask this time was
shorter and greedier: *more apps*. Specifically MacPaint, and
[Geomys](https://github.com/ecliptik/geomys) — ecliptik's Gopher browser for
classic 68k Macs, sibling to Flynn.

## Same seed, two provenances

The hub already knows how to one-shot MacBinary into `/Home/Library/Mac`.
Adding a guest is still: drop a `.bin` under `vendor/executor/apps/`, append a
`BUNDLED_APPS` row with its own `localStorage` seed key, ship a LICENSE.

**Geomys** was the Flynn replay. Release `Geomys-1.2.1.dsk` is raw HFS;
`hmount` + `hcopy -m ":Geomys"` → `APPL`/`GEOM`, empty data fork, ~160 KB
resource fork. ISC. It lands next to Flynn and opens a Platinum window with
Home / address bar / Ready — the second real MacTCP guest we ship.

**MacPaint** needed a legal binary. Apple donated MacPaint 1.3's source to the
Computer History Museum for non-commercial use; the Gryphel Project hosts a
rebuild (`macpaint-1.3-gry2.zip`, md5 `e1d1ffde…`). Same extract path. No
`SIZE` resource, so Executor greets you with the classic warning:

> This application doesn't claim to be "32 bit clean"…

Click **Continue**.

## Why rootless ate MacPaint

Default frameless boots the engine with `--bpp 32` so every Mac window can
own a private XRGB buffer the JS compositor blits. MacPaint 1.x never heard
of PixMaps. Its `BufToScrn` / `FatToScrn` assembly treats
`screenBits.rowBytes` as a **1-bit BitMap stride** (FatBits even hard-codes
64). Under 32bpp that field carries the PixMap flag `0x8000`, the MULU/ADD
walks off the wasm heap on **Continue**, and the tool palette never lands —
full-desktop grey stipple, blank squares, ARDI's old MEDIUM rating made
flesh.

Geomys and Flynn are fine in rootless. MacPaint is the screen-smasher.

## Auto-frame just MacPaint

A true 1-bit rootless path would mean rebuilding `executor.wasm`. What we
have instead: under global frameless, launching MacPaint (name **or**
creator `MPNT`) mounts a private 640×480 framed canvas — `--bpp` omitted —
while Geomys/Flynn keep their rootless engines. The driver already keyed
framed off `host != null`; the hub just passes a host for the smasher.

Same Continue, same console OOB warning (MacPaint still jams a few rows
past the menubar), but the Susan Kare tools paint inside a window titled
**MacPaint**, and the taskbar can hold MacPaint + Geomys side by side —
one framed, one rootless.

![Executor hub listing Browser, TeachText, Geomys, MacPaint, Flynn](./assets/executor-seeds-macpaint-geomys/hub.png)

![MacPaint auto-framed under frameless — tools visible, menubar band corrupted](./assets/executor-seeds-macpaint-geomys/macpaint-autoframe.png)

![Geomys still rootless with Platinum chrome while MacPaint is framed](./assets/executor-seeds-macpaint-geomys/geomys-rootless.png)

## What shipped

- `vendor/executor/apps/MacPaint.bin` (+ LICENSE) — Gryphel/CHM MacPaint 1.3
- `vendor/executor/apps/Geomys.bin` (+ LICENSE) — Geomys 1.2.1
- Hub seeds `cb.executor.seed.MacPaint` / `cb.executor.seed.Geomys`
- Per-app framed override for MacPaint under frameless (`needsFramedScreen`)
- Help text that says MacPaint always opens framed

Open Executor → Installed Apps → Geomys for a clean MacTCP Gopher client, or
MacPaint for the paint bucket that started it all — no mode toggle required,
barcode menubar and all.

## Lessons

1. **Provenance before abandonware.** Gryphel's CHM rebuild beats a
   Macintosh Garden mystery disk when the LICENSE has to live in-tree next
   to TeachText.
2. **Screen-drawers want framed — per app, not globally.** Rootless's
   mandatory 32bpp PixMap is fatal for 1-bit `screenBits` smashers; force a
   host canvas for those apps and leave everyone else frameless.
3. **Read `rowBytes` before theorizing the compositor.** The blank tools
   looked like a publish/blit bug; the heap OOB on Continue was
   `0x8000 | stride` math from 1984.
4. **ARDI MEDIUM means ship with the warning.** The 32-bit-clean dialog and
   barcode menubar aren't regressions — document them.
5. **Per-app seed keys still pay rent.** TeachText / Flynn / MacPaint /
   Geomys each flip once; deleting any of them stays deleted.
