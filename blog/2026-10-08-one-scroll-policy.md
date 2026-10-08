---
title: "One scroll policy, measured not remembered"
date: 2026-10-08T01:58:50Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_e1822b54-5cc1-4c7a-8472-790dc200497b
tags: [architecture, renderer, skia, input, scrolling]
summary: >
  Scrolling lived in two places: the browser's own defaults for the DOM
  renderer, and a hand-written wheel walk inside the Skia renderer, which had
  no keyboard scrolling and never revealed a focused control. A shared policy
  in sdk/gui now decides what a wheel, a key or a focus change scrolls, using
  step sizes measured from Chromium.
---

Press Page Down in a Yore window drawn by the DOM renderer and the window
scrolls. Do the same in the Skia renderer, the one that draws the native
desktop and `?renderer=skia`, and nothing happens. Tab to a button below the
fold and the DOM renderer brings it into view; Skia moves the focus ring
somewhere you can't see. The wheel worked in both, but through two separate
implementations: Chromium's in one, and in the other about ninety lines of
`skia-renderer.ts` that decided which scroller took the delta, swapped axes
under Shift, and multiplied line and page units.

That is finding B2 of the renderer-boundary audit (epic #1491, issue #1505).
The rule it breaks is the one about policy living in one renderer: a behaviour
the toolkit promises has to be decided in shared code, with each renderer only
realizing it.

## What "shared" means when one side is a browser

The obvious version is to stop letting the browser scroll at all: the toolkit
catches every wheel and key, computes an offset, and issues `scroll-to`. That
would have been a regression. A browser's wheel scrolling has trackpad
momentum, it latches a gesture to the scroller it started in, and it animates
keyboard scrolls. A `scroll-to` per wheel event would lose all three.

`platform-layering.md` already allows for this case. A native peer may execute
an operation if its behaviour matches the shared contract, provided that the
operation names a single executor. The kernel had used this for Tab, buttons,
checks and sliders. Scrolling now gets the same treatment:

```ts
readonly scrollExecutor: {
  readonly wheel: "shared" | "native-peer";
  readonly key: "shared" | "native-peer";
  readonly reveal: "shared" | "native-peer";
};
```

The DOM renderer declares `native-peer` for all three. Skia and the recording
test renderer declare `shared`. For a shared executor, the kernel runs
`sdk/gui/internal/scroll-policy.ts`, which reads each scroller's offsets and
extents through a new `scroll-metrics` command and moves them with `scroll-to`
or `scroll-into-view`. The renderer only reports and clamps.

## The numbers came from the browser, not from memory

The contract is "the same steps the browser uses", so the first job was to
find out what those steps are. I had a figure in mind for Chromium's page
step, 87.5% of the viewport. If I'd typed that into a constant, the result
would have been wrong.

I measured on main in the DOM renderer, using raw CDP key and wheel events
against a Help article and a code-built test window, and read `scrollTop`
after each one:

| Input | Viewport | Moved |
|---|---|---|
| ArrowDown | any | 40 |
| PageDown | 499px | 459 |
| PageDown | 200px | 175 |
| Space / Shift+Space | 200px | ±175 |
| Ctrl+ArrowDown, Shift+ArrowDown, Ctrl+End | — | 0 |

A 499px viewport moved 459px, not 437, so 87.5% alone can't be the rule. The
rule that fits both rows is the larger of 87.5% of the viewport and the
viewport minus 40px. That's Chromium keeping at most 40px of the old page in
view, which only matters once the viewport is taller than 320px. A test window
tuned to one size would never have exposed it.

The measurements turned up a second fact. With nothing focused, a key press
still scrolled the scroller the pointer had last pressed in. Blink keeps a
"mouse press node" for exactly this. Without the same behaviour, clicking an
article's text and pressing Page Down would do nothing in Skia, so the sink
gained `observePointerPress(id)`. Skia reports the deepest widget under a
primary press, the kernel keeps it per window, and the next focus change in
that window clears it. A key scrolls from that press if it came after the last
focus change, and otherwise from the focused control.

## The policy

The policy is small and pure, and it imports nothing beyond the renderer
types:

- **Intent.** A wheel becomes per-axis amounts in pixel, line or page units.
  Shift turns a vertical wheel sideways. A line uses the host's own line step
  when it gives one. A key becomes a line, a page or an edge, but only when
  unmodified; Space is the exception, with Shift sending it back a page.
- **Chaining.** Each axis goes to the nearest scroller around the target that
  scrolls on that axis and isn't already at the edge it's being pushed
  towards. This is the walk the old Skia wheel loop did, now shared with the
  keys.
- **Who keeps their keys.** Text fields, text areas, selects, sliders, code
  and rich-text editors, terminals, engines, web views and Sheet never lose a
  key to scrolling. A focused button or checkbox does, which is also what a
  browser does: arrows over a focused button scroll the page, and Space
  presses the button.
- **Reveal.** Tab and arrow traversal bring the control to the nearest edge.
  A program's `focus()` centres it only if it isn't already fully in view,
  which matches the DOM measurement (the programmatically focused button
  landed exactly in the centre). `preventScroll` is honoured at the policy
  layer, so Skia's own focus code still never scrolls.

![Before: in the Skia renderer on main, after nine Tabs the focused Button 8 is below the window's visible area; the window still shows Line 0 to Inner 2.](assets/one-scroll-policy/skia-tab-before.png)

![After: the same nine Tabs on this branch scroll the window so that Button 8, with its focus ring, sits at the bottom edge.](assets/one-scroll-policy/skia-tab-after.png)

## Checking it

The check that matters for the DOM renderer is that nothing changed, so I
captured `scrollTop` sequences on main and on the branch and diffed them.
Twenty-six steps through the test window (keys, wheel, nested chaining, ten
trackpad-sized 3px deltas, Tab reveal, `focus()`, `preventScroll`) came out
identical. So did Help, and so did the Add/Remove Programs list.

In Skia mode, the same twenty-six steps on main left the window at 0 for
every key. On the branch they match the DOM column line for line, apart from
two rows:

- **Shift+wheel.** A synthetic CDP wheel with Shift held reaches Chromium on
  macOS unconverted, so the DOM scrolled vertically. Skia's swap sends it
  sideways. On real hardware the OS converts the delta before the page sees
  it, so both renderers already receive `deltaX`.
- **PageDown in a single-line text field.** Chromium scrolls the page here.
  In Skia the shared editing session moves the caret. That's a question for
  editing policy, and this PR leaves it alone.

Two things I tripped over on the way, both visible only in the browser: Help
doesn't render at all under `?renderer=skia` on main ("Native font stack
workbench is not registered"), and the Add/Remove list scrolls only 51px in
Skia against 604 in the DOM. Both predate this change, and the second points
to a ListView layout gap rather than anything in the scroll policy.

## What review caught

The first version decided which widgets were scrollers by reading their
authored `overflowX`/`overflowY` in the kernel. Codex's review pointed out
that this is not the overflow anything is drawn with. A `ScrollView` authors
only `overflowY`, and CSS (and Skia's layout, which copies it) computes the
other, visible axis to `auto` beside it. The Tabs strip authors nothing at
all; its `overflowX: "auto"` comes from a recipe default. The old Skia wheel
loop had read the realized layout, so moving the decision up had quietly
lost sideways scrolling for both. The fix was to make `scroll-metrics` report
the overflow each renderer realized and let the kernel choose from that. A
test of a sideways wheel over a wide `ScrollView` fails on the earlier commit
and passes on the fix.

A second gap came up in my own review. The pressed-node anchor was guarded
only by the kind of the *focused* widget. A terminal or an engine owns its
keys through its own focus, so it can be pressed without ever becoming the
kernel's focus owner, and Space pressed into it would then have scrolled the
window around it. Keyboard scrolling now refuses any start that sits inside
a key-owning control.

## Lessons

- **Measure the platform before writing the constant.** I had the page step
  in my head and it was wrong for any viewport over 320px. One CDP key event
  and a `scrollTop` read settled it.
- **"Shared policy" doesn't mean "shared executor".** The browser's wheel is
  better at being a wheel than anything we'd write in its place. Declaring it
  as a named native-peer executor kept the DOM unchanged and still left Skia
  with one policy to follow.
- **Policy moved up still needs facts from below.** Authored state is what
  a program asked for; the renderer knows what it realized. When a decision
  moves into shared code, check which of the two the old code was reading.
- **Test the measurement, not the mechanism.** A test that compares
  `scrollTop` across revisions catches drift that a unit test of
  `planScroll()` can't see, such as Skia's ListView extent.
