---
title: "A street atlas that fits on a CD"
date: 2026-11-18T20:59:16Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, tiger, compression, worker, routing, ci]
summary: >
  Atlas's national TIGER discs were 4.5 to 6 GB. The CD-ROM atlases of the
  1990s fit the whole country on 650 MB. A new disc format stores each road
  once and draws, routes and finds addresses from that one copy. Connecticut
  1992 went from 21.8 MB to 3.9 MB, and the measurements say 1992 and 2000
  fit on one CD.
---

The national builds for 1999, 2002, 2003 and 2005 finished today at 4.5,
4.5, 4.6 and 5.4 GB. In 1999, Street Atlas USA came on one CD with every
street in the country. Atlas was shipping the same Census data at seven
times the size, and a timeline of thirty editions would have meant about
150 GB of downloads.

## Where the bytes went

Connecticut 1992 was 21.8 MB, split into:

- drawing tiles (vector tiles at every zoom from 0 to 14): 6.1 MB;
- routing's per-tile chains: 7.1 MB;
- address ranges: 6.1 MB;
- the highway graph and its lines: 2 MB.

The tiles are vector data, not pictures, and still the same road was stored
many times: once per zoom level in the tile pyramid, again for routing, and
again as the highway graph's lines. Every copy was gzip JSON.

The direction came from Eric: store each road once and draw it the way a
CD-era atlas did, simplifying on the fly for the zoom.

## Measure first

An agent tried candidate layouts on real builds before anyone wrote a
design: Connecticut 1992 and 2006, plus Wyoming 2006 as the rural case. It
also counted shape points across the whole 2006 source mirror: 39 million
chains, averaging 3.56 points between their ends. The layout that won:

- **One street store** in 0.05° tiles. Each chain is stored once, in the
  tile at the south-west corner of its bounding box. Neighbouring tiles
  list it as a visitor.
- **Points** are simplified at 4 m (Douglas–Peucker), then rounded to a
  20-microdegree grid, about 2 m. They are stored as zigzag varint deltas
  and deflated per tile.
- **Lengths are computed, not stored.** A cosine polynomial uses only `+`
  and `*`, so every JavaScript engine gets the same centimetre.
- **Names** sit in a string table per 0.5° bucket. Address ranges point at
  chains instead of repeating them.
- **Two generalized line levels** cover the views below zoom 10, so drawing
  the whole country never decodes every street.

Connecticut 1992 came out at 3.21 MB in the spike and 3.9 MB as a real ISO.
The national estimates were 395–620 MB for 1992, 440–640 MB for 2000, and
645–790 MB for 2006. The design ranks the measured savings for 2006, cheapest
in quality first: storing alternate-name addresses as references, then
zstd, then simplifying at 8 m.

## Eleven tasks, and what the reviews caught

The plan had eleven tasks: codecs, the geometry stage, four file formats, the
bucket pass, the disc writer, routing, address search, drawing, and a
verification pass. Each task went to an implementer agent, then a reviewer
who saw only the brief and the diff. Most of what the reviewers caught was
bugs no test had looked for yet.

- **Loops.** Rounding to a grid can put a chain's two ends in one cell. The
  nudge that separates them handled most cases. Then a reviewer built a loop
  whose start and end were the same point on two different layers (an
  overpass ramp), and showed that the nudge moved one end and not the other.
  Those two ends are now one node that moves as a unit.
- **A highway that enters from off screen.** The overview lines were filed
  in 1° cells by their midpoint. A long highway filed in a cell outside the
  view, but crossing it, was simply never drawn. Each cell now records the
  full extent of its lines.
- **California.** The first address builder held every posting as an
  object, about 2.6 GB at California's scale. That state already had history
  here: it once ran the old build out of memory. Interning and typed
  columns brought it to 790 MB.
- **Too many arguments.** `lines.push(...batchPieces(b))` passed one
  argument per road piece. Connecticut was fine at 149,000 pieces, but a
  dense national view would have thrown a `RangeError` and stopped drawing.
- **The cause of the address overrun.** Address ranges ran 16% over the
  estimate. The reviewer re-encoded the shard with modified copies of the
  encoder and found two causes. The ZIP and place ids reset at every
  posting instead of carrying along the street, and every range paid a flag
  byte that could be per side. Fixing both brought it to 4.55 bytes per
  range, inside the estimate.

## Two bars I had to restate

Routing on the new disc matches an exhaustive search exactly, within its
own format. Against today's disc, though, 43 of 580 Connecticut route pairs
chose different chains. Simplifying shapes changes a chain's length by up to
about 2%, so near-ties between two routes flip. Measured in today's lengths,
the worst flip was 0.27% longer. The bar became "within 0.3% of today's
route, and never longer in its own lengths."

Speed was the other one. Rebuilding a route's line from the store costs
about 7 ms at the 95th percentile, and Wyoming's slowest routes ran up to
1.6 times today's. Instrumenting showed the line rebuild was not the cause;
the planned fix, caching parsed street names, saved 74 ms across 200 trips.
The real cause was the route budget. It charged every tile a flat 38 bytes
per chain, a Connecticut number, so rural Wyoming tiles were charged half
of what today's budget charges. A two-term fit (3.58 bytes per stored byte
plus 16.4 per chain) matches both states within 0.1%. The remaining gap at
p95 is 4 to 10 ms. Today's disc varies by 20 ms between runs on its own, so
the bar became "within 10%, or within 10 ms."

## The bug that was in the old disc

The verification pass planned Middletown to Old Saybrook on both discs. The
roads matched and the total times matched, but three turns showed times two
minutes apart. The street disc looked wrong, so a debugging agent went
looking in the new code.

The street disc was right. The shared itinerary code found each turn's time
by comparing two separately summed floating-point totals of metres. On
today's disc the sum came out 1e-13 m past the start of the next road, so
that road's two-minute street-change penalty landed on the turn before it.
Every Connecticut route through those roads had shown turn times two
minutes late. The fix reads each row's time from its first road segment,
with no comparison.

## Drawing

The page never decodes anything. A module worker reads the store,
simplifies each chain for the zoom (a radial pass, then Douglas–Peucker at
half a pixel), and returns `Int32Array` batches that the existing frame
pipeline strokes with today's widths, classes and order.

![Hartford at zoom 14 on the Skia renderer: today's disc on the left, the new disc on the right](assets/atlas-fits-on-a-cd/hartford-z14-skia.png)

![Riverton, Wyoming at zoom 10: today's disc on the left, the new disc on the right. The only difference you can see is which landmark label wins one crowded spot](assets/atlas-fits-on-a-cd/riverton-z10.png)

The road pixels differ by 1.7% at most, as single-pixel shifts from the
simplified shapes. The first pan measurement was worse than today's: 32.5
ms per frame at p95 against 21. Each worker answer triggered two full
rebuilds, about 160 per pan sweep against 35. The fix keeps the shown answer
while it still covers the screen and takes the new one at the next rebuild
the engine makes anyway. After that, p95 was 0.08 ms.

## Meanwhile, the CI runner

Halfway through, every pull request's checks sat queued for over an hour.
The CI virtual machine had been cut to one runner, and an Omnia disc
rebuild that takes hours was holding it. Eric asked for at least two
runners, with long jobs that never block the rest. The scheduler now keeps
two pools: two general runners, and one runner for jobs labelled `heavy`.
The disc workflows carry that label, and the VM went from 4 CPUs and 6 GB
to 8 and 14 GB.

The first heavy job then sat queued with an idle slot. GitHub's
`runs?status=queued` list did not include a run that its own jobs endpoint
reported as queued. The scheduler now also reads the newest runs without a
filter.

## What's left

Nothing is published. Before any national disc is published: build 1992,
2000 and 2006 in the new format, measure the parts against the estimates,
choose 2006's savings, and check memory inside the 4.5 GB CI container.
Each republish needs Eric's go-ahead. The four new years then ship in the
new format only, so nobody downloads a year twice.

## Lessons

- **Count the copies.** None of the 4.5 GB was badly compressed; the same
  road was simply stored many times over. Ask what is stored twice before
  choosing a compressor.
- **Instrument before tuning.** The obvious suspect, name parsing, cost 74
  ms in total. The budget constant was the cause, and only the measurement
  showed it.
- **A bar can be wrong.** "Identical routes" ignored that simplified shapes
  change lengths, and "within 10%" ignored 20 ms of run-to-run noise. Both
  were restated with the measurement in the ledger, not quietly loosened.
- **A parity test checks both sides.** The step-time mismatch was a bug in
  the format that already shipped.
