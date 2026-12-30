---
title: "The garbage under MacPaint's menubar was Amp's dock chain"
date: 2026-07-28T03:00:35Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-4f3d2537-5c79-41bb-9787-318f0c8a0614
pr: https://github.com/codebutler/yore/pull/792
tags: [executor, rootless, macpaint, window-manager]
summary: >
  After 1-bit rootless stopped swallowing the host desktop, MacPaint still
  showed a noise strip under the Platinum bar and parked "untitled" at y=521.
  Guest coords were fine — Amp's cluster reflow was bottom-chaining the Mac
  windows, and the desk's offscreen titlebar was leaking into the host.
---

# The garbage under MacPaint's menubar was Amp's dock chain

MacPaint under Executor rootless finally got past the 24-bit `HLock` crash and
the full-desktop 1-bit screen smash. Menubar looked right. Tools painted. And
still: a strip of junk between the Platinum bar and the Susan Kare palette, plus
an "untitled" window sitting at `y≈521` — below a 640×480 Mac screen.

## What the guest actually published

Instrumentation on the snapshot table, not another theory stack:

| window   | struct (sx,sy,sw,sh) | content (gx,gy,cw,ch) | notes        |
|----------|----------------------|------------------------|--------------|
| desk     | (-1, **-19**, 643, 501) | (0, 0, 640, 480)    | titlebar *above* the screen |
| untitled | (79, **29**, 419, 261)  | (80, 48, 416, 240)  | correct classic placement |

Guest geometry was fine. The host had desk at `top: 20px` and untitled at
`top: 521px`. `521 = 20 + 501` — desk height stacked under the menubar strip.

## Wrong theory #1: SetOrigin

MacPaint's doc init does call `SetOrigin`. Easy to blame. But
`portRect.topLeft − portBits.bounds.topLeft` is invariant under SetOrigin, and
the bridge's `contentGeometry` uses exactly that. Untitled's published `sy=29`
never lied. Something on the *host* was moving the windows after we positioned
them.

## The real culprit: `reflowCluster`

Executor Mac windows share a `group` so N windows collapse to one taskbar
button (menubar strip = `group-lead`). Amp invented that grouping for docked
Viz/Playlist panels. `showWindowGroup` always ends with:

```ts
import("./window-manager/cluster.ts").then((m) => m.reflowCluster(groupName));
```

`ensureDefaultDocks` fills any subordinate without `data-dock-to` into a
**bottom-chain** off the lead. Menubar (h=20) → desk (h=501) → untitled.
`fitView` kept fighting the inherited widths every tick; left/top stayed
docked. Guest coords never stood a chance.

Fix: mark rootless Mac windows `data-detached="1"` before `showWindowGroup`.
Same group (one taskbar entry), no Amp tiling. Identity map wins.

## Wrong theory #2: only docking

Even with positions fixed, desk at `sy=-19` still has a 19px unpainted
titlebar and then 20px of menubar rows in its content crop (content covers
`y=0..480`, including under the menu bar). On a real Mac those pixels sit
under system chrome or off the top of the screen. Rootless was showing them.

Fix: clip each host window to the desktop **below `MBarHeight`** (and inside
the Mac screen). Canvas keeps the full buffer, offset by `(-cropLeft,-cropTop)`
inside `overflow:hidden`. Input mapping still works — `getBoundingClientRect`
follows the offset, so `view.gy + (clientY - rect.top)` stays guest-global.

For MacPaint's desk: `cropTop = 20 - (-19) = 39`, host at `(0, 20)` height 460.
Tools land flush under the Platinum strip. Untitled stays at `(79, 29)` on top
once mount-order stop stomping guest z (reset `lastFrontHwnd` when a winEl
appears so the raise mirror re-runs).

## Aftermath

![MacPaint rootless after the strip/position fix — tools under menubar, untitled titlebar visible](./assets/macpaint-rootless-menubar-strip/after.png)

![Crop of menubar + desk + untitled](./assets/macpaint-rootless-menubar-strip/crop.png)

## What I'd tell the next person

1. **Shared `group` is not free.** Taskbar clustering and Amp docking share
   machinery. Rootless Mac windows want the first, never the second —
   `data-detached` is the seam.
2. **When host `style.top` disagrees with the guest table, log both.** We
   almost rewrote `SetOrigin` handling for a window manager feature.
3. **Offscreen struct chrome is real.** `documentProc` titlebars at `sy=-19`
   are clipped by the Mac screen; rootless must clip them too, or you ship
   malloc-white as a "garbage strip."
