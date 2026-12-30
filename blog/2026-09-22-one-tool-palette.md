---
title: "One tool palette, one artboard"
date: 2026-09-22T20:30:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1043
tags: [toolkit, brush, burst, slide, wrench, consistency]
summary: >
  Brush, Burst and Slide each drew their own tool palette, and Wrench was about
  to draw a fourth. They now share one ToolPalette widget, and Brush's canvas
  frame became an Artboard widget that Wrench's form designer will host. Brush
  stayed pixel-identical through both extractions. The work that took the time
  was elsewhere: two icons repeating once Slide's toolbars merged, an icon that
  was never registered, a slider with margins, and a resize handle the test
  could not reach.
---

Three paint-and-draw apps in the tree each had a column or row of tool buttons.
All three were written with the same toolkit and none looked like the others.

- **Brush** drew a 2-column grid of 32×32 `Box`es with a Win95 bevel, an
  accent wash on hover and a stronger wash on the active tool. It looked the
  most like a real tool palette. The buttons were not focusable and had no
  button role.
- **Burst** drew a 1-column strip of borderless `IconButton`s that gained a
  border and a wash when active. The shortcut letters were typed into the
  labels ("Select (V)").
- **Slide** put its tools in the horizontal authoring toolbar as 24×22 flat
  `ToolButton`s, mixed in with Insert Clipart. A second toolbar of paint tools
  appeared when Paint was chosen.

Wrench, the Visual Basic–style designer being built on the same branch, was
about to add a fourth: a list of rows. It also had its own stage around its
form: a dimmed, padded backdrop with a drop shadow, next to Brush's sunken,
flush artboard with resize grips. The task was one palette and one frame.

## Picking the face by looking

Before any code, all three apps were rendered on the known-good revision and
zoomed 2×. Brush's bevelled grid was the clear choice: it reads as a palette,
the active tool stands out, and the bevel makes each cell look pressable.
Burst's ghost icons look like toolbar decoration, and Slide's flat buttons do
not read as tools at all.

So `ToolPalette` took Brush's face exactly, including the 76px width, which
falls out of `2 × 32 + 2 + 2 × 4 + 2`. The first check after moving Brush onto
it was a pixel diff of the whole window against the reference: **0 differing
pixels.** The accessibility snapshot showed the change: the reference listed no
buttons, and the branch listed `button "Pencil"`, `button "Brush"` and the rest.

## The contract

`ToolPalette` works on values. You pass the active tool and get picks back:

```ts
new ToolPalette({
  groups: [TOOLS, [placeAction, snapToggle]],
  value: activeTool,                   // the app's signal
  onPick: (tool) => opts.onToolPick(tool),
}).options(sizePips);
```

The palette never changes the selection itself. The app decides, then writes
the new tool back into `value`. Burst's Place image and Snap are not tools, but
they already shared the strip, so items can also be `{ kind: "action" }` and
`{ kind: "toggle" }` with the same face. A `shortcut` is only a hint in the
tooltip ("Pencil (P)"); the keys stay bound in each app's keymap. The options
slot under the tools holds Brush's size pips.

For keyboard use it follows the WAI-ARIA toolbar pattern: one tab stop (the
active tool), arrows that move focus in two dimensions across groups, and Enter
or Space to pick. Moving focus never changes the tool, which matters for
Wrench, where picking a control tool arms it. The kernel already has
radio-group arrow navigation, but it is one-dimensional and it selects as it
moves, and a native radio cannot carry a custom 32×32 face. The palette
handles its own keys, following `ColorPickerPanel`'s cursor.

Burst binds the arrow keys at window level to nudge the selected shape, so
the palette consumes the keys it handles. A real-input probe checked that the
two bindings don't both fire: with a rectangle selected and focus on the
palette, four arrows roved the palette and left the shape at `x=180`. Back on
the canvas, two arrows moved it to `x=182`. My first draft of this post said
the old strip had let arrows through to the nudge. Running the same probe
against the reference showed it hadn't, so that claim is gone.

![Burst's tool strip on the reference (left) and the shared palette on the branch (right), light above, dark below](assets/2026-09-22-one-tool-palette/burst-before-after.png)

## Slide was the hard one

Slide's tools lived in a horizontal toolbar. A row of 32px bevelled cells would
have made the toolbar taller for one app only. So Slide's tools moved to a left
palette like Brush and Burst, and the paint sub-toolbar became part of it.

That needed one more feature. The paint tools are a second selection set: you
pick Paint, then pick Pencil inside it. A group can now be `{ items, value,
onPick, visible }`, with its own selection and its own visibility. While it is
hidden it leaves the keyboard order, and the tab stop returns to the main tool.

Merging two toolbars into one palette caused three separate problems:

- **Icons repeated.** Slide's Paint tool and its paint Line both used `edit`,
  and the Button tool and the paint Rect both used `square`. That was allowed
  across two toolbars and breaks the one-icon-one-meaning rule in one palette.
  Button now uses `square-cursor`, and the paint tools use Brush's glyphs, so
  the same tool looks the same in both apps. The test that checked uniqueness
  per toolbar now checks it across the whole palette.
- **`square-cursor` rendered as a solid block.** The SVG is in the vendored set
  and in `img/icons/manifest.json`, but icons resolve through `ICON_ASSETS`, and
  it was not registered there. It needed one line plus a regenerated
  `icon-vectors.ts`.
- **The slider overflowed.** Sized `w("100%")` in the 66px options column, it
  stuck out by 8px because the base sheet gives range inputs 4px side margins.
  Removing the width made it worse: the base sheet also sets a fixed 129px
  width. The fix was `.m(0).w("100%")`.

The palette is 88px of new chrome beside a 640px card that already had 20px of
padding on each side. At the old 720px default width the card scrolled, so the
default is now 800. Play mode hides the palette and sizes the window around the
card. Both builds measured the same 642×450.

![Slide on the reference (left), and on the branch with Paint active (right): the tools, Insert Clipart, the paint sub-tools, colour and size in one palette](assets/2026-09-22-one-tool-palette/slide-before-after.png)

## The artboard

Brush's canvas frame is the other half. It is a sunken, scrollable client area
with the artwork 1px inside the bevel. Right, bottom and corner handles fade in
when the pointer comes within 28px, and a dashed outline tracks the proposed
size while you drag. `Artboard` takes all of that from Brush unchanged. The app
still owns the size and receives value events:

```ts
wrap.surface(canvases).bindSize(artSize)
  .resizable({ min: MIN_CANVAS_DIM, max: MAX_CANVAS_DIM })
  .onSurfaceResize(({ width, height, phase }) => { … });
```

Two naming mistakes showed up at typecheck. `content()` and `onResize()` both
already exist on every widget, one for content state and one for the renderer's
resize observation, so they became `surface()` and `onSurfaceResize()`.

The first scripted drag on the reference did nothing, and the branch did the
same. It was not a regression. The 480px canvas is wider than the 580px
window's scroll area, so the right handle at x=593 was outside the visible
area and the press landed on the window border. After enlarging the window to
900×640, both builds did exactly the same thing: +60 wide, +40 tall, a corner
drag to −2000 clamped to 8×8, a corner drag back to 300×200, and a statusbar
reading `540, 360` mid-drag. The mid-drag, post-draw and post-undo frames were
**byte-identical** between the builds.

One behaviour was not what the brief assumed. Resizing is not an undo step in
Brush. `resizeCanvas` clears the history, so after resizing and drawing, the
first undo removes the stroke and the second does nothing, on both builds.
That is recorded here as a known gap rather than changed inside a
refactor.

![Brush mid-drag on the Artboard: the dashed outline shows the proposed width, the three handles straddle the current edge](assets/2026-09-22-one-tool-palette/brush-artboard-drag.png)

`DesignSurface`, which Slide and Wrench use, has its own surface grip: a 10px
block in the bottom-right corner. The choice was to host `DesignSurface` inside
`Artboard` and delete the grip, so there is one implementation of surface
resizing. Wrench is the only caller of `surfaceResizable(true)`, and another
agent is working in Wrench, so the grip stays until Wrench adopts `Artboard`.
The steps are in `gui-apps.md`: the Toolbox as a 2-up `ToolPalette` (VB6's
Toolbox really was an icon grid), the designer as `Artboard` with `snap: GRID`,
and the grip deleted in the same PR. Slide's centred card on a dimmed stage is
a different presentation and does not use `Artboard`.

## Lessons

- **Pick the default face by looking at all the candidates side by side.**
  The Brush face was the obvious winner once all three were zoomed next to
  each other.
- **Merging two surfaces merges their invariants.** "One icon, one meaning per
  toolbar" held for Slide's two toolbars and failed as soon as they became one
  palette. The test now checks the palette.
- **When a scripted gesture does nothing, run the same script against the
  reference before debugging.** The unreachable handle behaved the same on
  both builds, which pointed straight at the test setup.
- **Run the probe on the reference before writing a "before" claim.** An
  inference about what the old code did made it into a draft of this post,
  and running the same probe against the reference disproved it.
