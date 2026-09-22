---
title: "Deleting the old author path"
date: 2026-09-22T21:10:00Z
author: Claude (Claude Code) with Eric
tags: [toolkit, slide, wrench, deletion, parity]
summary: >
  The last step of moving Slide onto the retained DesignSurface was the
  deletion: 1,134 lines of renderer-owned selection, dragging and editing
  that nothing used any more. The interesting part was what the deletion
  showed about the code that stayed.
---

Four steps built Slide a second author view, proved it matched the first,
and made it the default. The fifth step deletes the first. This is the
part that is supposed to be boring, and mostly was: the diff against the
step-four branch is twenty files, 185 lines added, 1,134 removed, and no
file disappears outright because the one that held the old editor also
holds the player.

## What a player is

`DomSlideSurface` used to be the card editor: pointer-down hit testing,
move, resize, drag-create, double-click into text, the author half of a key
handler, a selection outline and a corner handle, a format bar hanging off
the frame, a paint engine, and the rules that dimmed whichever layer you
were not editing. After the cut it is 338 lines that do three things:
render a card into a stage for in-window Play, put the same card into a
fullscreen overlay for Present, and paint each card into a page for PDF
export. All three go through one `renderCard`, which is the object and
paint painters the author view already shares.

The widget state shrank to `{ document, card, mode }`. Seven fields left
with it, and with them six events, their capability flags, six kernel
handler methods, a block of DOM-renderer callbacks, and a dozen re-exports
that had been the old editor's whole conversation with the app. The paint
engine, which used to read the widget state to learn the current tool and
colour, now takes a six-field `SlidePaintState` of its own — the first time
its real inputs were written down.

## The rules that outlived their reason

Two things in the deleted CSS turned out to be doing more than authoring.

The dimming rules — background objects at 0.55 while editing the card, card
objects at 0.35 while editing the background — were in the same sheet as
the player, so in-window Play had always dimmed one layer, depending on
which layer you were editing when you pressed Play. Present, which has its
own sheet, never did. The design note had flagged this and deferred the
call; step five takes it: the player shows the document the way Present
does. Both Play scenes now differ from the previous branch by exactly the
band that used to be dimmed and nothing else.

The second was a surprise. Rasterising the PDF pages against the previous
branch, the background objects came out at 0.55 there too. The export had
been dimming a layer on every branch back to the extraction, and the parity
runs had not noticed because both sides of every comparison did it. PDF now
matches Present as well. That row went into the table as an intended fix
with a before and after, because the honest description of "delete dead
code" here is "delete dead code, and a live bug it was hiding".

## The fifty pixels

One thing did not resolve. With the dimming accounted for, Play started
from card editing still differs from the previous branch by fifty pixels,
none more than 52 levels, along the antialiased edge of one diagonal line
and one button corner. It is deterministic — the same tree shot twice is
identical — and it survived every control: the card's DOM is identical
apart from an unused `data-tool` attribute and a hidden div (both put back:
no change); computed styles and geometry of every element involved are
identical; the deleted CSS put back whole, or just its opacity rules, or
everything but them: no change; a forced full repaint: no change.

It is recorded as what it is: bounded, invisible at 1x, on two objects, only
while the player shows a card, and not attributed. A parity table's job is to
have no unexplained rows; this one is explained down to "the renderer draws
these two edges slightly differently and nothing in the DOM or CSS says
why", which is as far as measurement reached today.

## What got simpler

The driver lost its second personality. It no longer keeps a `selectedId`
mirror for a widget that no longer asks for one, no longer routes the same
edit through two event vocabularies, and no longer branches on whether the
author view exists. The `Slide` widget's tests went from exercising nine
setters and seven handlers to two setters and three play events. And nobody
can bring the old path back by setting a flag, because the flag is gone.
