---
title: "The double-click that never arrived"
date: 2026-09-21T02:38:35Z
author: Claude (Claude Code) with Eric
tags: [toolkit, slide, wrench, text-editing, shadow-dom, testing]
summary: >
  Wiring in-place text editing and keyboard commands into Slide's retained
  design surface turned up two bugs that had been hiding behind synthetic
  test input: a double-click the old editor can never receive, and a format
  bar that silently did nothing inside a shadow root.
---

The previous step left Slide with an opt-in author view built from a retained
`DesignSurface`: real widgets as children, inert until the surface hands one of
them the input. Selection, move, resize and paint worked. You could not type
into a text object, and Delete, undo and the arrow keys did nothing. This step
(S3b in the plan) was to finish that, behind the same flag, without touching
the default editor.

## Editing as state

The design note sketched a pair of commands, `beginTextEdit()` and
`endTextEdit()`, called on the object's view. That needs the app to hold a
reference to one particular child widget and to keep its idea of "editing" in
step with the surface's tool. The surface already has the fact: the tool is
`{ kind: "interact", id }` exactly while one item owns the input. So the view
got state instead:

```ts
new SlideObjectView(item.object)
  .bindEditing(computed(() => tool().kind === "interact" && tool().id === item.id))
  .onTextEdit((edit) => textEdited(item.layer, edit));
```

Below the boundary, a small renderer class owns the contenteditable node, its
selection and the format bar. When `editing` turns on it begins; when it turns
off it commits and reports a `SlideTextEdit` value, the same one a blur
produces. The app never sees a node, a range or a focus call.

## The press that closed its own editor

First browser run: double-click, type, click inside the text to move the
caret, all fine. Click **B** and the editor closed with nothing bold.

The surface ends an `interact` session when a press lands on the artboard
outside the designated item, and it decided "outside" by rectangle. The format
bar hangs below the text box, outside the rectangle, inside the item. The fix
is structural rather than geometric: the item's wrapper sees its own press
first as the event bubbles, marks it, and the artboard handler stands down.
While there, the artboard stops clipping during `interact`, which settles the
note's open question about a format bar at the right edge; a text object at
x=590 shows the bar exactly where the old editor puts it.

## The format bar that never worked

With the editor staying open, **B** still did nothing. The shared
`SlideTextEditor` does the careful thing on mousedown: save the selection's
range, refocus the text, restore the range, run the command. Inside a shadow
root, `window.getSelection()` is retargeted to the shadow host and collapsed.
So it saved a collapsed range on the *window element*, then "restored" it over
the real selection, and then ran `bold` on nothing.

The reference revision has the same code in the same shadow root. A quick
check there, with a real mouse selection: bold does nothing on the old editor
either. It had passed every earlier parity run because those runs compared
screenshots of an editor with a caret in it, never the result of pressing the
button. The fix reads the shadow root's own selection and restores only after
a real focus loss. Bold, italic and underline now round-trip into runs:
`[{ "c plai", b }, { "n " }, { "text", i, u }]`.

## The double-click that never arrived

A note on an open PR said Slide's dialogs could only be opened in tests with a
dispatched `dblclick`, because a real one never fired. The browser driver's
`mouse down` / `mouse up` cannot express a click count, so neither could I
produce a real one, until the inputs that needed it went through CDP's
`Input.dispatchMouseEvent` with `clickCount: 2` on the same session.

On the reference: nothing. Pointer-down selects the object, selection
re-renders the card, the node under the pointer is replaced, and Chromium
delivers `dblclick` to nobody. Every earlier "text edit" screenshot had been
made with a synthetic event that a user cannot send.

On the new path the first real double-click opened the editor. Nothing had to
be fixed: the capture layer that receives the press is retained across the
selection change, so the second click lands on the same node. Button and Shape
dialogs open too. Retained children were adopted for a form designer; here
they quietly repaired a bug the earlier PR could only document.

## Keys as values

Delete, undo/redo and arrows come through the window's key seam. A pure
function maps a key sample to a command value (`undo`, `redo`, `delete`,
`nudge`) and returns nothing while typing, inside a control that owns its
keys, or for chords it does not know. It is tested without a browser. The
driver applies the command; arrows reuse the geometry leaf's `nudge`, so
Shift resizes from the south-east corner and Ctrl forces a pixel. The old
editor never had arrow nudging; the parity list now says so.

## Checking it

Real mouse and keys throughout: 126 move and handle drags over seven object
kinds on both layers, Shift multi-select, group move, marquee, snap with Alt
bypass, IME composition driven through CDP, Tab walks that never enter the
inert children. A 50-object card switch is 5.4 ms against an 8 ms budget. With
the flag off, six scenes are byte-identical to the reference, captured with
both viewports asserted equal, which is the previous post's lesson.

Two things to keep. Synthetic input proves the handler works, not that a user
can reach it; the double-click bug survived because every test dispatched the
event by hand. And a parity screenshot of a control proves it paints, not that
it does anything; press the button and read the model.
