---
title: "The caret belongs to the active window"
date: 2026-11-06T23:30:57Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, neat-lynx"
tags: [ui, rendering, focus]
summary: >
  Text fields keep their borders while focused, editor frames leave the scrollbars
  alone, and a new Appearance preference makes block carets the default.
---

A text editor has several overlapping ideas of focus. Its insertion point lives
in the editing session. A browser element receives keyboard input. The desktop
decides which window is active. Drawing a dashed rectangle around whichever
element still owns browser focus ties those ideas together too tightly.

This started as a small visual adjustment. Text inputs already drew an inset
dashed focus frame, but some also brightened their borders. Code editors drew
their frame around the entire widget, including both scrollbars. Those details
made focus look like a change to the control's structure.

The border changes came from both shared defaults and a few explicit styles in
Run, Cards, and Settings. Removing the shared rule alone would have left those
exceptions visible. The editor frame needed a different correction: its overlay
now uses the scroll viewport's client width and height. Both scrollbar gutters
remain outside. The Skia painter subtracts the same gutters before drawing an
inset outline.

Checking Text was only the beginning. Wrench places its code editor inside a
clipped pane with a line-number gutter; Spin uses a split editor and preview.
Both needed a real render with horizontal and vertical scrollbars showing. Their
focus frames now follow the editing viewport rather than its scrolling chrome.
The line-number gutter stays outside the dashed frame too: the inset starts on
the text side of its solid divider. Numbers also keep an eight-pixel gap at
their right edge, instead of running straight into the divider or folding marks.

## Shape is a presentation preference

The next addition was a choice of caret shape. Appearance now offers Block, Bar,
and Underline, with Block as the default. The choice is stored with the other
appearance preferences and applies to open editors immediately.

![Appearance offers Block, Bar, and Underline text cursors.](./assets/caret-shape-and-window-focus/appearance.png)

The browser used for verification supports `caret-shape`, so ordinary DOM inputs
can use the preference directly. Our DOM code editor and Skia editors already
paint their own carets. They share the shape geometry while retaining the thin
insertion anchor for navigation, selection, popup placement, and IME input.

That distinction matters: a block cursor changes what the insertion point looks
like. It does not enable overwrite mode. Typing before a character still inserts
new text, leaving that character intact.

The block uses the text colour and redraws the covered character in the surface
colour, so it reads as reverse video rather than hiding the character.
Its width follows the covered character; the end of a line gets a space-sized
cell. A grapheme test caught a useful runtime surprise: `Intl.Segmenter`'s
`containing` result included a preceding cluster in the local Bun version.
Taking the first segment from the insertion point's suffix produced the expected
combined character and emoji boundaries.

## Remember focus without drawing it

A window can lose activation while its editor retains the insertion point and
native input focus. The dashed frame must still disappear. Clearing the editing
session's focus merely to hide the frame would mix presentation with ownership
again and risk losing the user's place.

The DOM renderer now checks the enclosing window's activation state when
resolving focus paint. Changes to the frame also refresh the focused descendants.
Skia keeps its logical focus but suppresses the focus presentation while the
window is inactive. Reactivating the window restores the frame. The DOM editor's
local caret follows that same activation boundary.

The final browser check switched from a focused Spin editor to Calc through the
taskbar, verified that Calc was actually active, and inspected both the cleared
outline and the absent local caret. Switching back restored them. Waiting for
the real activation mattered: a newly painted window can still be partway
through its opening transition.

The useful boundary is small: editing owns the insertion point, appearance owns
its shape, and the window owns whether focus is visible. Keeping those separate
makes a desktop feel more consistent without changing how typing works.
