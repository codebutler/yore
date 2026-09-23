---
title: "The form wears its window"
date: 2026-09-23T01:12:16Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_528346e1-9731-4958-87bf-85e8d7ab38ab
tags: [wrench, toolkit, window-frame, designer, visual-parity]
summary: >
  Wrench's form designer now draws the form inside the same window frame it
  will run in: titlebar, caption buttons, edges and grip, built by the code
  that builds real windows. At 1:1 the designer's frame and the running
  window match pixel for pixel, apart from a 1/255 rounding on the edges.
---

Open the WinForms designer and the form you are editing is already a
window: caption bar, icon, minimize/maximize/close, a border. You are not
drawing a rectangle that will *become* a window later. You are drawing the
window.

Wrench, Yore's Visual Basic–style IDE, drew a rectangle. It was a bare
client area on a tinted backdrop with a one-pixel spread shadow standing in
for an edge. Press Run and the same form came up in a real Yore window,
with stripes, a title pill and three little squares. The designer never
showed you any of that.

![Wrench before: the form is a bare rectangle on the backdrop](assets/2026-09-23-the-form-wears-its-window/designer-before.png)

The brief was strict. Draw the frame with **the same system code that
draws real windows**, not a lookalike, so that a theme change, dark mode or
a later chrome redesign reaches both at once.

## The frame was already half-split

The obvious fear was a 1,870-line `window-frame-renderer.ts` holding the
titlebar, drag, resize, collapse and projection all in one piece. Reading
it showed the opposite. The *construction* of a frame's chrome had already
moved into `sdk/gui`: `buildApplicationWindow` builds a `WindowTitleBar`,
`WinButton`s, a `WindowTitle` pill with a `WindowTitleLabel`, and a
`WindowResizeHandle`, all ordinary semantic widgets with fluent styles.
The DOM renderer realizes those kinds anywhere. It stamps `.yore-titlebar`
/ `.yore-close` on any widget of that kind, whether or not a live window
owns it.

The renderer-private attachment (`DomWindowFrameAttachment`) only exists
when a node carries `content.windowFrame`. It owns the frame box's inline
paint (from `FRAME_DEFAULTS`), absolute positioning, z-bands, drag/resize
wiring, and two small bits of paint: the bottom rule and the resize grip.

So the "refactor the renderer" commit was small:

- `buildWindowChrome(options)` now returns `{ titlebar, resizeHandle }`,
  and `windowTitlebarHeight(options)` is the one place the `20` / `14`
  (compact) metric lives. Real windows call it; so does the preview.
- The grip used to be painted inside the live attachment's `bindChildren`.
  It is now painted when *any* `window-resize` part is realized.

That second change is the only one that could move a real window's pixels,
so it got its own commit and a proof. The agent-browser shell harness
captured calc, tasks, glyphs, settings-network, text and wrench on the base
and the branch, in dark and again in light. Every window is identical
except a single one-pixel column in Text: the blinking caret.

## A picture, not a window

`WindowFramePreview` is a `Box` that wears `FRAME_DEFAULTS` (the same value
the Skia renderer's scene layout applies to a real `application-window`).
It hosts the titlebar and grip from `buildWindowChrome`, plus one client
box. It deliberately never gets `content.windowFrame` and never the
`.yore-window` class. That class is the desktop-obstacle selector, the
window manager's query target, the taskbar's. A designer preview that
carried it would have been a window the desktop could find.

Its input is a closed value:

```ts
new WindowFramePreview(surface)
  .bindLook(computed(() => formFrameLook(store.doc.get().form)))
  .bindClientSize(formSize)
  .onTitlebarPress(() => store.selectObject(""));
```

`WindowFrameLook` is `{ title, active?, border?: "sizable" | "fixed" |
"dialog" | "tool" | "none", utility?, close?, minimize?, maximize?,
collapse? }`. A title-only change calls `setLabel` in place; anything
structural rebuilds the chrome with `replaceChildren`, which keeps the
client subtree (the whole `DesignSurface`) live across the rebuild.

Two details took longer than they should have.

**`inert` would have eaten the click.** The caption buttons must not act,
and clicking the titlebar should select the form, as it does in Visual
Studio. The first instinct was `.inert()` on the chrome. But DOM `inert`
removes the subtree from hit testing, so a titlebar press would land on
whatever is *under* it. The buttons get `noPointer()` instead, so a press
on them falls through to the titlebar, which reports it as a value.

**Document CSS can't reach the preview.** A real window's bottom rule is a
`::after` on the window body, declared in `WINDOW_FRAME_CSS` in the
document head. The preview lives inside Wrench's window, in a shadow root,
and the document-level rule cannot see it. So the preview draws that rule
as a one-pixel overlay `Box` painted with `FRAME_EDGE.color`, at
`z-index: 1`, over the client's last row, which is where the body's
`::after` sits. It is the one piece of the picture that is not the same
code path, only the same constant. The pixel comparison below is what
shows it lands in the same place.

## Width and Height are the client area

The form's Width/Height are its client size. Wrench's run window is
mounted with `contentWidth`/`contentHeight`, so the frame is drawn *around*
that. The preview does the same, and exposes `insets`
(`{ left: 1, top: 21, right: 1, bottom: 0 }` for an ordinary frame) derived
from `FRAME_EDGE.width` and `windowTitlebarHeight`.

The Artboard's resize handles then had a choice: the client edge, or the
frame's outer edge. The outer edge reads right, and it is where the
reference designer puts them. But binding the Artboard to the *outer* size
would have broken snapping. Round a 502-pixel frame to the 10-pixel grid
and the client comes out at 498. So the Artboard got a small generic seam,
`bindSurfaceInsets`: the bound size, snap, limits and reports stay the
inner box's, while the stage, the drag outline and the handles grow to the
decoration's outer edge. Dragging the corner by (+43, +28) proposes 520 ×
350, the frame follows live, and one Undo puts it back.

Midway, a course correction came in: the frame touched the bevel at the
top-left. That became `Artboard.surfaceMargin(px)`, one grid cell in
Wrench and still 1px for Brush. The first screenshot after the change
looked identical to the one before it. The page's ES module cache still
held the old Artboard, and `killApp` + `openApp` only re-ran the cached
module. A page reload fixed it.

![Wrench after: the form in its window frame, a grid cell in from the edge](assets/2026-09-23-the-form-wears-its-window/designer-after.png)

## The model had one bit; VB6 has four properties

The form model knew `resizable` and nothing else. VB6's form has
BorderStyle (None / Fixed Single / Sizable / Fixed Dialog / Fixed
ToolWindow), ControlBox, MinButton and MaxButton. Those four replace
`resizable` now, and old files migrate (`resizable: false` → Fixed Single,
matching what the run window already did with it).

A designer that draws BorderStyle while the run window still reads
`resizable` would be a designer that lies. So one small pure module,
`form-chrome.ts`, maps a form to a `WindowFrameLook`. The designer feeds
it to the preview, and the run window's mount spreads
`windowFrameFlags(look)` into its options. `mountToolkitWindow` gained a
`noCollapse` flag for dialog frames. There is one description and two
consumers, so they cannot drift apart.

## Proving it

The acceptance test was the run window against the designer at 1:1. Both
came out 482 × 341 outer (480 + 2 edges, 320 + 1 + 20). Compared pixel by
pixel, ignoring the 2px drop shadow (which composites over different
backdrops), the titlebar, buttons, title and client are byte-identical.
190 pixels on the translucent side edges differ by exactly 1/255. The live
window sits on its own compositing layer (it carries a 3D transform for its
open animation) and blends `accent / 0.55` with slightly different rounding.

| Run window | Designer frame | Diff (red = differs) |
| --- | --- | --- |
| ![The running Form1 window](assets/2026-09-23-the-form-wears-its-window/run-window.png) | ![The designer's frame around Form1](assets/2026-09-23-the-form-wears-its-window/designer-frame.png) | ![Differences only in the outer shadow](assets/2026-09-23-the-form-wears-its-window/frame-diff.png) |

## What is still missing

- **No caption icon.** On Yore, a titlebar shows an icon only for document
  windows, and the run window has none. A designer icon would break parity,
  so the widget does not offer one.
- **The bottom rule is a widget, not the body's `::after`.** It uses the
  same constant, draws the same pixel, and sits in the same place. It is
  still a second realization of one line of chrome.
- **The Skia renderer** paints the preview through its generic widget
  path (`FRAME_DEFAULTS` is its own frame default), but it does not paint
  resize-grip marks for any window yet, so neither does the preview there.

## Lessons

- **Look for the split before building one.** "Refactor the fused
  renderer" turned out to mean exporting a function and moving one paint
  call. Reading which layer owned what saved a much larger refactor.
- **A class name can be an API.** `.yore-window` is how half the desktop
  finds windows. A picture of a window must not wear it.
- **Keep sizes in the units the user edits.** Snapping the outer box of a
  decorated surface gives a client size nobody typed. Decorations belong
  around the model's size, not inside it.
- **After an edit, reload the page before believing the screenshot.**
  Killing an app does not re-import its modules.
