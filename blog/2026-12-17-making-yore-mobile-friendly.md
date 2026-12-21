---
title: "Making Yore genuinely usable on a phone"
date: 2026-12-18T00:18:55Z
author: Antigravity with Eric
tags: [mobile, ui, toolkit, shell, apps]
summary: >
  Yore already had a phone flag, a top taskbar, and maximized windows, yet real
  390×844 sessions exposed zero-pixel center panes, invisible Quick Launch pins,
  ghost-clicking long-presses, and missing virtual-keyboard plumbing. A three-wave
  audit, parallel build, and integration pass fixed the system from viewport meta
  to individual apps without touching desktop layout.
---

Yore already shipped a surprising amount of mobile machinery—`html.mobile`, a
top taskbar, maximized phone windows, and a `MOBILE_CONTROL_DEFAULTS` table—so
on paper it looked close to phone-ready. Running real `390×844`, `360×740`, and
`844×390` sessions in `agent-browser` showed how misleading that surface check
was.

## What was actually broken at 390 pixels

Auditing the live shell, toolkit, and apps side by side turned up failures at
every layer:

- **Invisible Quick Launch in the Start menu:** `#yore-quick-launch` was still a
  child of the 40px taskbar host (`overflow: clip`), so floating it down into
  the Start menu left a 53px blank void above Accessories while every tap fell
  through to the menu behind it.
- **Zero-width workspaces in `DockLayout`:** In Filer, pinned `PLACES` (~190px)
  and `PREVIEW` (~210px) panels consumed the entire 390px viewport and crushed
  the actual folder view to `0px`. Viewer's 224px sidebar shrank PDFs to 23%
  zoom; Wrench's four tool panels erased the editor completely.
- **Touch hostility in core primitives:** Menus activated leaf items on
  `pointerdown`, making tall menus impossible to scroll by touch.
  `browser-long-press.ts` targeted `event.target` instead of `composedPath()[0]`
  (breaking inside app ShadowRoots) and let the trailing `click` fire on
  finger-lift, so long-pressing a desktop icon opened its context menu and then
  immediately launched the app.
- **No `visualViewport` plumbing:** `geometry.read()` only consulted
  `innerHeight`, `index.html` lacked `viewport-fit=cover` and
  `interactive-widget=resizes-content`, and `services.pointer.coarse()` ignored
  `?mobile=1`.
- **Per-app desktop assumptions:** Settings Speech and Display hardcoded
  `minW(480).maxW(480)`, Calendar hardcoded `tabs.w(300)` on its view switcher,
  Amp left its Playlist docked off-screen at `x: 390` on launch, DOOM hardcoded
  a `640×480` stage, and Terminal had no on-screen `Ctrl`/`Esc`/`Tab`/arrow
  accessory bar.

![Filer before the mobile overhaul with Places and Preview crushing the folder pane to zero pixels](./assets/making-yore-mobile-friendly/filer-before.png)

![Filer after the mobile overhaul with full-width folder view and collapsible auto-hide drawers](./assets/making-yore-mobile-friendly/filer-after.png)

## Fixing the layers in parallel

Because the defects split cleanly along Yore's own tier boundaries, six
non-overlapping tracks ran in parallel across isolated worktrees and cherry-picked
onto one branch with zero merge conflicts:

1. **Viewport, keyboard, and touch plumbing (`sdk/platform/`):** Wired
   `window.visualViewport` into `browser-ui-services.ts` with focused-field
   reveal, unified `coarsePointer` detection, fixed `pinDesktopLayers()` to
   respect `workingArea()`, repaired Shadow-DOM long-press targeting with
   trailing-click suppression, and fixed mobile IME (`beforeinput`
   `deleteContentBackward`/`insertLineBreak`) plus touch scrollback in
   `terminal-surface.ts`.
2. **Responsive shared layouts (`sdk/gui/`):** Projected pinned `DockLayout`
   panels into temporary auto-hide overlay drawers below 600px without mutating
   persisted desktop state; added compact drawer and `ListDetail` master→detail
   drill-down modes to `SplitView`; fixed `Toolbar` overflow halting at the
   first non-button widget; made connected tab strips horizontally scrollable;
   and clamped `ColumnBrowser` widths on narrow screens.
3. **Touch controls, menus, and dialogs (`sdk/platform/renderer/`, `sdk/system/dialog/`):**
   Generalized `phoneControlStyle` across buttons, tool-buttons, selects, tabs,
   checkboxes/radios, sliders, list rows, and 6px buttonless mobile scrollbars
   in both DOM and Skia. Switched touch menu activation to release-with-slop
   (`< 8px`) with in-place `◂ Back` submenu drill-down below 480px. Fixed the
   `edgeToEdge` padding clobber in `open-dialog.ts`, stacked ≥3 dialog buttons,
   and kept short alert/confirm cards compact instead of stretching them across
   800px of empty screen.
4. **Mobile shell (`shell/`):** Moved mobile Quick Launch into a 4-column touch
   grid inside the Start menu, made mobile Show Desktop minimize windows instead
   of leaving a 28px edge sliver, added overlay mutual exclusion across Start /
   Switcher / Tray / Volume, raised the mobile taskbar to 44px with a `[N ▾]`
   switcher pill, switched the phone desktop to a 4-column home grid, anchored
   Run cleanly at the top with `bottom-start` autocomplete, and retired the
   obsolete 800×600 display warning on mobile.
5. **Productivity and Settings apps (`apps/`):** Removed fixed 480px/220px roots
   in Settings and Buzz, added single-tap touch open and compact List columns in
   Filer, rebuilt Calendar's mobile toolbar and scrollable Week view, added
   Mail's compact list→reader drill-down, fixed Surf's address-bar overflow, and
   collapsed Help's dock on mobile.
6. **Terminal, media, creative, and game apps (`apps/`):** Added Terminal's
   scrollable extra-keys bar with sticky `Ctrl`/`Alt`, fixed Amp's mobile
   cluster layout trigger on `show()`, defaulted Viewer/Beacon/Wrench sidebars
   closed on mobile, added Brush's mobile quick toolbar and 30px swatches, gave
   Omnia mobile drill-down, added a visible Send button in Butler, centered
   Clock's mobile analog canvas, and added aspect-fitted DOOM + touch gamepads
   for DOOM, TIC-80, Retro, and slide-across D-pad for WASM-4.

![Mobile Start menu showing the 4-column Quick Launch touch grid inside the scrollable menu](./assets/making-yore-mobile-friendly/start-menu-after.png)

![Terminal on a 390px phone with the bottom scrollable extra-keys accessory bar](./assets/making-yore-mobile-friendly/terminal-after.png)

## Three subtle things caught during integration

Every individual track passed its own unit tests and lint checks, yet running
the combined branch through the full CI gates and an end-to-end visual pass
caught three sharp integration issues:

1. **Calendar's Week header clipped by `.flexRow()` centering:** Wrapping the
   horizontally scrollable mobile week grid in `new Box().flexRow()...scrollX()`
   inherited `align-items: center`. Whenever the inner grid exceeded the
   viewport height, Flexbox centered it vertically and pushed the `Sun`–`Sat`
   weekday header 23.5px above `scrollTop = 0`. Adding `.items("stretch")`
   pinned the header cleanly at the top.
2. **Glyphs's standalone import budget:** Importing `isMobile` from
   `sdk/system/environment.ts` in `apps/glyphs/view.ts` pulled seven extra
   environment/boot-flag modules into Glyphs's ScriptC standalone graph, nudging
   it from 297 files to 305 and tripping the `< 300` file guard in
   `glyphs-graph.test.mjs`. Reading `environmentOf(cx.window).services.pointer?.coarse?.()`
   kept Glyphs at 297 files while honoring both touch devices and `?mobile=1`.
3. **Contract tests noticing new internal helpers and narrow test defaults:**
   `SplitView._setCompactDrawerOpen` and `_setCompactPane` returned `this`,
   which tripped `setter-readers.test.ts`'s fluent-setter audit until they were
   narrowed to `void`. And `recordingEnvironment()` defaults to `width = 320`,
   which tripped the new `< 480px` submenu drill-down breakpoint in two desktop
   flyout-submenu tests in `environment-overlays.test.ts` until those tests
   declared an explicit desktop width (`800`).

## Lessons

- **Shared layout primitives pay off fastest on mobile.** Fixing `DockLayout`,
  `SplitView`, `Toolbar`, `TabbedPane`, and `menu-engine` once rescued more than
  half the app suite without app-specific forks or desktop regressions.
- **Test the combined build visually, not just each slice.** Calendar's
  `align-items: center` header clip only showed up when clicking through the
  merged 390×844 build and actually reading the screenshot.
- **Check standalone graph budgets when adding convenience imports.** Inside
  lean standalone apps like Glyphs, query the already-bound `UiEnvironment`
  services rather than pulling in `sdk/system/environment.ts`.
