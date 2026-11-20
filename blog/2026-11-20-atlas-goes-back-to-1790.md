---
title: "Atlas goes back to 1790"
date: 2026-11-20T10:56:30Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, history, shapefile, railroads, interstates, performance]
summary: >
  Atlas's timeline now reaches back to 1790. An 18 MB history disc brings
  railroads as they were built, canals, steamboat rivers, the county lines of
  every year, 129,648 former places, and the Interstates by the year each
  stretch opened. Building it took a shapefile reader, an Albers inverse,
  a Stata cleaning script read line by line, and one long argument with
  85,000 two-point railroad lines.
---

Before this, Atlas's timeline started in 1980. The years before that were a
grey stretch on the slider with nothing behind them. The road maps can't go
earlier, because the Census only began digitising streets for the 1980
census. Historians have digitised a lot of the rest, though, and nearly all
of it is downloadable:

- Jeremy Atack's railroads, canals and steamboat rivers, each line dated by
  the year it opened;
- the Newberry Library's county boundaries, one shape for every version of
  every county since colonial times;
- the USGS's list of historical places: towns, mills and schools that are
  gone;
- the FHWA's PR-511 forms, which record the year each mile of Interstate
  opened.

Together they fit in one 18 MB disc.

![1850: the railroads of the time, the steamboat rivers and that year's counties](assets/atlas-history-disc/1850-rail-rivers-counties.png)

## Old data in old formats

All of it is shapefiles, the GIS format from 1990s ArcView, so the first
task was a reader for DBF tables and SHP shapes. Phase 3 will need the same
reader for the 2007–2025 TIGER years, so it was built first and tested hard.
Every corrupt byte had to raise an error naming the file and record. A
review caught an invalid UTF-8 byte coming out as a bare `TypeError` instead.

Some sources are in Albers equal-area metres, not degrees, so they needed an
inverse projection. It is checked against the worked example in Snyder's
*Map Projections — A Working Manual*. The reviewer recomputed that example
with a different formulation and got the same digits.

The real files had problems of their own:

- The steamboat file lists the Missouri closing in 2101, and the
  Youghiogheny Navigation closing in 1848, eighteen years before it opened.
  Both are corrected in a named table, so any other bad row still stops the
  build.
- The national Newberry zip is damaged. `unzip` and `bsdtar` both refuse
  it, even though every member passes its checksum. A small reader takes
  each member only after `unzip -t` says it is sound.
- 39,025 historical places have no coordinates. They are counted and never
  drawn.

## The Interstates, by milepost

PR-511 gives an opening year for each stretch of road, written as a route
and a milepost. To draw it, each stretch has to be placed on a real map of
the Interstates: the 1995 National Highway Planning Network.

The PR-511 tables come from NBER, where the economists who digitised them
published them, along with the Stata script they used to clean them. NBER's
data server disallows automated downloads, so we didn't fetch from it. The
Wayback Machine has captures of all four files, it allows automated access,
and the captured byte counts match exactly. The cleaning script, with its 29
milepost corrections, was ported rule for rule.

93.8% of Interstate miles ended up with an opening year. The rest are left
blank on purpose:

- **Mileage mismatches.** Where a route's mapped length disagrees with the
  form's by more than 5%, the stretches are unplaced. Connecticut's I-291,
  I-691 and I-684 are among them.
- **Ring roads.** On a loop like Atlanta's I-285, milepost 0 could be
  anywhere around the ring. The first version placed eight rings anyway,
  with a guessed origin. Leaving them blank is better than drawing 1969 on
  the wrong side of Atlanta.

![1985: the Interstates drawn by the year they opened](assets/atlas-history-disc/1985-interstates.png)

## 85,000 two-point lines

The first national test drew correctly, but slowly. Scrubbing the year at
national zoom took 46 ms to paint per step, so the map trailed the slider
thumb by more than a tenth of a second. Turning railroads off brought it to
12 ms.

Atack's railroads are 84,609 separate segments, most with only two points.
The fix went in three steps:

1. **Join at build time.** Segments are joined where exactly two ends meet
   and both carry the same years. That cut the railroad lines to 35,860.
2. **Join again in the worker,** where neighbouring segments land in the
   same map cell.
3. **Skip tiny segments.** Railroads shorter than about a pixel at the
   current zoom aren't drawn.

National paint dropped from 41 ms to about 18 ms. What's left is mostly the
base map's own paint, which is shared code and out of scope here.

One rule held throughout: the year filter runs on the page. Scrubbing from
1800 to 1975 sends no message to the history worker. The worker decodes and
simplifies what's in view, and the page decides what each year shows.

## Find was the other slow part

Former places are searchable: type "literary" and Atlas finds the American
Literary Scientific and Military Academy, a Middlesex County school
marked "historical".

![Find's Former places group](assets/atlas-history-disc/find-former-place.png)

The first version sent all 129,648 places to the page on every edition
switch, 18.4 MB of JSON. It then searched them on the main thread, taking
867 ms on the third keystroke. The search now runs in the route worker,
which already had the list, and the page gets back only the top rows. A
keystroke now takes at most 26 ms.

## Smaller things

- **Railroads end in 1916.** The railroad data stops there, so the lines
  keep drawing after it. Whenever the year is past 1916, the card and the
  legend say so in plain words.
- **A toolkit fix.** Find rows with a long description had lost their name.
  The shared `ListView` row let the description take the full width and
  squeezed the label to nothing. The label now keeps its share.
- **Today's maps are unchanged.** 1992 and later, with history on or off,
  differ from main by zero of 837,242 pixels on both renderers.

## Lessons

- **Build the shared piece first, at small scale.** The shapefile reader's
  first users are 155 canals. When the 2007 TIGER years arrive, it will
  already have met bad text, damaged zips and missing coordinates.
- **A gap is better than a guess.** The ring roads, the mismatched routes
  and the uncoded places are left out and counted, and the build report
  lists them.
- **Count the objects before you tune the drawing.** Joining two-point
  lines did more than any rendering trick would have.
- **Honour a site's robots.txt, and find the copy that's meant to be
  fetched.** The data was in the archive all along.
