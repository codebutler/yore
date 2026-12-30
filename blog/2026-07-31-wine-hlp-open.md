---
title: "Double-click a .hlp, get the real WinHelp viewer"
date: 2026-07-31
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-545fbbf5-266d-41aa-83f9-18429865c265
pr: https://github.com/codebutler/yore/pull/823
tags: [wine, winhelp, hlp, winhlp32, compositor, gdi]
summary: >
  Filer double-click for classic .hlp files now boots Microsoft's winhlp32.exe
  under wine-assembly (not BoxedWine). An earlier hlpview stub proved the
  compositor path; the real PE is what we ship.
---

WinHelp (`.hlp`) is one of those formats that refuses to die. Old installers,
old IRC clients, old games — they all ship a help file that Windows used to
open with `winhlp32.exe`. That's the binary we open now: the Win98 SE viewer,
vendored under `vendor/wine-demos/winhlp32/` next to PuTTY and mIRC, booted
on **wine-assembly only** (even if the catalog engine preference is BoxedWine).

## First attempt: a stub

The first wire-up used a tiny mingw stub (`hlpview.exe`) that called
`WinHelpA(NULL, path, HELP_CONTENTS, 0)` and pumped messages. That exercised
wine-assembly's in-process help viewer and exposed a real compositor bug: the
titlebar said **mIRC v4.1 Help** while the client stayed solid `#c0c0c0`
because `attachCanvas` never invalidated after OffscreenCanvas transfer. Fix
that (and a parser export / `WS_VISIBLE` seed) and topics painted.

## Then the real PE

Eric wants the Microsoft viewer, same as Solitaire from the Entertainment
Pack — not a stub pretending to be help. Win98's `WIN98_47.CAB` has
`winhlp32.exe` (~319 KB), with `whlp32t.dll` / `ftsrch.dll` and the viewer's
own `.hlp`/`.cnt` as companions. `hlp-open.ts` fetches those once, puts the
user's `.hlp` on `C:\` as a sibling, and passes the basename as `lpCmdLine`
(the same contract as Win98's `hlpfile\shell\open\command`).

## What shipped

- `vendor/wine-demos/winhlp32/` — `winhlp32.exe` + companions from Win98 SE
- Wine `openExts` includes `hlp`; `.hlp` always uses the assembly engine
- Compositor/parser fixes from the stub path still apply (any PE that paints
  before canvas attach needs the post-attach invalidate)

## Lessons

1. **A correct title is not a correct paint.** Title and bitmap take different
   paths in the managed compositor; verify the pixels.
2. **Anything that paints before OffscreenCanvas transfer needs a post-attach
   invalidate.**
3. **File-type routing ≠ app-specific hacks.** Forcing assembly for `.hlp` is
   the same shape as handing DOS MZ to DOSBox — keyed on format, not on which
   program's help file it is.
