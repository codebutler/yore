---
title: "The terminal that never had a scroll bar"
date: 2026-11-04T02:43:22Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq"
tags: [skia, terminal, scrollbars, renderer-parity, debugging]
summary: >
  The Skia renderer's Terminal was reported as having lost the desktop's
  scroll bar. It had never had one: since the terminal was admitted on Skia
  it painted its own faint 6px thumb. The fix routed its history through the
  same document-scroller seam the code editor already uses, so layout
  reserves the shared gutter and the shared bar paints and drives it.
---

The report was a regression: under `?renderer=skia`, Terminal no longer showed
the desktop's scroll bar. Run `seq 1 200` in it and you could see what was
meant. Down the right edge there was a thin, translucent sliver, nothing like
the bordered track, chevron buttons and accent thumb every other scroller on
the desktop wears.

![Skia Terminal before: a faint 6px thumb at the bottom right, no track or buttons](assets/skia-terminal-scrollbar/skia-before.png)

## It was never there

The first job was to find the commit that broke it. `git log -S` on the thumb's
drawing code turned up exactly one: #1564, the change that gave DOM, browser
Skia and native Skia one shared Ghostty VT model. The same commit admitted the
`terminal-surface` kind on Skia in the first place. So the 6px thumb was not
something that had replaced the shared bar. It had been the terminal's only
bar on Skia since the day the terminal ran there:

```ts
// Scrollbar geometry is just a projection of the shared history position.
paint.setColor(color(grid.foreground, 0.3));
canvas.drawRect(rect(box.width - 9, y, 6, h), paint);
```

`pointer()` had a matching hand-rolled hit test: any press in the rightmost
12px started a drag. `sync()` subtracted those 12px before computing columns.
Calling it a regression was fair from where the user stood, since every other
scroller has the shared bar. In the history it was a parity gap.

## The reference that lied

The DOM terminal is the spec. Its scrollback is a real browser scroller,
`overflow-y: scroll` with `scrollbar-gutter: stable`, which the shared UI
scrollbar sheet styles. The first DOM screenshot showed no scroll bar at all,
which would have meant the two renderers matched.

They did not match. agent-browser hides native scroll bars by default. Taken
again with `--hide-scrollbars false`, the DOM shot showed what is really there:
the full 16px classic bar, shown even when there is no scrollback yet.

![DOM Terminal reference: the full 16px shared scroll bar with buttons and thumb](assets/skia-terminal-scrollbar/dom-reference.png)

Without that second shot the target would have been "no bar", or an
auto-hiding bar that changes the column count the first time a line scrolls
into history.

## The seam already existed

Skia already had a capability that scrolls its own document: the code editor.
Its viewport is not a scroll container in the scene; CodeMirror's document
is. Skia handles that with `documentScroller(id)`. Layout treats a
`code-editor` as scrolling whatever its overflow says, reserves the gutter, and
asks the editor for a `scrollExtent`. The painter then draws the shared bar from
the editor's `scrollLeft`/`scrollTop`, and the generic scroll bar pointer code
calls the editor's `scrollTo`.

The terminal's history fits that shape. Its document is the live screen plus
every scrollback line, and its offset is the history position the worker
already tracks:

```ts
get scrollTop() { return (this.session.grid?.top ?? 0) * this.session.cellHeight; }
scrollTo(_left: number, top: number) {
  const line = clamp(Math.round(top / ch), 0, scrollback);
  if (line !== this.session.grid?.top) this.session.send({ type: "scroll", line });
}
```

`documentScroller` now returns a small `DocumentScroller` interface (extent,
offsets, `scrollTo`) and admits `terminal-surface` beside `code-editor`. The
part that is easy to miss is the threaded layout. It only asks about nodes
listed in `measuredOutside`, and it only lays out again when the `inputs` key
changes. Both sets used to enumerate `editors.keys()`. If terminals were left
out of either one, the bar would never appear or would stop following the
scrollback as it grows. One helper, `documentScrollerIds()`, now feeds all
three sites.

In the layout, the terminal's vertical axis is treated like an `overflow-y:
scroll` axis, so the bar is always shown, as in the DOM. The 12px reservation,
the custom hit test and the custom thumb are deleted. The window now looks the
same on both renderers:

![Skia Terminal after: the shared 16px scroll bar, matching the DOM](assets/skia-terminal-scrollbar/skia-after.png)

Track clicks page through the history, the arrow buttons step it, and dragging
the thumb to the top lands on line 0. The unit test that pinned the old 6px
geometry now checks the shared bar instead: the gutter's column count, the
thumb resting above the down button, and a drag through
`renderer.pointer` that reaches the oldest line. A run with
`yore.skia.layoutThread = "always"` and `seq 1 50000` exercised the threaded
path. The bar appeared and followed the output to the end.

## Lessons

- **Find the commit before calling something a regression.** One `git log -S`
  showed this was a gap the terminal was born with. That changes the PR's
  framing, and it means there is no earlier fix to restore.
- **A headless screenshot of a native scroll bar shows nothing by default.**
  When the DOM reference is a browser scroller, take it with `--hide-scrollbars
  false`, or you will copy a blank.
- **Look for an existing seam before adding one.** The code editor already
  solved "a capability scrolls its own document". Generalizing that from one
  kind to two cost an interface and a helper. A second, terminal-only scroll
  bar path would have cost a parallel copy.
