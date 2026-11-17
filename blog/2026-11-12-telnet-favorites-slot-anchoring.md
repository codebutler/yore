---
title: "Twenty-one pixels and a press that named nobody"
date: 2026-11-12T22:52:35Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq"
tags: [wrench, telnet, skia, layout, debugging]
summary: >
  Telnet's Favorites list was clipped at the top and bottom, and double-clicking
  a favorite did nothing. There were two unrelated bugs, both in shared layers:
  a press event that named the list instead of the row, and a slot layout that
  took the window's opening size as the design.
---

The report came in three parts. In Telnet under the Skia renderer, the
Favorites list was cut off at the top and the bottom. Double-clicking a
favorite did nothing. And the area where the consoles go had an extra border.
A follow-up hint said to try resizing the window.

That hint is what reproduced it. At the default size the list looked fine,
with eleven rows and plenty of room. After a real CDP drag on the resize grip
made the window short enough that the list had to scroll, its scrollbar ran
straight past the bottom of the panel with no down arrow. Then a click on
*Telehack* scrolled the whole panel up by a row's worth, so *Yore Shell* lost
its top half:

![Before: the Favorites list after one click, scrolled up so the first row is cut in half and the scrollbar runs past the panel](assets/telnet-favorites-slot-anchoring/before-clipped.png)

The double-click opened nothing, in Skia or in the DOM renderer. So this was
not a Skia bug at all.

## The press that named nobody

`Repeater` handles double-click in one place:

```ts
this.onPressEvent((event) => {
  if (!this.#selectable.get() || event.clickCount <= 1) return;
  const index = this.#rowOf(event.id);
  if (index >= 0) this.#fireActivate(index);
});
```

`#rowOf` walks the rows looking for the widget the event names. A
flag-gated log on the pointer and press paths (`yore.repeater.pressDebug`, now
in the tree) settled it in one run:

```
[repeater] pointer down 844 row 1
[repeater] press 794 clicks 2 row -1
```

The pointer event named the row's text, widget 844. The press event named
**794, the Repeater itself**. A widget with a press handler becomes the
renderer's press target. Because the list subscribed to presses itself, every
press was reported on the list, and the list is not one of its own rows.
`ItemActivate` had never fired for a real double-click. The unit tests passed
because they emitted the press with a row's id, which is a shape no renderer
ever produces.

The fix keeps the row the primary pointer went down on and activates that one
when the press names the list. The new test emits the press the way a
renderer does, on the list's own id. It fails without the fix.

## Twenty-one pixels

The clipping looked like a scrolling bug, but it was a sizing bug. Telnet is
a Wrench app. Its Favorites `Repeater` sits in a DockLayout panel *slot*, and
its `DocumentLayout` sits in the dock's `center` slot. Both are designed with
Fill width and Fill height. A slot has no designed size, so the generated
code places the control at its rectangle and then, on the slot's first
resize, anchors it there:

```wren
static watchSlot_(slot, entries) {
  slot.onResize {|e|
    if (!done && …) {
      done = true
      for (entry in entries) place_(entry[0], entry[1], e.width.round, e.height.round)
    }
  }
}
```

`anchored` keeps a Fill axis's distance to both edges of its frame. Here,
though, the "frame" was simply the slot's first size, whatever the window
happened to open at. A temporary log on `anchored` printed the numbers:

| Control | Designed rect | Slot's first size | Far-edge gap kept |
|---|---|---|---|
| Favorites `Repeater` | 220 × 492 | 220 × 471 | **−21 px** |
| `DocumentLayout` | 680 × 492 | 679 × 494 | −1 px right, +2 px bottom |

The list was permanently 21 px taller than its panel, and 21 px was exactly
how far the click had scrolled it. The slot clips with `overflow: hidden`, so
the bottom 21 px (the scrollbar's down arrow) were never visible. A click
focuses the list, and focus scrolls the focused widget into view. The slot
could scroll by exactly that overflow, so the top row slid under the panel
header. The document area got the reverse: a 2 px strip of slot background
under the terminal, and a column clipped on the right.

These numbers depend on the window's size at the moment it opens. A bigger
saved window would have left the list a band of empty slot below it and the
console area a visible gap all round, which is probably the "extra border".
The existing test pinned this behaviour as intended ("keeps its designed
width until the slot has a size, then stretches with it"). That is true, but
the stretch started from an arbitrary gap.

The fix changes the rule. A Fill axis in a slot keeps its *leading inset* at
the far edge, so a control at the slot's origin fills the slot exactly,
whatever size the window opened at:

```wren
rect["frameWidth"] = how[2] == "fill" ? rect["x"] * 2 + rect["width"] : frameWidth
rect["frameHeight"] = how[3] == "fill" ? rect["y"] * 2 + rect["height"] : frameHeight
```

Fixed and Hug axes are unchanged. The Telnet `.wap` got one data fix of its
own: the empty-state note was a fixed 620×460 box at the slot's top-left, so
its text sat off-centre. It is now Fill × Fill.

![After: a short window, the Favorites list scrolls within its panel with both scrollbar arrows, and a double-click opened Star Wars](assets/telnet-favorites-slot-anchoring/after-scrolls.png)

## What to keep

- **Test events in the shape the renderer sends them.** A press emitted with
  a row's id tested a code path that never runs. The renderer picks the
  target, so the test has to as well.
- **The size a thing first has is not the size it was designed at.** If code
  anchors to "the first size we saw", its result depends on how the window
  happened to open. Use a rule that holds at any size.
- **Measure before choosing between a data fix and a runtime fix.** Editing
  the `.wap` rectangles would have hidden the 21 px at one window size and
  left the gap at every other.
- **Resize when a layout report seems not to reproduce.** At the default
  size, everything looked fine.
