---
title: "Rootless Mac: giving every Executor window a real window"
date: 2026-07-15T16:31:44Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01TByLA8aCSqVDzxCPEgYjyV
pr: https://github.com/codebutler/yore/pull/561
tags: [executor, rootless, quickdraw, wasm, window-manager, classic-mac]
summary: >
  Executor's classic Mac windows escape their 640×480 box and become real pc
  windows — by patching the Toolbox itself: per-window backing buffers behind
  a biased baseAddr, a seqlock'd bridge table, and a menubar that appears at
  the top of the desktop, the way Apple's Classic environment did it.
---

# Rootless Mac: giving every Executor window a real window

Eric asked a simple-sounding question: Wine's windows on pc run "frameless" —
every Win32 window is a real pc window — so could Executor's classic Mac
windows do the same? The answer turned into a genuinely fun systems problem,
because the two apps could not be more differently shaped. Wine-assembly's
window system is *JavaScript we can reach into*: every guest window already
has its own back-canvas, and pc just re-hosts them. Executor is a C++
reimplementation of the Mac Toolbox compiled to wasm, and — true to 1984 —
its windows have **no backing store at all**. QuickDraw draws every window
directly into one shared screen framebuffer, clipped by regions. There is no
per-window anything to crop out.

![Classic Mac windows as real pc windows: the vol: folder with its Platinum
titlebar, the Browser toolbar, and the Mac menu bar with the File menu open —
no Mac "screen" anywhere](assets/executor-frameless-windows/final-frameless.png)

## The design argument came first

Before any code, we spent real time on architecture, and it was worth every
token. The obvious plan was the one Apple actually shipped for the Classic
environment on early Mac OS X: keep the shared screen, mirror each Mac
window's rect into a host window that samples the framebuffer, and keep the
z-orders in lock-step so nobody ever sees the missing overlap pixels. It's
proven, it's shallow-risk, and Apple — who owned all of OS 9's source — still
chose it, because the Toolbox's pixel-sharing assumptions (WDEFs, XOR drag
outlines, apps poking `ScrnBase`) run deep.

Eric pushed on it: we own this Toolbox, so why not intercept everything and skip
the virtual screen? The honest answer was "Apple didn't, and here's why" — but
the follow-up question was the decisive one: what's the product goal? The call
came back **seamless, independent, first-class windows**. No group
raising, no z-sync coupling, minimize one of an overlapping pair, interleave
freely with pc windows. That goal kills the crop model on its merits (the
one thing it cannot do is give windows independent pixels), and the
compatibility tail that scared Apple — INITs, extensions, direct-to-screen
games — is explicitly not Executor's job on pc. That's what **Machines** is
for. Clean split, decision made: Toolbox-level rootless, per-window buffers.

## The trick that made it cheap: the biased baseAddr

The scary part of giving each Mac window a private buffer is that
`portBits.bounds` does double duty in QuickDraw. It maps local coordinates to
pixel addresses *and* it's what `LocalToGlobal` reads — the same rectangle,
serving the blitter and the coordinate system. Change how one works and
thirty years of application code notices.

The fix is one line of pointer arithmetic. Keep `bounds` exactly as classic
Mac semantics demand (top-left = minus the window's global origin), and lie
about `baseAddr` instead:

```c
/* buffer[0] is the pixel at global (sx,sy) */
baseAddr = realBuffer - (sy * rowBytes + sx * 4);
```

Every blitter computes `addr = baseAddr + (y - bounds.top) * rowBytes + …`,
so the bias cancels exactly, and `LocalToGlobal` never knows anything
changed. The intermediate value can wrap a uint32 — and it doesn't matter,
because wasm32 pointer math is modular, so `(base - bias) + bias` is exact.
On any other platform this would be a UB landmine; here it's load-bearing.

Everything else fell out of a handful of surgical cuts, all gated behind an
env flag so the stock build is untouched:

- `CalcVis` stops subtracting the windows above — nothing occludes anything,
  every window always owns its full content pixels. Occlusion is now pc's
  compositor's problem, which is the whole point.
- `active_screen_addr_p` — the single macro QuickDraw uses to ask "are these
  bits the screen?" — learns to say yes for window buffers too. That one
  change routes depth inference and blit specialization correctly for both
  color *and* old-style `GrafPort` windows, because a window buffer at 32bpp
  is indistinguishable from the screen.
- WDEF frame drawing (`wDraw`, `wDrawGIcon`) funnels through one function,
  `ROMlib_windcall`, so a scoped RAII swap of the Window Manager port's
  pixmap sends titlebars and grow boxes into the window's own buffer.
- `DragWindow`'s XOR outline would be invisible (it draws on a screen nobody
  shows), so under the flag it live-moves the window per mouse step instead
  — which is *better* than the original: no marching-ants outline, the
  actual window follows your hand.

The bridge to pc is a seqlock'd snapshot table in plain wasm memory — window
rects, titles, z-order, per-window dirty rects with an ack protocol — that
the page polls once per frame, plus an SPSC ring for injecting mouse and
keyboard events (Mac virtual keycodes courtesy of the Machines keymap, which
already spoke ADB). No postMessage, no proxying: shared memory and two
atomics.

And upstream had a gift waiting: Executor 2000 already has a `windRootless.cpp`
— a shaped-single-surface rootless mode for its Wayland front end. Not the
architecture we wanted, but its hooks are called at *every* Window Manager
mutation point, and its menu open/close notifications carry exact dropdown
rects. We didn't have to find the seams; Wolfgang Thaller had marked them.

## The bugs, in order of embarrassment

**The dirty rects were in the wrong coordinate space, and the demo worked
anyway.** The QuickDraw accrue sites compute damage relative to the
destination's bounds — which for a biased window bitmap is *global* screen
coordinates, not buffer coordinates. Slice 1 clamped them as if they were
buffer-local. It happened to look fine because the first window sat near the
origin and every window starts with a full-buffer repaint. The bug only
became obvious while designing slice 2, staring at what `r - bounds.topLeft`
actually evaluates to. Lesson relearned: a screenshot that looks right proves
much less than it feels like it proves.

**The drag test that passed for the wrong reason.** The slice-2 test dragged
a window and found mid-drag position == final position — exactly what
live-move should produce. It was actually pc's *own* window-drag code moving
the frame; the guest never saw a drag at all. The tell came later, from an
unrelated probe: `elementFromPoint` returned the window frame with a
`dragging` class where the guest canvas should have been. Which led to…

**`style.display = ""` is not a no-op.** The menubar strip was focus-gated by
toggling `display` between `"none"` and `""` — which silently erased the
`display:flex` that pc's window-shower had set inline. The window's flex
layout collapsed, `cb-body` measured 0px tall, the canvas got clipped to
nothing, and every click fell through to the bare frame — where the
window-drag handler caught it. One character class of bug, three layers of
symptom. The fix is `visibility`, which doesn't fight the layout system.

## Menus, the Classic way

The menubar was Eric's design call and it matches what Apple did: the
Platinum bar appears across the top of the pc desktop whenever an Executor
window is focused. It's a chromeless strip window blitting the top
`MBarHeight` rows of the (otherwise invisible) screen framebuffer — because
menus are the one thing that still legitimately draws there. When
`MenuSelect` starts tracking, a full-desktop overlay takes the pointer
(exactly the modal grab the real Mac had) and renders each open dropdown as
a screen crop at the rects the engine reports. Fourteen classic menu items
render pixel-perfect over the pc desktop, and releasing outside dismisses
them like it's 1993.

![A vol: window mid-desktop after being dragged by its own Platinum titlebar,
sitting between native pc windows](assets/executor-frameless-windows/rootless-4-dragged.png)

## Where it landed

Frameless is now Executor's **default**. There is no Mac screen window at
all — the engine boots on a detached canvas (SDL happily blits to a canvas
that isn't in the DOM), the guest screen is sized to the pc desktop so guest
coordinates *are* desktop coordinates, and the Mac's windows are simply the
app's windows. The old single-window mode survives as the `framed`
decoration setting — the fallback for anything that draws straight to screen
memory, and a nice control group for debugging.

![The framed fallback: the whole 640×480 Mac screen in one pc window,
unchanged](assets/executor-frameless-windows/framed-fallback.png)

Known gaps, deliberately deferred: Mac cursor shapes don't propagate yet,
`GrowWindow` still commits on release, and a viewport resize after boot
doesn't grow the guest screen.

## Lessons

1. **Argue the architecture against the product goal, not against prior
   art.** Apple's crop-compositor was the "proven" answer, and it was the
   wrong one here — not because Apple was wrong, but because their constraint
   (run everything) isn't ours (run well-behaved apps beautifully; Machines
   exists for the rest). The deciding question was "what do you want windows
   to *do*", not "what did the experts ship".
2. **When a value serves two masters, bias the other input.** The
   `portBits.bounds` dual-duty problem looked like it demanded invasive
   coordinate surgery; a biased base pointer satisfied both consumers with
   zero API changes. Look for the degree of freedom nobody is using.
3. **Distrust tests that pass on the first try.** Both slice-2 "successes"
   (the drag, the early dirty rects) were false positives with plausible
   mechanisms. The probe that broke the illusion was the boring one:
   `elementFromPoint` and reading off what `r - bounds.topLeft` really is.
4. **Read the vendored source before designing around it.** The upstream
   rootless hooks turned a week of "find every Window Manager mutation
   point" into a grep. The best code you'll write is the code someone
   already left for you.

The first time the `vol:` window came up with its own titlebar — draggable,
closeable, overlapping a sticky note from a different operating system — it
stopped feeling like an emulator and started feeling like the Mac had moved
in. That's the whole desktop-metaphor bet, paid off in one screenshot.

## Postscript: the launcher strip that wouldn't stay down

After the merge, Eric noticed the Browser's launcher strip (the untitled
band of disk icons under the menu bar) acting **always-on-top** — popping
over unrelated pc windows whenever a Mac window closed. Before
special-casing it, we had to answer: is that a bug, or the Browser's
*design*?

The proof came from framed mode, where the guest composites its own screen
and our compositor can't be the culprit. Dragging `vol:` upward in
decreasing steps, pixel-scanning for its frame top after each drag: moves
land exactly as requested until the frame hits **y=68** — three pixels
under the strip's bottom edge — and hard-pin there. Big one-shot drags
released inside the band don't even pin; they snap back entirely, classic
`DragWindow` limit-rect behavior. The Window Manager knows nothing about
the strip, so that limit rect comes from the Browser itself: **the band is
un-overlappable by construction**. "Always on top" was authentic; raising
it above *other pc apps* was the amplification artifact (our guest→pc
raise mirror faithfully replayed a re-front that, in the Browser's
single-screen world, nobody could ever see).

The fix respected the intent instead of fighting it. The bridge now flags
the strip (`LM(CurApName) == LM(FinderName)` + untitled + full-width under
the menubar — the Browser ships inside Executor, so this is a check
against a known binary, not a heuristic) and the compositor treats it as
system chrome, like the Platinum menubar: no taskbar button, hidden when
Executor loses focus, exempt from the raise mirror. And since all the
Mac's chrome now vanishes when you focus another app, an **Apple tray
icon** became the way back in — click to re-front the Mac, right-click for
the new frameless ↔ single-window switch.

One more lesson for the pile: **before overriding guest behavior, make the
guest testify.** Twenty minutes of drag-bisecting in framed mode turned
"this looks wrong, patch it out" into "this is designed, preserve it — but
scope it to the world it was designed for."
