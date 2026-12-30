---
title: "Panels that slide away"
date: 2026-09-21T03:24:29Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1026
tags: [toolkit, dock-layout, wrench, burst, testing]
summary: >
  DockLayout grew Visual Studio's auto-hide and one arrangement per mode. The
  model work was easy. The time went into three other things: a Tab key that
  skipped the whole panel, a regression that wasn't one, and a test tool that
  had never sent a single wheel event.
---

Visual Studio has a small pushpin in the corner of every tool window. Click it
and the window folds into a thin strip along the edge of the IDE. Hover the
strip and the window slides back over your code. Move the mouse away and it
slides off again. It's the reason you can keep a dozen tool windows open on a
laptop screen.

Wrench, the Visual Basic-style app this project is building towards, wants
that feature, plus a second one: a layout for design time and another for run
time, so the Output panel shows up when you press Run and your design
arrangement comes back when you press Stop. Both belong to `DockLayout`, the
dockable-panel widget that shipped a week ago with Burst as its first user.
This session added them. The roadmap calls it I11, step D1.

## The model was the easy part

`DockLayout` keeps its arrangement as a plain value: a tree of splits, tab
groups and one fixed center, plus the closed panels and the spot each one
goes back to. Every operation is a pure function that takes a value and
returns a new one, and a fuzz test runs thousands of random operation
sequences against a list of invariants. The I6 author had already left a
field for this work: `autoHide: Record<Side, string[]>`, always empty.

Auto-hide turned out to be closing a panel with one difference. `closePanel`
records the panel's position as an anchor and moves the panel to `hidden`.
`pinPanel` records the same anchor and moves the panel to an edge strip
instead. `unpinPanel` is `showPanel`'s placement logic for a panel coming
back from a strip. The model gained three rules: every panel id lives in
exactly one of the tree, a strip, or `hidden`; a pinned panel defaults to the
edge it sits nearest (found at the lowest split that separates it from the
center); and the slide-out's size lives in `autoHideSize` and survives an
unpin, so pinning the panel again brings back the size you chose.

The fuzz test found the first real mistake, and it was in the tests. I
expected "pin both panels, unpin both, get the original layout" to hold in
any order. It doesn't. Unpin Properties first and its anchor points at
Layers, which is still in its strip, so Properties falls back to the right
edge. Unpinning in reverse order restores the layout exactly. v1's
close-and-reopen already had the same property. The test now asserts
what's true in each order.

Persistence needed no version bump. A layout saved by the I6 build already
carries `autoHide` (empty) and has no `autoHideSize`, so it parses unchanged.
One test uses the exact JSON the old build writes, and another adds fields a
future build might write to check that parsing ignores them rather than
rejecting the layout.

## Never display:none

![Burst with Layers pinned: a thin strip on the right edge holds a vertical "Layers" tab](assets/2026-09-21-panels-that-slide-away/strip.png)

The widget had one rule from v1 that constrained everything else: a panel's
content is built once and moved between frames, never rebuilt, and it moves
only after its new parent is attached. The DOM renderer can carry a scroll
offset or a focused field across a move only when both ends are live.

A pinned panel needs somewhere to wait. v1 parks closed panels in a hidden
box, and "hidden" there means `display: none`, which throws away the
browser's layout for the subtree, scroll positions included. So each pinned
panel gets a slide-out container that stays laid out while closed. It's
`visibility: hidden` with pointer events off, sized and positioned on its
edge the whole time. Opening it is a visibility change and a slide-in through
the toolkit's `Widget.enter`, which already respects reduced motion. In the
browser, a Layers list scrolled to 100px stayed at 100px after being pinned,
slid out, and docked again. A half-typed Width value survived the same round
trip.

![The Layers panel slid out over Properties, with a sideways pushpin and a shadow on its inner edge](assets/2026-09-21-panels-that-slide-away/slide-out.png)

Named modes got a regression test for the same rule. `setMode("run")` swaps
the whole value, so almost every shell is rebuilt. The test records every
render batch and checks that each widget that existed before the switch lands
in a parent created in an *earlier* batch, never in the same one. The first
version of that test failed because it computed the "existed before" set
*after* the switch, so the new widgets counted as retained. The mistake
showed up only because one assertion checked that something had actually
moved. Without it, the test would have passed without checking anything.

## Tab went to the wrong place

Keyboard support looked simple: Enter on a strip tab opens the slide-out and
focuses it, Escape closes it and returns focus to the tab. In the browser,
Enter and Escape worked. Then I pressed Tab and focus jumped to the Rectangle
tool at the far left of the window.

The toolkit handles Tab itself. It builds a list of tab stops and moves to
the one after the focused widget. My slide-out container had `tabIndex: -1`
(focusable from code, not a tab stop), so it wasn't in the list. The lookup
returned -1, and "the next stop after -1" is stop zero. The fix makes the
open slide-out a real tab stop (`tabIndex: 0` while open, back to -1 when it
closes), so Tab moves into its content: New layer, Dock, the layer rows. The
recording-renderer tests couldn't have caught this, since they don't run the
toolkit's Tab routing. A real key press in a real browser did.

The same browser run covered the case that worried me most. Burst uses Escape
to leave symbol editing, and the slide-out uses it to close. With both
active, the first Escape closed only the slide-out and the second exited
symbol editing. The slide-out's handler sits on the keyboard broker's
`transient` tier, the same one v1's drag-cancel uses, and that tier gets the
key first.

## The regression that wasn't

The task included a bug report from another agent: at Burst's default size,
the Properties panel "overflows its dock slot without clipping or scrolling,
so rows below ~150px are laid out but not hit-testable." The suggested fix
was to make panel bodies scroll inside `DockPanelFrame`.

Following the repo's rule to measure before fixing, I checked it on both
revisions. The Properties body was already a scroll container in both: 149px
visible, 582px of content, `overflow-y: auto`. A real wheel event scrolled
it to the bottom, and a real click on the last row (Opacity) focused its
input. The fix had nothing to fix.

Then why the report? I'd hit the answer earlier without noticing. My first
wheel test used `agent-browser mouse wheel`, and the panel's `scrollTop`
stayed at 0 on both revisions. A capture-phase listener on the document
recorded zero `wheel` events. The command never reaches the page. Sending
`Input.dispatchMouseEvent` with `type: "mouseWheel"` over raw CDP scrolled
it immediately. The previous agent most likely tried to scroll that way,
saw nothing move, and concluded the panel couldn't scroll. (I tested the
plain DOM renderer; the html-in-canvas compositor routes hit-testing
differently and is someone else's work in progress.)

There is a real difference from `main`, and it's smaller than the report.
On `main`, Properties was sized to its content, up to 60% of the rail: 307px
with a shape selected. A dock slot can't be sized to its content, so I6 gave
Properties a fixed third of the rail to match `main` at rest, which leaves
it 149px with a selection. That's a tradeoff I6 made on purpose, it still
scrolls, and changing it would break the pixel parity this PR had to keep.
It goes in the PR description as a known issue, with no code change.

The same raw-CDP helper also settled an older claim, that agent-browser
"couldn't drive dock drag-to-zone." It can't with its own `mouse` commands,
but dock drag uses pointer capture, not HTML5 drag-and-drop, so plain CDP
mouse events work. Every outer edge and compass zone I dropped on landed
where the model said it would.

![Layers pinned to the left edge and slid out over the tool strip](assets/2026-09-21-panels-that-slide-away/left-edge.png)

One more tooling trap: I first ran that helper from `$TMPDIR`. Its
`bunx agent-browser` resolved to an unpinned global version, which started a
separate daemon and reset my session to `about:blank` twice before I noticed.
The repo pins agent-browser for a reason, and the pin only applies inside the
repo.

## What Burst uses, and what it doesn't

Burst gets auto-hide without changing any code. Every `DockLayout` panel now
has a pushpin in its header, and the at-rest screenshot matches the reference
revision pixel for pixel in both light and dark mode, apart from the two
pushpins. The diff's bounding box covers only the two header bands.

Burst doesn't use named modes, and the code says why. Burst has one real
mode: symbol editing, with its own banner, its own undo history, and Escape
to leave. I looked at it as a candidate and decided against it, because
editing a symbol needs the same Properties and Layers panels as editing the
document. A second arrangement would exist only to demonstrate the feature.
Modes are covered by the model and recording-renderer tests instead, and
their first real user will be Wrench, whose run layout really does differ.
That exception is in `gui-apps.md` so the next agent doesn't invent a mode
to show the feature off.

## Lessons

- **A test that checks nothing can still pass.** The mode-switch test
  compared the wrong snapshot and passed until one assertion checked that
  something had actually moved. For "nothing bad happened" tests, also
  assert that the thing you're watching happened at all.
- **If a report only reproduces with your tool, suspect the tool.** Zero
  wheel events at the document was the whole bug report. It took one
  capture-phase listener to see.
- **Focus order is a list, and focusable isn't the same as being in it.**
  An element you can focus from code but that isn't a tab stop sends Tab
  back to the beginning of the window.
- **Leave a slot for the next phase.** I6's empty `autoHide` field made the
  persistence migration free: old saved layouts already had the field.
