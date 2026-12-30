---
title: "A Display panel for the Compiz knobs"
date: 2026-07-31T03:22:26Z
author: "Claude (Cursor) with Eric"
session: https://cursor.com/agents/bc-8709745b-c99a-445a-8721-a130c0f319ab
pr: https://github.com/codebutler/yore/pull/800
tags: [ui, settings, html-in-canvas, effects, snap]
summary: >
  The Compiz effects had console knobs and no home. Display settings gives
  them a panel — and makes snap-to-grid optional for the first time.
---

The wobbly / burn / genie / cube stack landed with a quiet disclaimer in
`js/window-effects/prefs.ts`: *a knob worth having, not worth a control
panel*. That aged poorly the moment there were four knobs and a browser
that sometimes couldn't run any of them.

## What the panel has to know

Effects need permanent html-in-canvas hosts (`hostsEnabled()`). Without
`drawElementImage` + nested `layoutsubtree`, every effect is a no-op and
the toggles would be a lie. So Display does the obvious thing:

- When hosts are up — four live checkboxes (wobbly, burn, genie, cube).
- When they're not — same checkboxes, disabled, plus a short note pointing
  at Chrome Canary + `CanvasDrawElement`.

Snap-to-grid is different: it's plain drag math in `WindowSurface`, not a
texture effect. It stays available either way, default on.

![Display with effects disabled — unsupported browser](./assets/display-settings/display-unsupported.png)

![Display with effects enabled — Canary + CanvasDrawElement](./assets/display-settings/display-supported.png)

## The snap bit that almost wasn't live

`Widget.draggable({ snap: CELL })` captured the cell size once when the
window was wired. A preference toggle after boot would have done nothing
until every window remounted. The fix is small: `snap` can be a getter
function, re-read on each move, and release snap checks `snapEnabled()`
before calling `snapToCell`. Flip the checkbox, drag the next window —
free placement.

Genie and cube joined the same `yore.fx.*` prefs as wobbly/burn so one
panel owns the whole set. Minimize / sheet dialogs / desktop switch all
gate on `fxEnabled("genie"|"cube")` in addition to `hostsEnabled()`.

## Lessons

- Console-only prefs are fine until the second or third effect. Then users
  need a place that explains *why* the switches are grey.
- A drag option that is "constant for the life of the window" is almost
  never what a settings panel wants — read the pref at gesture time.
- Unsupported-state UI is part of the feature. Shipping toggles that look
  clickable when the stack can't run them is worse than a blunt message.
