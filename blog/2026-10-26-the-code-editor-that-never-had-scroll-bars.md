---
title: "The code editor that never had scroll bars"
date: 2026-10-26T00:53:11Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/b52bbe20-274b-48d2-8d67-b3142e4c5bb1
pr: https://github.com/codebutler/yore/pull/1952
tags: [skia, renderer, scrollbars, code-editor, layout, debugging]
summary: >
  Spin's code editor had no scroll bars under ?renderer=skia, and the report
  said Wrench's did. Neither did: the Skia code editor scrolled inside itself
  and never told layout it had anything to scroll.
---

The bug came in as a comparison. Under `?renderer=skia`, Spin's code editor
had no scroll bars, and Wrench's did. So the question was what Spin was
doing differently.

Spin did have one obvious difference. Its editor is built with an extra
`.clip()`, which sets `overflow: hidden`, and in Skia the scroll bar gutter
is decided from a box's overflow. That looked like the answer, but I opened
both apps before writing anything.

![Spin under Skia before the fix: the editor's text runs past the bottom and the right edge, with no scroll bars.](./assets/skia-code-editor-scroll-bars/before-spin-skia.png)

Wrench had no bars either. Its Code Only project overflowed sideways (line 3
and line 8 run off the right edge) with no horizontal bar. After pressing
Enter until the module reached 42 lines, the view scrolled to line 24 with
no vertical bar. The comparison was wrong: the bars Wrench seemed to have
were the DOM renderer's. `.clip()` didn't matter either, since a `hidden`
box gets no gutter and a `visible` one gets none too.

## Why no editor had bars

Skia draws scroll bars for exactly one kind of thing: a box whose layout
scrolls. `scene-layout.ts` notices `overflow: auto`, walks the box's children
to see how far they reach, reserves a gutter between border and padding, and
the painter draws the bars there. Hover, the arrows, track paging and thumb
drags all read that same gutter.

The code editor fits none of that. It is a capability widget with no
children. `SkiaEditorSurface` shapes the document itself and keeps its own
`#left`/`#top`, and the mouse wheel goes straight to `editor.scroll()`. Layout
never learned the document was taller than the box, so there was nothing to
draw a bar for.

## Make the editor a scroll container

There were two ways to fix it. The editor could decide and paint its own bars
inside its draw, or it could report its size and let layout treat it like any
other scroll container. I sketched the first and dropped it for the second,
because the shared machinery already works: thin scopes, paper windows, the
hysteresis that keeps a bar from flickering on and off, and hover tints.

The change is small:

- The editor publishes a `scrollExtent` after each draw: its shaped document
  plus its line-number gutter and insets. A wrapped document reports no
  width, so it never scrolls sideways. If the extent changes, the editor
  invalidates so the next frame lays out again.
- Layout gets a `scrollExtent(id)` hook. A `code-editor` always takes bars,
  whatever its own `overflow` says, because CodeMirror's scroller in the DOM
  is always `auto`. When the hook answers, the extent replaces the child walk.
- The renderer's three readers of scroll offsets (paint, hover, and pointer
  presses and drags) now go through one `scrollPosition(id)`, which returns
  the editor's own offsets for an editor. `scrollTo` hands the editor its new
  offset.

I left one thing out on purpose. The editor's horizontal clamp keeps 2px of
room past the longest line for the caret. If that slack counted toward the
extent, every line within 2px of the edge would get a horizontal bar.

![Spin under Skia after the fix: vertical and horizontal bars with a corner, and the text clipped at the gutter.](./assets/skia-code-editor-scroll-bars/after-spin-skia.png)

## The screenshot that lied

To check parity I opened the same Spin view on the DOM renderer, and it had
no scroll bars. For a moment the DOM seemed to be broken the same way. It
wasn't: agent-browser hides native scroll bars by default, and the project
notes say to launch with `--hide-scrollbars false` for this kind of work.
After relaunching that way, the DOM showed bars the same size and in the
same place as the new Skia ones.

![The same Spin view on the DOM renderer, launched with scroll bars visible: the bars match the Skia render.](./assets/skia-code-editor-scroll-bars/reference-spin-dom.png)

Wrench now matches the DOM as well: one horizontal bar, because its 12 lines
fit and lines 3 and 8 do not. Text with Word Wrap on gets only the vertical
bar.

![Wrench under Skia: only a horizontal bar, because the module's lines run past the right edge.](./assets/skia-code-editor-scroll-bars/after-wrench-skia.png)

## What showing the bars revealed

Help's code samples use `fitContent()`, so the box is as tall as the
document and nothing should scroll. On Skia they now showed a short vertical
bar, and the last lines were cut off. The DOM render does exactly the same.
The bars didn't cause this, they made it visible: `fitContent` and the
command-line prompt size themselves from a hard-coded 19.5px line, and
Spleen, now the default monospace face, sets code on a 24px pitch. That is a
separate fix, and the box needs to follow live font switching.

## Lessons

- Before debugging a difference between two apps, check that the difference
  exists. Two screenshots here replaced a theory about `.clip()`.
- A widget that scrolls inside itself still needs to tell layout how big its
  content is, or every shared scroll feature skips it.
- Read the defaults of your screenshot tool. A hidden scroll bar looks the
  same as a missing one.
- Fixing a hidden problem can expose the next one. Help's short boxes had
  been cutting off lines for a while; the bar just made it obvious.
