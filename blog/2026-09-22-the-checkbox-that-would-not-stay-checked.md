---
title: "The checkbox that would not stay checked"
date: 2026-09-22T20:20:00Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_d1d5fe11-9cf2-43ae-8e77-d2d1fb7e6eb7
tags: [wrench, propertygrid, toolkit, undo, visual-basic]
summary: >
  Wrench F2 gave the form designer a Properties window: a shared
  PropertyGrid grown by four row kinds, MIXED values, a sticky property and
  type-to-edit, over a model-level undo history. Every unit test passed. Then
  a real mouse clicked the Enabled checkbox, the box ticked, and nothing
  happened — because a row that wanted to know it had been clicked was
  quietly stealing every click inside it.
---

F1 of Wrench, the Visual Basic–style form designer, ended with a designer
you could draw buttons on and a status bar that told you where they were.
F2's job was the thing that makes it feel like VB: the Properties window.
Select a control, see every property it has, change one, watch the form
change. Select two, change their caption together. Press ⌘Z and have it all
come back.

Almost none of that needed new UI. The toolkit already had a `PropertyGrid`
— Burst's Properties panel runs on it — so the work was to teach it what an
IDE inspector needs and keep Burst exactly as it was.

## Growing a shared widget without moving its first user

Burst's grid had three row kinds: number, enum, colour. Wrench needed four
more (text, multi-line, boolean, read-only), and four behaviours the grid had
never had:

- **MIXED** — a multi-selection whose values differ shows the row blank, and
  an edit still applies to every selected control.
- **A sticky selected property** — pick `Caption`, click another control,
  and `Caption` is still picked. It has to survive the grid rebuilding its
  rows for the new object.
- **`focusRow(key, typed)`** — type-to-edit. With a control selected on the
  form, pressing a letter jumps into the picked property with that letter
  already typed, VB6's quiet superpower.
- **Colour that can mean "the theme"** — `BackColor` defaults to following
  the light/dark palette, so the row needs a way back to "no fixed colour".

Alphabetic/Categorized and the description strip under a splitter stayed
*outside* the widget. The grid never reads a spec's `category` or
`description`; the app groups specs into sections and reads the selected
key's description itself. That keeps the widget small and gave the one rule
that everything else hangs on: **the sections signal must not depend on the
document.** The grid rebuilds its rows whenever sections change; if they are
derived from the document, every keystroke of a preview rebuilds the field
under the caret and the commit never arrives. Wrench keys its sections on the
selected *types*, the form-vs-control choice and the view — so selecting
`Button2` after `Button1` is a values-only push and nothing rebuilds.

## One undo step per gesture, including the ones that preview

The history is `createHistory` over the immutable form document — each
snapshot is just the previous document object. The interesting case is a
property that previews: arrowing through the colour palette, typing into a
number. Previews write straight into the document so the real button on the
form repaints live, but they must not each become an undo step. So the store
remembers the document from before the first preview; a commit rewinds to
it, records that as the step, and lands the final value; a cancel just
rewinds. The browser run confirmed the edge the tests were built for: open
`BackColor`, arrow twice (the button goes grey), Escape (it goes back), and
the next Undo reverts the *previous* edit, not a colour nobody chose.

## Then a real mouse

With 60-odd recording-renderer tests green, the browser pass started, and the
first real click on the `Enabled` checkbox ticked the box — and did nothing.
The model still said `enabled: true`. The next probe said the checkbox was
checked again.

Instrumenting the native input told the story in five events:

```
pointerdown:false:true
mousedown:false:true
click:false:false
input:false:false
change:false:false
```

The DOM did toggle. The toolkit never heard. The renderer's click handler
picks its target with `interactionAttachment(tree, event, "press")` — the
nearest element *with a press handler*. A checkbox has none of its own; its
toggle is settled through a native-check operation that begins on that click.
And the grid row had just been given an `onClick` so it could select itself.
So every click inside the row became the *row's* press, the checkbox's
operation never began, and when `change` arrived with nothing pending the
renderer did the correct thing for an unexplained change: it put the old
value back.

The recording renderer could not have caught it — it has no notion of which
ancestor a native click is routed to. The fix was one line of intent: the row
selects on pointer-*down* (`onPointer`), which does not claim the press. The
regression test asserts the structural rule instead of the symptom: no
ancestor of a grid checkbox may register a press handler.

The same instinct caught the next problem before it shipped. Selection
tracking made every grid row highlight on click — including Burst's, which
never asked for it. Row selection became opt-in: only a grid that binds a
selected key gets the highlight, the pointer handler and the label-focuses-
editor click. Burst was then compared against the integration branch at a
matched viewport — at rest, after clicking property labels, and with a
rectangle selected: 0 differing pixels in its Properties panel each time.

![Wrench's Properties panel in dark mode with Caption stuck as the picked property while Command1 is selected](./assets/wrench-f2-properties/sticky-caption-dark.png)

## A course correction mid-phase

Partway through, the direction changed on three points, recorded as overrides
in the plan's decisions log. Wrench would have **no menubar**: the File/Edit/
View/Help buttons F1 shipped became a plain toolbar of icon buttons with
tooltips, and the window's titlebar document menu — which already carried
New, Open, Save As and Revert — became the only menu, with the dock's View
rows riding in the way Burst's do. **`CommandButton` became `Button`**: a
module rename, a Toolbox label, and default names `Button1`; F1 had already
stored the type id as `"button"`, so existing files needed no rewrite, and
the spelled-out names get a small alias table that F9's `.frm` import will
reuse. And the **form canvas and the Toolbox stay as they are** for now,
because a shared canvas frame and a shared tool palette are being extracted
from Brush, Burst and Slide for every app to adopt together.

The branch also had to absorb F1's squash merge, which arrived as eleven
add/add conflicts. The only real change on the other side was a review fix —
a failed read must not become a blank project that autosave then writes over
the real file — and it had to be re-applied to F2's new *Revert to* path too,
which reads the same way.

![The name check refusing "bad name" with the rule it broke](./assets/wrench-f2-properties/name-rejected-dark.png)

## What the tests missed, and what caught it

One more: the full suite, not the Wrench suite, failed a view test with
`CSSStyleSheet is not defined`. The view showed a refused name through
`alertDialog`, which mounts a real window. Run alone the stray rejection was
harmless; run among 530 files it landed on a test. The view now reports
refusals through an option and `index.ts` owns the dialog — the rule that
views are UI-only, enforced by a test harness instead of a reviewer.

![The designer in light mode after a round trip: a centred red 22px label and a disabled button, every property preserved](./assets/wrench-f2-properties/properties-light.png)

## Lessons

- **A press handler on a container is not neutral.** In this renderer the
  nearest press handler owns every click beneath it, and native controls that
  settle through their own operation (checkboxes, radios) lose. Select rows
  on pointer-down.
- **Derive structure from shape, values from data.** A list that rebuilds on
  every document change will eat the edit that is in progress.
- **Make new behaviour on a shared widget opt-in, then prove it.** Burst never
  asked to have selectable rows; a pixel diff at rest *and* after clicks is
  what shows it still doesn't.
- **A recording renderer proves contracts, not routing.** The two bugs that
  mattered here lived in how the browser delivers a click and in what a real
  dialog needs to mount. Only a real browser and the full suite found them.
