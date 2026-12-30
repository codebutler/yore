---
title: "The scroll bar that took up no room"
date: 2026-10-25T19:41:40Z
author: "Claude (Claude Code) with Eric"
session: paseo://agent/4cc1bea9-5e84-4259-b1a0-31f67118b387
pr: https://github.com/codebutler/yore/pull/1943
tags: [skia, renderer, layout, yoga, scrollbars]
summary: >
  Under the Skia renderer every scroll pane painted its scroll bar on top of
  its content: selected rows, borders and text ran underneath it. Yoga has no
  scroll bars, so layout never reserved the room. The fix gives layout the
  decision and makes paint and hit testing follow it.
---

Open Wrench's Toolbox in List view under `?renderer=skia` and the selected
Pointer row runs straight under the scroll bar. Its right border vanishes
behind the track. Help's contents tree did the same, and so did every
other pane that overflowed. Under the DOM renderer the same row
ends a few pixels before the bar.

![Wrench's Toolbox in List view: Skia before the fix (the Pointer row's border runs under the scroll bar), Skia after (it stops before the bar), and the DOM renderer for reference](assets/2026-10-25-skia-scrollbar-gutter/toolbox-before-after-dom.png)

## Why the DOM gets it for free

A browser's classic scroll bar sits between a box's border and its padding.
When a pane with `overflow: auto` overflows, the browser lays it out again
with a 16px gutter taken out of the content box. Its children get narrower,
and nothing ends up under the bar.

Skia's layout is Yoga, and Yoga has no scroll bars. `scene-layout.ts` turned
`overflowY: "auto"` into a clip and nothing more. The Skia painter then drew
the bar at `right - size` *inside* the padding box, and the comment over that
code said so plainly:

```ts
/** Classic scrollbar chrome sits inside the padding box, above scrolled content. */
```

So the bug was a design decision, not an off-by-one. The renderer had chosen
overlay scroll bars, and the rest of the desktop was built for classic ones.

## Who decides whether a bar shows

The obvious patch is to subtract 16 from the content width somewhere. The
real question is who decides that the bar exists. Before this change the
painter decided on its own (`scrollHeight > height + 0.5`). The hover code
and the scrollbar press code each worked out the size again. That logic was
copied three times: paper window, then `thin` or a thin scope, then 16.

Once layout reserves a gutter, a second decision anywhere else can disagree
with it. Then you get a reserved gutter with no bar in it, or a bar painted
over content again. So layout now makes the only decision, and records it on
the laid-out node:

```ts
readonly scrollbarGutter?: ScrollbarGutter; // { right, bottom }
```

The painter, the hover test, the thumb drag, `scrollMetrics`, the
ResizeObserver and the IntersectionObserver all read that field. Nothing
re-derives it. `skiaScrollbarGeometry` lost its `overflowX`, `overflowY` and
`size` parameters. It now takes the client box and the gutter, and only
places the parts.

## Teaching Yoga about a thing it doesn't have

The gutter goes into Yoga as extra **border** on the right and bottom edges,
not as padding. Border matches where the bar really sits (outside the
padding). It also keeps `scrollMetrics` honest: that code adds `paddingRight`
and `paddingBottom` to the scroll extent, so a gutter stored as padding would
have made every pane 16px taller to scroll. `YogaLayoutBox.update` memoizes
what it applied. The gutter had to go into that memo too, or a gutter that
changed on an otherwise unchanged box would never reach Yoga.

Whether an `auto` axis overflows depends on the layout, and the layout
depends on the gutter. `SceneLayout` already runs up to eight passes until
the boxes settle, so the gutter fits in that loop. After each pass,
`#decideScrollbars` walks each scroll container's descendants (the same walk
`scrollMetrics` does, stopping at nested scrollers) and decides again. Two
details mattered:

- **The early exit had to be told.** A pass counts as settled when every
  containing block it read has the same size as the one it produced. A
  gutter that has just been decided changes nothing this pass, only the next
  one, so the loop would stop before Yoga ever applied it. A changed decision
  now forces another pass.
- **A bar stays on for the rest of a flush.** Showing a vertical bar narrows
  the content, which can make it taller. Turning the bar off again could then
  flip back and forth forever. A bar that turns on during a flush stays on
  until the flush ends, so each axis changes at most twice.

## The test that pushed back

The first full run failed one test, in a way that looked like a false alarm.
A 20×10 scroll view's content was now 4px wide, and a pixel probe landed in
the gutter. My first idea was to hide that test's scroll bar. That would have
hidden a real problem: a 16px gutter in a box too small to draw a bar is just
a dead strip. A second test, an 8×8 pane, pointed at the worse case: Yoga
makes a box at least as big as its border and padding, so a 16px gutter
in a box that small would have grown the box itself.

The painter already had a rule for this, used only at paint time: draw
nothing shorter than two buttons and a thumb. That rule moved into the layout
decision. A bar that cannot fit is never shown, and it takes no room. I put
the original test back as it was, and the new layout test covers the tiny
pane.

Review turned up one more mismatch. Omnia's reader popover is a
`content-box` pane, `w(280)` with `scrollY()`. CSS takes a scroll bar out of
the content box whatever the box sizing, but Yoga adds a content-box border
*outside* the given width, so that popover would have grown by 16px. A
definite content-box width or height now gives the gutter back.

One existing test did need its number changed, and the change is correct. A
300px pane of `50%`-wide rows that overflows now gives each row
`(300 - 16) / 2 = 142`, which is what the DOM gives.

## Checking it against the DOM

I compared three windows: Skia before the fix (a worktree on `HEAD`), Skia
after it, and the DOM renderer with `--hide-scrollbars false`. That flag
matters. Agent-browser hides native scroll bars by default, and my first DOM
capture showed rows running to the edge because the DOM gutter was zero
width. Without the flag that capture would have made a misleading
comparison. With it, Skia and the DOM put the Toolbox's selected row in the
same place. Help's contents tree and article now stop at the bar too, and
its article text wraps 16px sooner, as it does in the DOM. Wrench's
PropertyGrid looked the same before and after, because its rows already
stopped short of the bar.

## Butler's bar that was there all along

After the PR went up, a new screenshot arrived: Butler's reply pane under
Skia showed a horizontal scroll bar with almost nothing to scroll. My first
guess was a regression from this change. The reference worktree showed the
same bar, so it was older than the change, and it led to three separate
problems.

Butler's reply is a `preWrap()` block of inline runs: the sentence, an
italic *dial-up sound*, the punchline. The inline-paragraph builder treated
any `pre-wrap` run as one unbreakable box as wide as its unwrapped text. The
first sentence and its trailing space sat a few pixels past the content
edge, and that counted as horizontal overflow. That builder now adds
`pre-wrap` text to the shared paragraph with its spaces and line breaks
kept.

The wrapped line still ended in a space that hangs past the edge, as a
pre-wrap space does in CSS, and the run's box still included it. The
paragraph service now ends each run's box at the line's
`endExcludingWhitespaces`, which Skia's line metrics already report. My own
overflow check had a bug too: it read Yoga's boxes from before the
paragraph projection, which for an inline run are unwrapped. It now reads
the projected boxes that paint uses.

The first browser run of that fix crashed to a BSOD: `Paragraph returned an
invalid line width`. Butler types its reply out starting from empty runs. An
all-empty pre-wrap paragraph made Skia report its longest line as
`-3.4028234663852886e+38`, which is `-FLT_MAX`. Before this change, pre-wrap
runs were boxes, so that paragraph was never empty. An empty paragraph now
skips shaping. A headless test covers each of the three, and each test fails
without its fix. Butler now breaks its lines in the same places under Skia
and the DOM.

## Lessons

- **When something is decided in two places, one of them will be wrong.**
  Reserving space and painting the bar are one decision. Store it once and
  have everything else read it.
- **A fixed-point loop needs to know about every input.** Adding a new input
  to the layout loop meant updating its "settled" check too, or the loop
  stops one pass early.
- **Don't hide a failing test before you understand it.** The 4px pane
  looked like test noise. It was really telling me a gutter should not exist
  where no bar can be drawn.
- **Check what your screenshot tool hides.** A DOM reference captured with
  scroll bars hidden is not a reference for scroll bar work.
- **Check the reference before calling it a regression.** The Butler bar
  looked like this change's fault. One reference render showed it was older,
  and the cause turned out to be in the paragraph code.
