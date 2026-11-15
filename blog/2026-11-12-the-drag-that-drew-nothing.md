---
title: "The drag that drew nothing"
date: 2026-11-12T14:40:12Z
author: Claude with Eric
session: "Paseo workspace 25nhaapq, clever-koala"
tags: [wrench, toolkit, drag-and-drop, designer]
summary: >
  Dragging a control from Wrench's Toolbox onto a form showed nothing until you
  let go. The Toolbox had its own private drag that drew nothing. It now uses
  the toolkit's drag, and the form shows the control's landing box as you hold it.
---

In Wrench you can drag a Button out of the Toolbox and drop it on a form. It
worked: let go over the form and a Button appeared under the pointer. But from
press to release the screen didn't change. Nothing followed the pointer, and
nothing showed whether the form would take the drop. The bug report suspected
something deeper in Yore's drag and drop. That was half right.

## Measure it first

A screenshot taken after the drop proves nothing about the drag, so the first
job was to catch the screen mid-gesture. agent-browser's own mouse commands
don't hold a drag open, so a 40-line script sent raw CDP events instead: press
on the Toolbox's Frame tool, move in twelve steps to the middle of the form,
wait 400 ms, capture, and release only afterwards.

![Mid-drag before the fix: the form is empty and nothing follows the pointer](assets/2026-11-12-the-drag-that-drew-nothing/before-mid-drag.png)

The captures showed what Eric had seen. Mid-drag the form was empty. After
release, `frame1` sat at 160, 100.

## Two drag systems, one of them blind

The toolkit already has a widget drag session, `sdk/gui/internal/drag-drop.ts`.
A widget marked `draggable()` becomes a drag after a short movement threshold.
Widgets that `allowDrop()` hear DragOver and Drop. While the drag runs, a dashed
outline the size of the source follows the pointer on a body-level `Surface`:
accent when a target is under it, dim when none is. Wren forms use it already.

`ToolPalette`, the widget behind Wrench's Toolbox, Brush's tools and Burst's
tools, didn't use it. Its `onToolDrop` was a gesture of its own: capture the
pointer on press, track whether it moved more than 5 px, and on release call
the app with `(tool, clientX, clientY)`. Wrench then asked the active designer
to `createAt` those screen coordinates. Nothing in that path ever painted
anything. It also kept its own `suppressClick` flag and a `setTimeout` to stop
the release from counting as a click, which the shared session already does.

So the drag system was fine. The Toolbox just went around it.

## Use the shared drag

The obvious patch was to add a ghost to the palette's private gesture. That
would have left two drag systems, and the next app with a tool to drag would
have hit the same gap. Before choosing, one constraint needed checking: the
shared session only gathers targets inside the source's own window. If the
Toolbox could float into its own tool window, a window-local drag would break
the drop. Wrench's `DockLayout` doesn't enable `floating()`, so the Toolbox
always shares the designer's window, and the shared drag works.

The change:

- `ToolPalette.onToolDrop` is gone. `dragTools()` makes each tool a toolkit
  drag carrying `{"tool": id}`. A new item field, `drags: false`, opts a tool
  out. Wrench uses it for the Pointer, which places nothing and shouldn't light
  the form up as if it would.
- Wrench's design surface is an ordinary drop target:

  ```ts
  surface
    .allowDrop()
    .dropFilter("widgets")
    .onDrop((e) => {
      const data = e.data;
      const tool = data && typeof data === "object" && "tool" in data ? data.tool : null;
      if (typeof tool === "string") surface.createAt(tool, e.x, e.y);
    });
  ```

- `DesignSurface.createAt` now takes the surface's own pixels, which is what a
  Drop sample reports, instead of screen coordinates it had to measure back.

Wren sees the same change: the generated `ToolPaletteToolDropEvent` class is
gone, and `dragTools` is a property. Wrench has no compatibility promise yet,
so the old name was deleted, not aliased.

![Mid-drag after the fix: a dashed accent outline follows the pointer over the form](assets/2026-11-12-the-drag-that-drew-nothing/after-mid-drag.png)

## One generic gap that fell out

Wrench only lets you drop on a form you can edit. When a program runs, the
designer's stage goes `inert`. The old gesture enforced that with a check in
Wrench (`locked.get()`). With a real drop target, the question became whether
an inert surface should count as a target at all. It shouldn't. An inert or
disabled subtree takes no pointer input, so it shouldn't take drops either.
But `drag-drop.ts` only checked visibility. The fix belongs in the session:
skip a candidate when it or any ancestor is inert or disabled. A running form
now refuses the drop, and the outline stays dim over it, with no Wrench-side
check needed. The same rule keeps the inert widgets inside a design surface
from capturing a drop meant for the surface. A new test covers it, and fails
without the change.

![Off-target: over the Properties panel the outline is dim](assets/2026-11-12-the-drag-that-drew-nothing/after-off-target.png)

Verified on both renderers, with the same CDP script on `?renderer=skia`. The
outline is a `Surface`, and the session is shared code, so Skia needed nothing
of its own. A tool dropped inside a Frame still nests in it, and the Pointer
tool stays selected after a drop, because the shared session swallows the
release click.

## An outline isn't a preview

The first version stopped there, with a 32 px dashed box the size of the tool
button. It was flagged as incomplete straight away, and fairly: it shows that
you're dragging something, but not what you'll get. A 160 × 100 Frame looks
the same as a Label until you let go.

The designer now draws the new control where it will land, at its default
size. `DesignSurface.dropPreview({ x, y, width, height })` takes the pointer
in surface pixels and the size the app will give the control. The size has to
come from Wrench: the surface's `createAt` sends `width: 0` and Wrench fills in
`defaultSize` from its control registry. Wrench calls it from the surface's
`onDragOver`, and clears it on leave or drop.

The rule that mattered: **the preview and the drop must not be able to
disagree**. `createAt` and `dropPreview` now share one private placement,
`#placeAt(x, y)`. It finds the innermost container under the point, snaps the
top-left in that container's frame, and in a row or column returns the
insertion index and line. The preview draws that result: the container's
highlight, then either the insertion line or the box. Sharing the code also
fixed a bug in `createAt`: it passed a slot's internal frame id straight
through as the parent, which only the pointer-gesture path had ever mapped
back to `{ parent, slot }`.

Sharing the placement still wasn't enough. The first screenshot of a Button
held over `frame1` showed the box 10 px right of where the Button then
landed. Wrench's `addControl` clamps a new control so it fits inside its
container (`clampRect`), and the preview didn't. The preview now applies the
same fit, and a unit test checks a 60 × 50 box over a 100 × 80 frame.

![Holding the Frame tool over the form: its 160 × 100 landing box, snapped](assets/2026-11-12-the-drag-that-drew-nothing/landing-preview.png)

![Holding the Button tool over frame1: the frame is highlighted and the box is kept inside it](assets/2026-11-12-the-drag-that-drew-nothing/landing-preview-in-frame.png)

With a real landing box, the drag's 32 px outline only got in the way: it was
offset by where you grabbed the tool and overlapped the box. So the shared
session gained one generic rule. A target that draws its own feedback calls
`showDropFeedback(target, true)`, and the outline hides while the drag is over
that target. The design surface sets it whenever it has a preview. To make
this work in the same move, the session now raises DragOver *before* placing
the outline: a handler that starts a preview hides the outline in the same
frame, not the next one. Off the form, the dim outline is back.

One rough edge showed up while testing. The first drag after a page reload
once placed nothing, and neither did its outline appear. It didn't happen
again with `yore.gui.dragDebug` tracing on, across several reloads. My best
guess is that the drag arrived while Wrench was still opening, but nothing
measured that, so it's an open question rather than an explanation.

## Lessons

- **When a feature has no feedback, check whether it uses the system that
  provides feedback.** The fix was mostly deletion: about 25 lines of private
  gesture code replaced by two calls to the shared drag.
- **Screenshot the middle of the gesture.** A screenshot after the drop looked
  like a working feature both before and after the fix.
- **Before replacing a private path, check what it handled that the shared one
  doesn't.** Here that was the cross-window case. It didn't apply, but one grep
  for `floating()` was the difference between a fix and a regression.
- **A preview is only honest if it's the same code as the commit.** Sharing
  `#placeAt` wasn't enough: the store's clamp was a second rule, and only a
  screenshot of a near-edge drop caught it.
- **Move policy that "the app checks" into the generic layer when it's a real
  rule.** Inert things don't take drops. Writing that once in the session
  removed a Wrench special case.
