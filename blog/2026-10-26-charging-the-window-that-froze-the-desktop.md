---
title: "Charging the window that froze the desktop"
date: 2026-10-26T12:48:35Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/7d8b087b-ac46-431a-a540-b7d3afd871c5
pr: https://github.com/codebutler/yore/pull/1982
tags: [performance, skia, renderer, instrumentation, windows, freeze]
summary: >
  The desktop could already tell that its main thread was busy, but not which
  window it was busy for. A per-window ledger now charges layout, painting and
  dispatch to the window frame that caused them. Its first real measurement
  found that an idle Markdown preview was holding the whole desktop to 20 frames
  a second.
---

When #1961 froze the desktop, one window spent over a minute inside a single
`Paragraph.layout` call and every other window stopped with it. The frame-clock
watch (`yoreFrameClock`) can record a stall like that: a long gap between
frames, and a long task covering it. It can't say whose task it was. The
thread was busy, but nothing recorded which window it was busy for.

Epic #1975 ("one app must not freeze the desktop") starts with that missing
number. Before the desktop can mark a window Not Responding (#1970), it needs
to know which window keeps blowing its frame budget. This session built the
meter: #1969.

## What to charge, and to whom

Every Yore window is its own retained tree, and under the Skia renderer
each tree is laid out and painted on its own (`renderer.tree(frameId)`). That
gives a natural key: the window frame's id, the same one `Window.frameId()`
returns and the renderer's frame registry already uses. The work to charge
splits into three kinds: scene layout (Yoga plus text measurement), painting,
and dispatching the window's input and event handlers.

The first real design decision was **self time**. Slices nest all the time. A
pointer sample flushes layout for a hit test, raises an event, and the handler
reads a rect, which flushes layout again. If each of those were charged with
its inclusive duration, one click would be counted three or four times. The
ledger keeps a stack of open slices instead, and each instant goes to the
innermost one:

```ts
const charge = budget.begin(this.scene.rootId, "layout");
try {
  this.#flush(expandedOnly, motionWasActive);
} finally {
  budget.end(charge);
}
```

When a slice closes, its time minus its children's is charged to its window
and kind, and its parent learns how much of its span went to *other* windows.
That second number gives each window a "worst single slice", meaning how long
it held the thread in one go, with any time another window spent nested
inside it subtracted. The integration test checks the invariant that makes
the dump trustworthy: across two mounted Skia roots, the windows' totals add up
to the frames' total, so no instant is counted twice.

## Where the hooks went

The plan was to hook at the renderer boundary only: `SkiaTree.flush()` for
layout, `drawSurface` for painting, `#paintMirror` so a taskbar preview charges
the window it previews. Text measurement inside a flush gets its own `text`
kind, but only while the debug flag is on, because that costs a clock pair per
measured paragraph.

Keys broke that plan. The Skia desktop delivers keys through a broker
(`keyboardDelivery: "broker"`), and `SkiaWidgetRenderer.keySample` throws
outright in that mode, so no key ever passes through the renderer. Charging
"the tree whose focus isn't null" would have been a guess, since several trees
can hold a focus id at once. The place that actually knows is the widget
kernel's input routing scope: `#dispatchCaptured` has the focus owner's root,
or the window that leads when nothing is focused. Each mounted root now
exposes its frame id as `budgetFrame`, and the key is charged there.

Once one charge lived in the kernel, the others followed. The kernel is where
every renderer's events land (`eventSink`), where patch batches are flushed to
`renderer.apply`, and where button, check, slider and editing input arrive.
Charging those in the kernel covers both renderers with one edit, so the DOM
renderer got dispatch accounting without changing `dom-renderer.ts`. What DOM
can't have is layout and paint. The browser does those for the whole document
in one pass, and JavaScript can't split it by window.

## Two bugs the tests caught

Neither was subtle once a test failed.

A presenter that draws frames (the Skia desktop) closes the ledger's frames
itself. The DOM has no such loop, so the ledger takes a bound frame clock and
closes a frame on the next animation frame after a charge. My first version
called the public `endFrame()` from that callback, and `endFrame()` is what
marks the caller as a presenter. So the fallback clock switched itself off
after its first frame. The fix was a private `#closeFrame()`, with only the
public entry point claiming the presenter role.

The other one was in a test's expectation, not the code. I'd asserted that
window A's worst slice was 3 ms, where A's handler ran 3 ms of its own, B's
update ran inside it, and B's update measured A again for 5 ms. The code said
5. The code was right: that nested measure was a contiguous 5 ms on A. Fixing
the test pinned down what "slice" means before #1970 builds on it.

## Off unless someone reads it

The ledger records only while the debug flag is on or a subscriber exists.
#1970's policy will subscribe with the flag off, so "active" can't mean "flag
on". When nobody is reading, `begin` is one boolean check that returns 0
without touching the clock.

That had to be measured, not assumed. `scripts/bench-window-budget.ts` mounts
eight Skia roots on CanvasKit's CPU backend (one long Markdown article and
seven light windows), changes all of them every frame, and alternates blocks
of off, on, and detail so drift on the shared machine lands on every mode:

| mode | median ms/frame |
|---|---|
| off | 11.937 |
| on (a subscriber) | 11.814 |
| detail (the debug flag) | 11.748 |

That's 87 slices per frame. One begin/end pair costs 8 ns when off and 97 ns
when on, so about 8 µs a frame, well inside the noise. In the browser, an A/B
toggle on the debug global (`yoreWindowBudget.record(false)`) gave a 50.0 ms
median frame with accounting off and 50.0 ms with it on (n=180).

## What the first dump said

Under `?renderer=skia`, with Calc, Clock and Text open on a 237,000-character
Markdown file, twelve resizes of the Text window took 3,004 ms of wall time.
The ledger charged 2,833 ms of it to Text and no more than 27.5 ms to any other
root. The identity check passed too: `windowSystem(win).frameId()` for Text,
Calc and Clock (513, 4449, 4482) were exactly the keys in the dump.

![Two bar charts of main-thread self time per desktop root over twelve window resizes. Resizing big.md: Text 2,833 ms, every other root under 28 ms. Control, resizing small.md: the idle big.md window 928 ms, small.md 82 ms, the rest under 30 ms.](./assets/charging-the-window-that-froze-the-desktop/per-window-cost.svg)

The issue had assumed the cost was layout, and the dump disagreed. Of Text's
2,833 ms, 1,507 went to layout (172 of that to text measurement) and 1,115 to
painting.

The control run was more surprising. With a small Markdown file in a second
Text window, twelve resizes of *that* window charged it 82 ms. The big file's
window, which nobody touched, was charged 928 ms of painting in the same run.
Skia repaints every tree every frame, and that preview costs about 37 ms to
paint, so one idle document held the whole desktop at three vsyncs a frame,
about 20 fps. That's exactly the kind of problem #1970 has to catch (a window
over budget every frame without doing anything), and a strong case for not
repainting a tree that hasn't changed.

## The instrument that read zero

One run reported 0 ms of `key` time while typing visibly changed the document.
That was the test harness, not the hook: agent-browser's `keyboard type`
inserts text with CDP's `insertText`, which fires input events and never a
keydown. That time showed up under `input` (editing), where it belonged.
Five `press ArrowDown` calls put 3.1 ms under `key` for Text. A zero from an
instrument can mean "absent" or "never exercised". Checking which one is part
of reading it.

## What to take from it

- **Charge self time, and test the sum.** "The windows add up to the frame"
  is a one-line assertion that rules out double counting.
- **Put the hook where the identity is known, not where the plan said.** The
  renderer never sees Skia's keys. The kernel's routing scope knows exactly
  whose they are, and putting the hook there made DOM dispatch free.
- **Measure the cost of measuring, with a control.** Alternating off/on blocks
  keeps machine drift out of the comparison.
- **Run the control even when the main result looks done.** The headline
  (Text charged for its own resize) was expected. The control found the
  finding: an idle document charging the desktop on every frame.

`localStorage["yore.windows.budgetDebug"]="1"`, reload, then
`yoreWindowBudget.dump()`.
