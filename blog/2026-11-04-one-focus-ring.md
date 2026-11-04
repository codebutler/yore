---
title: "One focus ring: a scrolling border and the seven rings behind it"
date: 2026-11-04T13:45:35Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [toolkit, focus, renderer, skia, dom, accessibility]
summary: >
  Help's Contents tree scrolled its own focus border away. The cause was a
  misplaced scroll box, but chasing it turned up seven different focus rings
  across the desktop. They're now one dashed ring, drawn inside the border,
  defined once and drawn the same by DOM and Skia.
---

The bug report was small. Scroll the Contents tree in Help and the focus
border scrolls with the rows. In Filer, scroll the Places tree and the border
stays where it is. Same widget? Two tree controls?

It was the same widget. There's one `Tree`, and it scrolls itself: its
constructor calls `this.scroll()`, and its focus ring is an outline drawn
inset on its own box. Filer gives the tree `.grow().minH(0)` in a column, so
the tree is the scroll viewport and the ring sits on the viewport's edge.
Help wrapped it in a second scroller:

```ts
.pane("contents", new Box().grow().minH(0).scrollY().thinScrollbar().child(tree))
```

A plain `Box` lays its children out as blocks, and a block child keeps its
full content height. So the tree grew as tall as all its rows and never
scrolled. The outer box did the scrolling, and the ring was drawn around the
whole tall tree, so it went up and down with the content. The fix was one
line: `.pane("contents", tree.grow().minH(0))`.

The tree already had code that assumed this placement. `#ancestorScroller`
and `#viewport` walk up to find "the nearest scrolling container around the
tree", and a comment named Help as the reason. The toolkit had been bent to
fit one caller's mistake.

## The audit

An audit for the same mistake elsewhere found four confirmed cases: Help,
Viewer's Contents tree (a dock panel whose content was a `scrollY()` block
box), Cards' card list, and the file tree on Settings ▸ YoreNet ▸ Web Site.
Screen Saver, Installer and Scribe's debugger panes had redundant scrollers
around lists that already scroll themselves. Those happened to work, because
a `flexCol()` parent lets a scrolling child shrink, but they were one
refactor away from the same bug. All of them now let the widget scroll
itself.

## Seven rings

The second half of the report was the real job. The Tree's ring was solid,
while most other widgets used a dashed line, and the ask was one look across
the whole system. The new ring is dashed and *inset*: it does not replace
the control's border, it sits a pixel inside it.

Listing every focus style in the tree turned up these:

| Widget | Ring before |
|---|---|
| Tree, ListView | solid, on the border |
| DataTable, Sheet, IconGrid | dashed, on the border |
| Button (`dialog()` face) | dashed, 2px *outside* |
| Button recipe | solid 2px accent, inset 2 |
| Tabs, Sidebar rows, ToolPalette | dotted, inset 3 |
| Check boxes, sliders | solid, outside, from a stylesheet |
| Inputs, settings panels | solid, inset 1 |

They came from five separate mechanisms: widgets calling
`paintState("focus", …)`, callers calling `focusStyle(…)`, recipe defaults in
`widget-defaults.ts`, `checkControlPaint()` for the check box's box, and raw
`:focus-visible` CSS in `native-controls-css.ts`. Fixing the values while
keeping five places to set them would only reset the clock on the drift.

## One value, resolved once

The ring is now a value in `sdk/platform/renderer/focus-ring.ts`: 1px,
dashed, accent at 0.55, one pixel of gap. A state doesn't draw an outline any
more. It says `focusRing: "inside"`. `resolveWidgetStyle` is the single
function both renderers already call to turn a widget's state into paint, and
it now turns that flag into an outline once every state has been applied, so
it can measure against the *resolved* border:

```ts
const offset = placement === "outside" ? gap : -(borderWidth(paint) + gap + width);
```

The arithmetic follows from what an outline is: it covers `[offset, offset +
width]` outward from the border box. With a 1px border, pixel 0 is the
border, pixel 1 is the gap, and pixel 2 is the ring. That gives an offset of
-3 for a bordered control and -2 for a borderless one, and no call site ever
writes either number. In the toolkit it's `Style.focusRing()`, regenerated
into Wren, so a Wrench form uses the same call.

Three placements cover every case. `"inside"` is the default. `"outside"` is
for a control too small to hold a ring: a 14px check box with a 12px mark has
no inside, so the ring goes round the box and its caption, as Windows drew it
round the label. `"none"` is for a field whose row shows the focus instead.
SearchField, Console's prompt and the IP-address group put the ring on the row
with `focusWithin`, and the bare inputs inside them say `none`.

A bun test, `sdk/gui/focus-ring-rule.test.ts`, reads every `focusStyle`,
`focusWithin` and `paintState("focus")` argument in `sdk/`, `apps/` and
`shell/`. It fails if any of them contains `.outline(`, and it also checks the
recipe states in the renderer. When it first ran, it listed four call sites
the hand sweep had missed.

## The rings that weren't drawn

Checking each control in the browser found three places where the new ring
still didn't appear.

**Buttons fell back to Chrome's blue ring.** Settings ▸ TCP/IP's OK, Cancel
and Apply use the `tint-button` recipe, which had no focus state at all.
Keyboard focus showed the browser's rounded blue `auto` outline, which looked
like a style until it was compared side by side. The fix was a default:
`resolveWidgetStyle` starts the ring at `DEFAULT_FOCUS_RING[kind]` when focus
came by keyboard, so a button, text field or link gets one even if its recipe
and its program say nothing. Without that, every recipe someone adds later is
another way to get Chrome's ring back.

**The code editor's ring was set but hidden.** The editor's DOM layers sit at
`z-index` 1 and 2 and paint an opaque viewport, so an inset outline on the
host element is drawn underneath them. Adding `isolation: isolate` in the page
didn't change that. Before that, the editor wasn't even counted as focused:
keyboard focus sits in a private 1px `<textarea>` receiver, which the
interaction tracker classed as "a part of it that is no widget", so
`self=false` and no focus state applied. The surface now exposes its
`focusPeer` so focus there counts as the editor's own, and it draws the ring
in a top layer of its own.

**Captioned check boxes lost their ring entirely.** The first check box I
looked at was a bare `<input>` inside a label the app built itself, and it
looked fine. The common case, `new Checkbox("Remember me")`, is a `<label>`
wrapping the input, and it had the same `self=false` problem as the editor. The
old stylesheet ring on the input had been hiding that. Deleting the stylesheet
ring removed the only ring those check boxes had. Registering the compound
control's input in the same lookup fixed it.

## Two pixels in Skia

Skia drew the new ring correctly on screen. The full renderer suite then
failed one test, "threaded focused editor activation repaints its extent in
an ordinary window", which compares a bounded repaint against a full paint.
The two images differed at two pixels: `(115,2)` and `(149,60)`, one a dash in
the cached copy and a gap in the direct one, the other the reverse.

Skia's dash path effect trims the path against the clip before dashing. When
only part of a window repaints, the clip is smaller, the trimmed path starts
at a different place, and a dash boundary moves by one pixel. Square dashed
borders are now filled dash by dash, each side starting from its own corners
(`#dashedRect`), which is also how a browser lays out a CSS `dashed` border.
The pattern no longer depends on how much of the window is being repainted.
Rounded borders still use the path effect.

![Before and after: Help's Contents tree scrolled to the bottom (left: no ring
at the top, it scrolled away; right: the dashed ring holds the edge), a
connected tab, a text field and a footer button with keyboard focus — dotted,
solid, and Chrome's blue ring on the left; one dashed inset ring on the right](assets/one-focus-ring/before-after.png)

## Rings that showed up too often

Once every control had the same visible ring, a new problem showed up:
clicking a button left a dashed rectangle on it. The obvious fix was to
stop buttons taking focus on click, which is what the Mac does. That would
break the habit of clicking a button and then pressing Space or Enter, and
dialogs rely on it. Windows 9x drew the focus rectangle the moment you
clicked. Windows 2000 kept the click-to-focus but added *keyboard cues*:
focus rectangles stay hidden until the user presses a key. Browsers copied
that rule as `:focus-visible`. We now follow it everywhere.

The DOM's `InteractionTracker` already knew whether focus came from the
keyboard. The problem was that most rings ignored it. Recipe rings only
applied on keyboard focus, but any `paintState("focus", …)` applied on every
focus, mouse clicks included. Now `resolveWidgetStyle` checks how focus came
for every state: it draws a `focusRing` only for keyboard-visible focus, and
otherwise draws `"none"`, so the browser can't put its own ring there either.
Getting that to work turned up three more problems:

- **The arrow key after a click never reached the tracker.** The tracker
  listened for `keydown` at the document, but the toolkit's keyboard router
  handles keys before the document hears them. The kernel's `publicKey` now
  calls `renderer.keyboardUsed()` on every key that isn't a modifier or a
  command chord. The DOM feeds that to its tracker, and Skia sets its own
  flag.
- **`focus()` called by a widget showed the ring after a click.** A tree
  focuses itself when a row is clicked, and that request asked for a visible
  ring. In Skia, which has no browser doing the focusing, that meant a click
  always showed the ring. A request for a visible ring now follows how the
  user last acted: keyboard shows it, a pointer press hides it until the next
  key. Both renderers apply the same rule.
- **Focus rows kept their own outline.** A multi-select tree's focus row
  and a table's cursor row set an `outline` directly, which no renderer
  could hide. They now set `focusMark`. The renderer draws the ring on a
  marked row only while the focus stop around it has keyboard-visible focus.

## What's left

The ring is not on everything that can take focus. Engine canvases
(DOOM, ScummVM, DOSBox, Wine, Flash, WASM-4) call `.noOutline()`, and an
authored outline outranks a recipe's ring, so they show none. Rich-text
documents and the terminal have no ring either. Links in a Markdown article
are styled runs inside a `Text`, not widgets, so they can't wear one. On an
accent-filled selected segment (Help's TypeScript/Wren switch) the 0.55
accent ring is hard to see. A check box that fills its row draws the ring
round the full row width. And two audit cases were left alone on purpose:
History's two-tier list and Archiver's PDF preview.

## Lessons

- **When a toolkit widget carries code for one caller's placement, look at
  the caller.** `#ancestorScroller` was a workaround for Help, and it pointed
  straight at the bug.
- **Consolidate the mechanisms, not the values.** Seven rings came from five
  ways of setting one. One function now resolves the ring, a default covers
  every control that says nothing, and a test catches anyone who goes back to
  writing their own outline.
- **Consistency covers when a ring shows, not only how it looks.** A ring
  that is right in every pixel still feels broken if a click leaves it
  behind.
- **Deleting a fallback shows what it was hiding.** The `:focus-visible`
  stylesheet ring was the only reason captioned check boxes ever showed focus.
- **Pixel tests catch the clip.** Two pixels of dash phase were the visible
  sign that a dash effect depends on the clip. A bounded-versus-full repaint
  comparison is a cheap way to catch that.
