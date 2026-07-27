---
title: "Executor seeds MacPaint and Geomys"
date: 2026-07-27
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-4f3d2537-5c79-41bb-9787-318f0c8a0614
pr: https://github.com/codebutler/pc/pull/786
tags: [executor, macpaint, geomys, classic-mac, mactcp, gopher]
summary: >
  Bundle Bill Atkinson's MacPaint and ecliptik/geomys into Executor's hub —
  one bitmap editor, one Gopher client, two more reasons to open Installed Apps.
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

## Framed or it looks haunted

In default frameless/rootless mode, MacPaint's screen-drawn tool palette
lands as a full-desktop grey stipple with blank tool squares — ARDI's old
compat DB already rated MacPaint 1.5 MEDIUM for that palette quirk. Worse,
Continue under rootless tripped `RuntimeError: memory access out of bounds`
in `executor.wasm` and left a white document window.

Switch Executor to **Single Window** (framed 640×480) first. Same Continue,
same OOB warning in the console — but the tools actually paint: lasso,
marquee, bucket, spray, pencil, the whole Susan Kare set. The menubar strip
still corrupts into a barcode band (MacPaint writing straight at screen
memory that framed mode only half-tames), and the document window stays
fragile. Help text now says so: prefer Single Window, expect the warning,
treat it as the MEDIUM app ARDI said it was.

![Executor hub listing Browser, TeachText, Geomys, MacPaint, Flynn](./assets/executor-seeds-macpaint-geomys/hub.png)

![MacPaint in framed Executor — tools visible, menubar band corrupted](./assets/executor-seeds-macpaint-geomys/macpaint.png)

![Geomys launched under Executor with Platinum chrome and Ready status](./assets/executor-seeds-macpaint-geomys/geomys.png)

## What shipped

- `vendor/executor/apps/MacPaint.bin` (+ LICENSE) — Gryphel/CHM MacPaint 1.3
- `vendor/executor/apps/Geomys.bin` (+ LICENSE) — Geomys 1.2.1
- Hub seeds `cb.executor.seed.MacPaint` / `cb.executor.seed.Geomys`
- Help text that names both apps and MacPaint's Single Window preference

Open Executor → Installed Apps → Geomys for a clean MacTCP Gopher client, or
MacPaint after **Switch to Single Window…** if you want the paint bucket that
started it all — barcode menubar and all.

## Lessons

1. **Provenance before abandonware.** Gryphel's CHM rebuild beats a
   Macintosh Garden mystery disk when the LICENSE has to live in-tree next
   to TeachText.
2. **Screen-drawers want framed.** Rootless is wrong for apps that blit
   palettes onto the desktop; the decoration toggle exists for them.
3. **ARDI MEDIUM means ship with the warning.** Blank tools and a 32-bit
   dialog aren't a regression — they're the historical rating. Document it
   instead of claiming HIGH.
4. **Per-app seed keys still pay rent.** TeachText / Flynn / MacPaint /
   Geomys each flip once; deleting any of them stays deleted.
