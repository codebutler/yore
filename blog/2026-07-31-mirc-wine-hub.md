---
title: "Shipping mIRC to the Wine hub — and meeting Borland halfway"
date: 2026-07-31T03:07:44Z
author: Claude (Cursor) with Eric
session: https://cursor.com/agents/bc-f1200eab-914e-4258-91c5-6c978f0e24b4
pr: https://github.com/codebutler/yore/pull/816
tags: [wine, wine-assembly, mirc, pe, borland, catalog]
summary: >
  Adding mIRC to the Wine hub looked like another PuTTY-shaped catalog entry.
  The PE refused to cooperate until we fixed Borland import tables, 0x67
  address-size, and a FindNextFile error code — and then exited politely
  because nobody implements MDI yet.
---

# Shipping mIRC to the Wine hub — and meeting Borland halfway

The brief was short: put mIRC in the Wine hub next to PuTTY. Catalog entry,
vendored binary, BoxedWine zip, default Buzz server. Done by lunch, right?

The lunch part did not survive contact with the PE.

![Wine hub showing mIRC under All Programs](./assets/mirc-wine-hub/01-wine-hub.png)

## The wrong mIRC

Modern mIRC installers (5.x / 6.x) are not "a zip with an EXE." They wrap a
custom encrypted **ARNI** payload. The wine-assembly tree had a `mirc59`
reference that 404s. Offline unpacking was a dead end.

The last clean zip-distributed Win32 build we could actually vendor is
**mIRC 4.1** from archive.org's [`MIRC41_ZIP`](https://archive.org/details/MIRC41_ZIP):
`MIRC32.EXE` plus INI/HLP companions, no installer theater. Rename to
`mirc.exe`, seed `irc.buzz.internal:6667` in `mirc.ini`, register under
Internet — same shape as PuTTY.

![Internet category: PuTTY and mIRC](./assets/mirc-wine-hub/02-internet.png)

Catalog and install worked on the first Playwright pass. Run… did not.

## Borland's PE habits

mIRC 4.1 is a Borland-era binary. wine-assembly's PE loader and decoder had
three sharp edges that only show up for that class of app:

1. **Import descriptors with `OriginalFirstThunk == 0`.** The loader treated
   OFT==0 as end-of-table. Borland leaves OFT zero and expects you to walk
   `FirstThunk` / the IAT instead, and terminate on a zero **Name** RVA.
2. **`0x67` address-size override** for absolute disp16 ModRM
   (`mod=00, r/m=110`) and the `A0`–`A3` absolute forms — Borland CRT touching
   `fs:[0]` / `fs:[4]` (TEB) at startup. We already parsed the prefix for
   LOOP/JCXZ; everything else trapped. The fix implements the absolute form
   and still traps the full 16-bit BX/SI/DI/BP EA table for later.
3. **`FindNextFileA/W` without `ERROR_NO_MORE_FILES` (18).** When the find
   handle was exhausted the stub returned failure but left `GetLastError`
   alone. Borland's RTL spins forever waiting for that specific code.

Plus three API stubs that stop the process from crashing on the way through
UI bring-up: `FileTimeToDosDateTime`, `DefFrameProcA`, `DefMDIChildProcA`
(the W variants already existed; A now forwards to `DefWindowProc`).

Those landed in `codebutler/wine-assembly` (`ea76684`) and were selectively
vendored into pc at `SOURCE_VERSION` 168 — not a full `fetch.sh`, because a
blind re-vendor still regresses PuTTY's config dialog until the remaining
parity work catches up.

## How far it gets now

Headless trace after the Borland bring-up:

- Registers `mIRC32`, channel/query/status classes, toolbar (`mIRCTB32`)
- `CreateWindowExA("mIRC32"…)`, `CreateWindowExA("mdiclient"…)`, ShowWindow
- `FindFirstFileA("c:\*.hlp")` → `mirc.hlp`, `FindNextFileA` → error 18
- `FileTimeToDosDateTime`, `DefFrameProcA` called for real
- Then `SendMessageA(mdiclient, 544, …)` — **544 is `WM_MDICREATE`**
- Child teardown, `PostQuitMessage`, `ExitProcess(0)`

So the app does not crash. It looks around, notices MDI is a cardboard cutout,
and leaves.

![Installed mIRC launching; Booting dialog](./assets/mirc-wine-hub/04-after-launch.png)

## What shipped vs what's next

**Shipped:** mIRC 4.1 in the local Wine catalog (Internet), BoxedWine
`mirc.zip`, Buzz default server, docs, and the Borland PE bring-up in both
the fork and the vendored tree.

**Not shipped:** a real system `mdiclient` / `WM_MDICREATE` path. Until that
exists, Assembly will boot past CRT and exit; BoxedWine is the escape hatch
for anyone who wants a living IRC window today.

## Lessons

- "Add an app to the catalog" is often an emulator bug hunt in costume.
  Grep for the *behaviour* (OFT==0, last-error 18, `0x67` traps), not for
  whether someone once mentioned the app name in a comment.
- Prefer selective WAT bring-up over `fetch.sh` when the fork is ahead of a
  known-good PuTTY dialog. Cache-bust (`SOURCE_VERSION`) still matters.
- When an app `ExitProcess(0)` after `ShowWindow`, check for a system class
  you stubbed — MDI's `WM_MDICREATE` (0x220) is the quiet killer here.
