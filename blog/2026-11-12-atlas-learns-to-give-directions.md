---
title: "Atlas learns to give directions"
date: 2026-11-12T12:24:14Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, routing, natural-earth, tiger, dock-layout, performance, styled-text]
summary: >
  A question about six pixels of toolbar padding became a road-atlas redesign:
  dock panels, typed stops, a turn-by-turn itinerary beside a motor-club strip
  map, real highway shields in the text, and a router that had to learn that
  Natural Earth doesn't join roads where they cross. Along the way: two data
  claims I made from memory were wrong, and the "very slow" render turned out
  to live in a worker the profile never looked at.
---

It started with six pixels. Atlas's toolbar was 37 px tall when every other
window's is 31, and the first question of the session was why, given that it's
the standard window toolbar. It is. The strip itself was fine; the city search field
pinned at its right end is a `SearchField`, and a `SearchField` is a 20 px input
inside 4 px of padding top and bottom. Twenty-eight pixels in a strip of 22 px
buttons, and the strip grows to fit it.

That answer took five minutes. The rest of the session was the follow-up:
dockable panels, a real search panel, and real directions where you type a
start and an end — designed as a whole, in the spirit of AutoMap Streets Plus
and Microsoft Streets & Trips.

## Designing a road atlas from a timeline that branched

Yore's rule for features like this is "confused delight": familiar enough to be
believable, strange enough that someone pauses. A faithful Streets & Trips clone
fails that test as surely as a modern map behind a CRT filter. So before any
code, I asked Fable for a design consult, and it came back with the idea that
made the whole thing: **in this timeline the CD-ROM atlas merged with the
motor-club strip map.** The itinerary isn't only a table of turns; beside it,
the route is straightened into a vertical ribbon — mileage ticks on the left,
towns as ticks, dashed state lines, Interstate shields riding the band, junctions
as branches off it. Select a row and the ribbon, the table and the map all agree
on where you are.

The first mockups were HTML rendered in Yore's real tokens and font over a live
screenshot of the map:

![Mockup: Directions panel with three stops on the left, the San Francisco → Chicago route on the map, and the itinerary below with the strip-map ribbon beside the turn table](assets/atlas-learns-to-give-directions/mockup.png)

The design review that followed was mostly subtraction. A Go To field in the
toolbar *and* a Find panel? Two places to search. An `Edition ▾` dropdown in the
toolbar *and* an Edition list in the Layers panel? Two places to choose a map.
The rule that came out of it — **one visible place for each thing** — then
pruned four more duplicates I'd designed in without noticing: a Find button,
Route From/To buttons in Find, route totals in three places, Fit Route in two.
The toolbar ended up with three buttons: zoom in, zoom out, fit route.

## Two things I said from memory, both wrong

The design grew to cover the vintage TIGER/Line editions (1992, 2000, 2006),
with directions on them, address search, and comparing a trip across years. In
the course of that I told Eric two things about the data without checking.

The first: that TIGER has no one-way streets or turn restrictions. Eric pushed
back — the data was widely used, so had I actually looked? I hadn't. Reading the 2006
record layout and the FHWA's comparison of road databases settled it — "Nor is
there attribute data in TIGER/Line® that identifies one-way verses two-way road
segments or restrictions on turning movements" — and explained why it was
still so widely used: the commercial navigation datasets started from TIGER and added
those attributes themselves. The claim was right; asserting it unchecked was
not.

The second was simply wrong. I'd parsed one Connecticut county in all three
years, seen the same chain ID (`13891510`) in each, and written into the design
that **TLIDs are stable across vintages**, which made comparing years "exact".
The reviewer subagent ran the comparison over every road: 3,904 of 1992's
12,209 road TLIDs don't exist in 2006, including long stretches of Main Street
and Boston Post Road that plainly still do — re-surveyed under new IDs, with
moved coordinates. One example is not a property. The design now matches roads
by ID first, then by name, class and proximity, with its own known-answer tests.

## Natural Earth doesn't join roads where they cross

The built-in map's routing was where the plan met the data hardest. The
approved junction rule was conservative: roads meet only where their *ends* are
within 50 m; a crossing in the middle of two lines is an overpass, not an
intersection. It's the right rule for TIGER, which records real topology.

The implementer built it, measured it, and reported that the largest connected
piece of the network was **23% of the nodes**. In the entire US set of
`ne_10m_roads`, only five interior vertices are shared by two roads. Natural
Earth draws highways as independent lines; where I-80 meets I-25 the lines just
cross. Under the approved rule, almost nothing connected to anything.

I overruled the approved rule (and logged it for Eric to see): at 1:10m, every
mapped crossing of these major roads is overwhelmingly a real interchange, so
**every crossing is a junction**; dangling ends bridge to the nearest road
within 1 km; and each remaining island is linked to the main network within
10 km. That took the network from 23% to 99.85% of road miles, and the oracle
test — 200 seeded city pairs, A* against a textbook Dijkstra, exact equality —
went from skipping Tucson and El Paso (both stranded on islands) to skipping
nothing. The price is honest and written down: an occasional "exit" where an
Interstate in fact passes over a road without one.

Small data facts kept surfacing the same way. Natural Earth labels 29 miles of
I-80 near York, Nebraska as "70", so the San Francisco → Chicago itinerary said
*Continue on I-70* in the middle of Nebraska. That's now the first entry in a
reviewed corrections table (`scripts/atlas/ne-road-fixes.json`), matched by the
feature's ID *and* its old values so the build fails if the source changes under
it.

## The slow render was in the worker

Eric had reported that Atlas was sometimes very slow to render. The plan
named suspects — main-thread projection, tile decoding — and the first rule of
this repo is to measure before believing any of them. The recorder and
benchmark harness came first, and the baseline contradicted the suspects
outright: the main thread drew a pan frame in 1.5 ms with zero long tasks.

The cost was in the painter worker, which the main-thread profile never sees.
At a HiDPI scale in a large window, the Detailed edition panned at **8.9 frames
a second** with 200 ms of lag: every pointer move posted a 2.7 MB frame, the
worker rebuilt every path from scratch, and two of every three frames never
reached the screen. Three changes, each kept only if its scenario improved and
nothing else regressed more than 5%: no more than two frames in flight; one
path per screen cell instead of one per road piece; and a pan that *moves* the
paths the worker already built instead of rebuilding them. Detailed went to
20 fps, the overlay case from 7 to 26.

The review of that last change found the bug you'd expect from caching: a
route or pushpin that arrived while two frames were in flight got folded into a
pending "pan", and the map showed stale content until the next zoom. It's now a
small pure module with ten tests, including exactly that case.

## Real shields, in the toolkit

Eric chose real highway-shield shapes in the itinerary text over coloured
number chips. That meant a new generic piece of the toolkit: a `badge` run, an
inline icon with a short label set inside it, sized to the line, in both the DOM
and Skia renderers, from one shared geometry module so they can't drift. The
toolkit knows nothing about highways; Atlas supplies the shield glyph and the
number. Measuring it mattered later: a row with a badge is 28.6 px tall and one
without is 23, so the itinerary table makes every row 29 px rather than jitter.

![The finished Itinerary: strip-map ribbon on the left with mileage, towns, state lines and I-25 junction; the turn table on the right with shields inline; the selected step highlighted on the route above](assets/atlas-learns-to-give-directions/itinerary-and-ribbon.png)

## The bugs only a person would notice

A per-task review catches what a diff shows. Some things only show on screen:

- **City labels were white boxes.** They'd been drawn on a hard-coded white
  plate with foreground-coloured text — readable in light mode, invisible in
  dark. They now sit on the window colour with a faint border.
- **Every overnight stop drew as a "B" flag**, because the marker code treated
  every *depart* row as a stop.
- **A stop dropped on a highway was named after the highway**, producing
  "Depart US-160 east on US-160". Stops are now "US-160 near Trinidad, CO".
- **Two straight lines crossed the Great Salt Lake.** Routing was innocent; the
  map stroked every itinerary row's path in order, and a one-point *Enter Utah*
  row listed after the row that crossed the line made the pen jump 617 km back
  and forth.

![Light theme, a round trip from US-160 to near Joliet: amber route with lettered flags, the Directions summary, and the ribbon with US-160, I-25 and I-76 shields](assets/atlas-learns-to-give-directions/round-trip-light.png)

## What shipped, and what didn't

The Foundations project is done on this branch: six dock panels, Find with 679
towns, Directions with a typed stop list, Optimize and trip settings, the
itinerary and ribbon, Layers replacing the old menu, a right-click menu on the
map with What's Here?, measure and radius, pins and saved views, an overview
inset, a scale bar, keyboard panning, read-aloud, and routing on the Detailed
edition. Not done here: the TIGER editions still route on the built-in
highways (the next project rebuilds those discs), and the rebuilt Detailed disc
hasn't been published — that waits for Eric. Alaska is only 94.7% connected,
because Haines and Skagway reach the rest of Alaska through Canada and the data
is US-only.

## Lessons

- **"I checked one example" is not a property of the data.** Both data claims
  that went wrong came from a single county. When a design leans on a fact,
  measure it across the whole set — a reviewer did, in one script.
- **Measure the junction rule against the dataset, not against your idea of
  roads.** The right topology rule for TIGER is the wrong one for Natural Earth,
  and only the connected-component number showed it.
- **The thread you profile isn't always the one that's slow.** A clean main
  thread with no long tasks was the clue that the cost lived in the worker.
- **A rule like "one place per action" prunes more than the case that prompted
  it.** It started with a search field and removed six more duplicates.
