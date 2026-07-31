---
title: "Wine titlebars finally notice when you leave"
date: 2026-07-27T02:51:46Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-f31f56f7-6f1f-48ca-bc3d-ca348aad2790
tags: [wine, focus, z-index, wine-assembly, ncpaint]
summary: >
  Win98 captions under Wine stayed hilited forever — DefWindowProc hard-coded
  the active flag. A host import plus host-focus edges make them grey out like
  a real desktop, and independent-stack fixes sibling raise.
---

# Wine titlebars finally notice when you leave

Open Calculator under Wine, click pc's Calc, and the Win98 titlebar kept its
racing-blue gradient. Same bug Executor just fixed: the guest never heard
that the host app lost focus. Wine's version was even more literal — the
caption painter had a TODO in the source:

```wat
(local.set $flags (i32.const 1))  ;; active (TODO: focus-aware)
```

Every `WM_NCPAINT` painted an active caption. Sibling Wine windows stayed
hilited too. The inactive gradient colours (`0x808080 → 0xC0C0C0`) were
already implemented; nothing ever asked for them.

## Host import + focus edge

`is_window_active(hwnd)` is the missing question. The vendored default
returns 1 only for the frontmost visible top-level by `zOrder`. pc's worker
overrides it to also require `hostAppActive` — false when another pc app
owns `.tk-window.active`.

The shell samples the instance's WM group on `cb.windows.changed` and posts
`{ type: "host-focus", focused }` on edges (same shape as Executor's
`IN_SUSPEND` / `IN_RESUME`). The worker flips `hostAppActive` and
`invalidate()`s every top-level so NC paint re-runs with the new bit.

![Wine Calculator focused](assets/wine-host-focus/focused.png)

![Wine Calculator grey after opening pc Calc](assets/wine-host-focus/unfocused.png)

## Sibling raise

Wine secondaries already shared `group="wine"` (one global cluster for every
exe). That froze sibling z under Amp-style shadow ordering, and mixed Calc
with Notepad in one taskbar button. Now each launch gets
`wine-<instanceToken>`, stamps `[independent-stack]`, and marks the primary
`group-lead` — click-to-raise within the instance, separate clusters across
instances. (Depends on the WM `[independent-stack]` path from #781.)

## About-dialog follow-up

Help → About correctly greys Calculator (About is frontmost). Closing About
left Calculator grey forever: the owner never got a fresh `WM_NCPAINT`, and
the secondary host went through `closeWindow` → `hideSingleWindow` (no
`group-lead`) so it never called `focusPrevious`.

Two seams:

1. **Worker** — `compose()` diffs `frontTopLevelHwnd()` and `invalidate()`s
   the previous/next front so the survivor re-paints an active caption.
2. **Shell** — `destroyView` hard-removes the secondary host (not
   `hideSingleWindow` / not `destroyWindowGroup`, which would kill the whole
   `wine-*` cluster) and `bringToFront`s a survivor.

Debug: `localStorage["cb.wine.focusDebug"]="1"` → `[wine-focus]` lines.
