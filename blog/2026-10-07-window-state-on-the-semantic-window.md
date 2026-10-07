---
title: "The window that remembered itself in the wrong place"
date: 2026-10-07T20:58:03Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: c6d1d0e6-3dee-4454-ada8-931c3e7dc6a8
tags: [windows, native, skia, renderer-boundary, refactor]
summary: >
  Minimize ids, virtual-desktop membership, close actions, the unsaved mark and
  cluster drag visuals all lived on the DOM renderer's window handle, which
  doesn't exist on the native desktop. Moving that state onto the semantic
  Window, and making the renderer project it, was mostly deletion — plus one
  close path, one paint value and one focus bug the browser had all along.
---

Yore's window manager has been "DOM-free" for months, according to the
comment on the first line of `sdk/system/windows/internal/index.ts`. Line 10
of the same file imported the DOM renderer's `WindowHandle`.

That handle is the browser's private grip on a window's frame element. On
the native desktop, where Skia draws everything and there is no DOM, it is
`null`. So every place window policy wrote through it was written as an
optional call: `semanticWindowHandle(win)?.setWorkspace(index)`. On the
browser that worked. On native it quietly did nothing. The renderer-boundary
audit (#1490) listed the burn-down as a grep: `semanticWindowHandle(` in
`sdk/system`. Issue #1501 was to take that list to zero.

## What was actually stored on the frame

Reading every call site gave a map of state that lived in the wrong place:

- **The close action** was stored twice. `window-policy-state.ts` had one,
  the DOM handle had another, and `closeWindow` read only the DOM copy. A
  progress dialog's × button set its cancel on the handle; on native,
  `progressDialog` threw *"Dialog mount has no browser frame"* before it got
  that far.
- **Animating and the snap region** were "shared" through a callback the
  handle held into the semantic Window's state, so a DOM effect setting
  `data-animating` also flipped a policy flag. Two writers, one bit.
- **Workspace membership** lived in a `WeakMap` in `desktops.ts` *and* in
  `data-workspace` on the frame, with the map falling back to the attribute.
- **The minimize id** (`restoreWindow("dock-amp")`) was read back from
  `data-min-id`.
- **The unsaved mark** — the red close button on a draft with edits — was a
  `data-dirty` attribute policy wrote, a CSS rule painted, and the generic
  "unsaved changes, close anyway?" prompt *read back*. On native the prompt
  fell through to a different flag, so the two desktops disagreed about when
  to ask.
- **Cluster drag visuals**: when you drag Amp, the docked Viz and Playlist
  windows follow with their transitions switched off, then glide into place.
  That was `setDragVisual("dragging")` on the handle, plus a hand-fired
  `emitGeomSettled()`.

Most of the fix was deleting the second home of each value. The interesting
part was the three things a renderer genuinely has to *show*.

## Three values a renderer has to show

The rule from `platform-layering.md` is that a value crossing the renderer
boundary describes a toolkit concept, not a disguised DOM operation. So each
of these became a closed value both renderers realize.

**Unsaved** became a field of accepted frame state, next to `minimized` and
`maximized`. `setWindowDirty` applies it; the close prompt reads it; the DOM
projection writes the same `data-dirty="1"` it always did; and Skia paints
the wash and mark from one shared constant:

```ts
export const FRAME_UNSAVED_CLOSE = {
  mark: UNSAVED_RED,
  background: { mix: [UNSAVED_RED, { token: "button" }], ratio: 0.28 },
  pressedBackground: { mix: [UNSAVED_RED, { token: "button" }], ratio: 0.38 },
};
```

The DOM's CSS is now generated from that value instead of a hand-typed
`rgb(200, 60, 60) 28%`, so the two renderers can't drift. Review
of the plan pushed back on the easy alternative — a command the DOM honors
and Skia swallows is exactly the silent gap this epic exists to kill — so
Skia had to actually paint it:

![Three windows on the Skia renderer; the top one's close button carries the pink unsaved wash](assets/window-state-on-the-semantic-window/skia-unsaved-close.png)

**Carried** became a frame command, `set-carried` with phase `"carried"`,
`"settling"` or `null`. The DOM toggles the same two classes its own drag
uses. Skia returns `none`, with a comment saying why. Skia frames have no
geometry transitions, so there is nothing to switch off. The companion's
settle is now a semantic `geometry-settled` event, which reaches DOM
listeners through the browser glue and app `onGeometryChange` handlers on
both desktops.

**Covered dock edges** needed no new value at all. `cluster.ts` already hid
a docked window's shared border through the frame's retained paint. That
works on both renderers. Four `data-edge-covered` CSS rules did the same
thing again with `!important`. Those rules and the handle method feeding
them were deleted.

## The close path that only worked because of the DOM

The last `semanticWindowHandle` call in `window-actions.ts` was the close
itself:

```ts
if (member.frame) member.frame.remove();
else member.appWindow.dispose();
```

In the browser, closing a window meant pulling its element out of the
document. A disconnect observer then disposed the semantic Window. On
native, it meant disposing the Window. To make policy just call
`dispose()`, the DOM had to handle the reverse direction too: disposing a
Window had to take its frame off the desktop. It didn't. The DOM renderer's
`unmount` leaves the root element in place.

The DOM window root now owns that: `win.own(() => queueMicrotask(() =>
frame.remove()))`. The microtask matters. Removing the element fires
disconnect observers that dispose the mount. Firing them synchronously,
inside the dispose that's still running, would have re-entered a
half-disposed tree. The browser check confirmed parity: quit, kill, relaunch
and close all leave the same number of frames as on `origin/main`.

## The focus bug that was already there

D6 was smaller: `sdk/platform/focus.ts` captured `document.activeElement`
before the screensaver and refocused it afterwards. It now records the
*semantic* focus owner from the environment's input-routing scope, and
restoring asks that root's kernel to request focus. The renderer then
applies it, so native restores focus after a saver too.

Checking it in the browser turned up a surprise. On `origin/main`, with focus
in a Text document's editor, start the saver, blur, dismiss, and focus lands
on `BODY`. The old token held the shadow host — the window body `DIV` —
because that's what `document.activeElement` reports from outside a shadow
root. Calling `.focus()` on a div that isn't focusable does nothing. With the
logical token, focus lands back in the `TEXTAREA`. CLAUDE.md lists shadow
retargeting as platform code's most common bug. This one had been hiding
inside a feature that looked fine because the saver usually doesn't steal
focus at all.

## Proving it on native

There's no native desktop in this sandbox, so the proof is a new Bun test,
`window-policy-skia.test.ts`. It builds the same composition the native host
uses: a Skia environment, the desktop window system and the shared mount
transaction, with no DOM in the process. It drives minimize, restore by
mount id, the unsaved paint, close actions, a progress dialog's ×,
virtual-desktop moves, the carry commands and focus restore. Minimizing by
Window and moving between desktops already worked natively — their DOM
writes were extras. The rest did not: `restoreWindow("dock-amp")` found
nothing, `progressDialog` threw, a dialog's close action was never stored,
the unsaved mark and the prompt reading it fell through to another flag, a
carried member's settle never fired, and focus was never restored.

## What's left

The two files that still import `renderer/dom` under `sdk/system/windows`
are browser host glue. One is `semantic-window.ts`: the handle map and the
desktop policy the DOM renderer calls back into. The DOM window root now
registers those bridges itself from a policy object the window system hands
it, instead of policy importing the renderer to install them. The other is
`browser-window-mounts.ts`'s bootstrap imports. Both belong to #1502, which moves the browser composition out of
shared code. Native still rejects tray-minimizing windows (`trayId`). That
goes through shell anchors, which is D5, also #1502's.

## Lessons

- **An optional chain on a renderer handle is a TODO that compiles.**
  `?.setWorkspace()` reads as defensive. On the second renderer it means
  "this feature doesn't exist here."
- **Two stores for one value always grow a reader for the wrong one.** The
  dirty flag had three readers across two stores, and the two desktops
  answered "is this unsaved?" differently.
- **If a renderer has to show a value, give it the value, not a command.**
  `unsaved` as frame state got rollback, revision checks and a Skia
  projection for free. A `setDirty()` command would have needed all three
  rebuilt.
- **Verify against the reference, then look at what the reference did.**
  The focus check was meant to prove parity. It found a bug `main` had all
  along.
