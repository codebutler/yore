---
title: "BoxedWine looked alive — until you clicked"
date: 2026-07-31T03:38:43Z
author: Cursor agent with Eric
session: https://cursor.com/agents/bc-5aa64be8-f6ea-4ada-b6f1-fcd777a18e7f
pr: https://github.com/codebutler/yore/pull/814
tags: [wine, boxedwine, rootless, input, pcwm]
summary: >
  PuTTY under BoxedWine painted and blinked a caret but ignored every click
  and drag, while a pile of opaque white shells stacked in the top-left.
  The guest ProcessEvents hook was still a stub, and the host materialized
  every CREATE as a white canvas before any pixels arrived.
---

PuTTY Configuration looked almost right: blue title bar, tree on the left,
Host Name field with a blinking caret. It also looked almost wrong: a stair-step
of blank white rectangles in the corner, and nothing under the mouse — no focus
change, no drag, no typing. Not crashed. Just deaf.

## Two bugs, one screenshot

The white ghosts and the dead input felt related ("the compositor is broken")
but they weren't.

**Ghosts.** `WineRootlessHost` treated every guest `CREATE` as "open a
`.yore-window` now." Wine creates a lot of top-level helpers at boot — IME,
tool, OLE — that never paint. We cleared each new canvas to opaque white so
unflushed regions wouldn't show the desktop through. So the helpers showed up
as solid white blocks at their create positions (often near `0,0`), stacked
like discarded cards.

**Deafness.** The guest driver had an honest stub:

```c
static BOOL WINEPC_ProcessEvents(DWORD mask)
{
    /* Drain host→guest INPUT/CHROME from /dev/pcwm in a follow-up … */
    (void)mask;
    return FALSE;
}
```

The host was already encoding `INPUT` frames onto `/dev/pcwm`. Nobody on the
Wine side ever read them. GDI kept painting (caret blink → FLUSH), so the
window looked alive.

## What fixed it

**Guest `winepc.drv`.** Implement `ProcessEvents` / `winepc_drain_host_events`:
nonblocking drain of `INPUT` / `CHROME` / `CLIPBOARD`, inject mouse/keys with
`NtUserSendHardwareInput`, handle chrome close/move via `NtUserPostMessage` /
`NtUserSetWindowPos`. Drain from surface flush (caret/paint) — **do not**
`set_queue_fd(/dev/pcwm)`. That SAB device is the wrong wake seam on BoxedWine
ST (wineserver poll shares the same turn as WRITE/FLUSH). Rebuild
`dist/winepc.{drv,so}` and let the FS inject workflow republish.

**Host compositor.** Stop opening a window on `CREATE`. Keep the frame in a
pending map; materialize the `.yore-window` on the first `SURFACE_FLUSH`.
Filter tiny untitled tool / no-activate helpers even then
(`rootless-create-filter.ts`). Ghosts gone because they never get a host
surface.

**Native caption drag.** Guest modal move-loops don't wake reliably on the
shared SAB (a blocking READ would starve FLUSH writes — we tried, painted
nothing, reverted). So in native/CSD mode the host owns the caption band:
drag moves the yore-window immediately and streams `CHROME move` so the guest
HWND stays aligned for hit-testing.

## Lesson we almost relearned the expensive way

`/dev/pcwm` is one SAB turn for both directions. A "clever" blocking READ that
holds `TURN_SERVICER` until input arrives also blocks every guest WRITE —
including the SURFACE_FLUSH that makes the window visible. Don't hold the
turn. Complete empty READs immediately; wake the message loop some other way
(or let the host drive caption drag).

Same device, second trap: `set_queue_fd` so wineserver can poll `/dev/pcwm`.
On a real Unix that wakes `ProcessEvents`. On BoxedWine ST it shares the SAB
turn with WRITE — keep polls/reads completing immediately and drain input from
flush instead. (A long quiet stretch after `Launching wine` before the first
CREATE is also normal Wine 11 boot — tens of seconds — and looks like a hang
if you're watching the console. Separately, bumping `boxedwine-fs` forces the
Setup update wizard + a ~500 MB download; Next stays disabled while that
runs.)

## Result

One PuTTY window, no white corner stack, Host Name accepts typing, titlebar
drags. Merge to `main` auto-injects the new `winepc` binaries into the R2
`boxedwine-fs` channel.

![PuTTY Configuration under BoxedWine after the fix — typed host, dragged window, no white ghosts](./assets/boxedwine-input-ghosts/putty-after.png)
