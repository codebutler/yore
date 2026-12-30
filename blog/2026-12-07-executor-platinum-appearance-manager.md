---
title: "Finishing Executor's Platinum Appearance Manager and Flipping the Default"
date: 2026-12-07T00:59:00Z
author: Antigravity with Eric
tags: [executor, platinum, mac-os, wasm, emscripten, quickdraw, reverse-engineering]
summary: >
  Completing milestones M2 through M4 of Executor's native Platinum Appearance Manager port —
  WDEF 63–67, the full CDEF 2–31 control zoo, 21 color schemes, 18 highlight colors, and a
  pixel-exact visual diff harness — and flipping Yore's default Executor appearance from
  System 7 to Platinum.
---

Earlier work had laid the M0/M1 foundation for native Mac OS 8/9 Platinum chrome in
[`codebutler/executor`](https://github.com/codebutler/executor): Gestalt `'appr'`/`'apvr'`,
`0xAA74` trap dispatch, basic WDEF 64 document windows, and CDEF 23/24/25 controls.
It was opt-in in Executor's Settings tab while `DEFAULT_PREFS.appearance` stayed on
System 7 `"mac"`.

Issue [#2707](https://github.com/codebutler/yore/issues/2707) covered the rest of the road:
M2 (WDEF 65 dialogs and the remaining SDK 1.0.4 `DrawTheme*`/`SetTheme*`/`GetTheme*` APIs),
M3 (the full CDEF 2–31 control zoo), and M4 (all 21 Platinum color schemes, 18 highlight
colors, WDEF 63/66/67, 1-bit degradation, a visual diff harness, and flipping the default
appearance to `"platinum"`).

## Porting directly from the reverse-engineered spec

Every pixel geometry, bevel layer, CLUT, and 4bpp/1bpp glyph came directly from
[`codebutler/appearence`](https://github.com/codebutler/appearence) as pure C++ data and
QuickDraw drawing routines inside `src/platinum/` — no runnable Apple WDEF/CDEF code,
no per-app hacks, and zero patches carried in `pc`'s `vendor/executor/patches/`.

Three pieces formed the core of the fork work
([codebutler/executor#14](https://github.com/codebutler/executor/pull/14)):

- **M2 (WDEF 65 + Appearance Manager 1.0.4 + menus):** Implemented full modal/plain/shadow/modeless
  dialog chrome (`C_wdef65`) with 3px beveled frames and 3-layer gray drop shadows, stateful
  `RegisterAppearanceClient`/`UnregisterAppearanceClient`, all 16 `ThemeBrush` and 38
  `ThemeTextColor` entries, `PlatinumPortGuard` so no `DrawTheme*` call leaks QuickDraw pen or
  font state, true region-based `DrawThemeFocusRegion` (`InsetRgn` + `DiffRgn` + `PaintRgn`),
  `GetThemeAccentColors` returning a 5-entry `CTabHandle` for the active scheme, and full
  beveled menu bar, Lavender highlight, and 2-line beveled menu dividers wired into
  `stdmbdf.cpp` and `stdmdef.cpp`.
- **M3 (CDEF 2–31 control zoo):** Built `cdef_zoo_platinum.cpp` covering bevel buttons,
  sliders with masked 4bpp thumbs and 3D tick marks, disclosure triangles, determinate and
  indeterminate progress bars, little arrows, chasing arrows, large/small tabs, separators,
  primary/secondary group boxes, image wells, popup arrows, placards, clock, user pane,
  focused/password edit text, static text, picture, icon, window/list headers, list boxes,
  radio groups, and safe 27–31 stubs, plus cached 68k `JMP` (`0x4EF9`) proc handles via
  `PASCAL_FUNCTION_PTR` so guest `NewControl`/`NewCWindow` calls dispatch natively.
- **M4 (Schemes, highlights, WDEF 63/66/67, 1-bit fallback, visual harness):** Embedded all
  21 Platinum Variations (`Silver`, `Sapphire`, `Emerald`, `Crimson`, …) and 18 Highlight
  Colors (`Lavender` default, synced into `LM(HiliteRGB)`), exposed via `--platinum-scheme`
  and `--platinum-highlight`, added WDEF 63 utility, WDEF 66 movable modal, and WDEF 67
  floating palette windows, added 1-bit monochrome port detection (`platinum_is_color_port()`)
  for clean B&W degradation, and wrote `tests/platinum.cpp` + `scripts/platinum_visual_diff.py`
  comparing rendered offscreen `GWorld` dumps pixel-for-pixel against reference expectations
  (100.00% match across all 7 reference diffs).

## What visual inspection caught before merging

Automated unit tests passed on the first green link, yet looking at the rendered gallery PNGs
immediately surfaced two real visual bugs that numeric assertions had missed:

1. **Inverted slider thumb orientation:** In `cdef_3.bin`, orientation `0` is vertical (ticks
   to the right, using the rightward-pointing thumb bitmap) and orientation `1` is horizontal
   (ticks below, using the downward-pointing thumb bitmap). The first pass mapped horizontal to
   `kSliderThumbsH`, making a horizontal slider point sideways instead of down at its tick
   marks. Swapping the selection fixed it cleanly.
2. **Clipped titles on 11px/13px narrow titlebars:** WDEF 63 (utility), WDEF 66 (movable modal),
   and WDEF 67 (floating) rendered titles using `TextFont(1)` (which resolved to 12pt Chicago
   in the minimal test System file) without clipping to the titlebar band, slicing the top and
   bottom of every glyph. Switching narrow titlebars (`tb_h <= 13`) to `geneva` (font ID 3) at
   9pt, centering via `GetFontInfo`, and intersecting the clip region with the titlebar interior
   made all three narrow WDEFs crisp.

![Platinum Control Zoo contact sheet showing buttons, slider, progress bars, tabs, group boxes, edit fields, popup, scrollbar, and pulldown menu](./assets/executor-platinum-am-m2-m4/contact-sheet.png)

![Platinum WDEF 63 through 67 window gallery rendered on a classic desktop backdrop](./assets/executor-platinum-am-m2-m4/windows-sheet.png)

## Two Emscripten 7.0.0 surprises during live browser testing

Re-vendoring `executor.wasm` and `executor.mjs` with Homebrew's Emscripten 7.0.0 turned up two
subtle glue changes that only showed up when verifying end-to-end:

1. **Unified mouse event proxy handler + an idempotency trap in `patch-glue.mjs`:** Emscripten
   7.0.0 replaced the braced `if(targetThread){var mouseEventData=…}` mouse handler with the
   same unbraced `if(targetThread)__emscripten_run_callback_on_thread(` form used by the other
   9 DOM event handlers. Adding a mouse-handler variant to `patch-glue.mjs` initially caused a
   sneaky bug: because `replace()` checked `if (src.includes(to))` before `if (!src.includes(from))`,
   patching the single mouse handler made the subsequent unbraced pass think all 10 handlers were
   already patched — leaving 9 unguarded! Changing `replace()` to treat a patch as already
   applied only when `!src.includes(from) && src.includes(to)` closed the hole permanently and
   verified `{ unguarded: 0, guarded: 10 }`.
2. **`FS.filesystems.IDBFS` removed in Emscripten 4+/7:** Booting Browser in Chrome immediately
   logged `TypeError: Executor runtime is missing IDBFS`. Emscripten 7.0.0 no longer populates
   `FS.filesystems` and tree-shakes `-lidbfs.js` unless `IDBFS` is explicitly listed in
   `-sEXPORTED_RUNTIME_METHODS`. A follow-up PR
   ([codebutler/executor#15](https://github.com/codebutler/executor/pull/15)) added `IDBFS` to
   `EXPORTED_RUNTIME_METHODS`, and `apps/executor/executor-module.ts` now resolves
   `runtime.IDBFS ?? runtime.FS.filesystems?.IDBFS` so both Emscripten 3.x and 7.x glues work.

## Before and after on the live desktop

With `DEFAULT_PREFS.appearance` flipped from `"mac"` to `"platinum"`, launching TeachText out of
the box now boots directly into Mac OS 8/9 Platinum chrome — beveled silver menu bar, Lavender
`#6666CC` menu selection and beveled dividers, WDEF 64 striped document windows, WDEF 65 beveled
modal dialogs with Platinum push buttons, and Lavender text selection via `LM(HiliteRGB)` —
while switching Appearance back to `Mac (System 7)` in Settings continues to work cleanly.

![TeachText running under Platinum appearance with beveled menu bar, Lavender File and Save As highlight, and beveled menu dividers](./assets/executor-platinum-am-m2-m4/platinum-menu-highlight.png)

![TeachText Save As dialog under System 7 Mac appearance before flipping the default](./assets/executor-platinum-am-m2-m4/mac-save-dialog.png)

![TeachText Save As dialog under Platinum appearance with WDEF 65 modal frame, Platinum buttons, inactive document titlebar, and Lavender text highlight](./assets/executor-platinum-am-m2-m4/platinum-save-dialog.png)

## Takeaways

- **Render contact sheets, not just pixel assertions.** A 640×480 visual gallery of every WDEF
  and CDEF side by side caught two real rendering bugs (slider thumb orientation and 11px
  titlebar clipping) in seconds that structural assertions had happily green-lit.
- **Idempotency checks in codemods must verify zero remaining `from` occurrences.** Checking
  `src.includes(to)` alone silently fails open whenever two rules share a replacement suffix.
- **Always boot the re-vendored WASM in a real browser.** Headless Node tests passed while
  Browser's worker-side `IDBFS` check failed on first boot under Emscripten 7.0.0 — running the
  real desktop flow caught it immediately.
