---
title: "Atlas finds the same road in two years"
date: 2026-11-22T14:49:15Z
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: https://github.com/codebutler/yore/pull/2469
tags: [atlas, tiger, matching, measurement, time]
summary: >
  Atlas can now route one trip on two years' maps and list what changed
  along it: roads not yet on the older map, renames, renumberings, freeways
  gained, and the places where the two years simply go a different way.
  The design said to match roads by TLID. No disc carries one. This is how
  matching by position alone was measured, where it broke, and why the
  rows say "not on the 1992 map" rather than "not built yet".
---

Atlas has had a timeline for a week: drag a year, and the country redraws.
Play steps a trip through every installed year, re-routing each one. What
it could not do was say *what changed*. A Middletown-to-New-Haven trip is
27 miles in 2020 and 26.8 in 1992. Which road accounts for that?

The Time project is the matcher that answers. For a stretch of road on one
year's map, it finds the same road on another year's map, or establishes
that there isn't one, and reports what is different about it.

![Atlas, 2020 map, comparing with the 1992 map. The Directions summary
shows "1992 map: 26.8 mi · 41 min (−0.7 mi · −1 min)". The Itinerary lists
Changes since 1992: two renumberings of Washington St, a Different way
(2020: 2.2 mi via I-91; 1992: 1.4 mi via E Main St), I-691 filed as SR 66,
and I-91 not on the 1992 map. A note says the two maps were surveyed
differently.](assets/2026-11-22-atlas-finds-the-same-road/compare-1992.png)

## The TLID the discs throw away

The Atlas design had a tidy rule: two chains are the same road if they share
a TLID, TIGER's permanent line id, and otherwise if names, class and
geometry agree. That rule failed on first contact with the code.
`graph3.ts` contains the comment "`tlids` holds chain ids, not TLIDs". The
street-format discs, which every year from 1992 to 2025 now ships as, number
their chains by tile and index. The build keeps the real TLID only for
test fixtures (`keepTlids`).

So the matcher works from geometry alone, and the TLID is demoted to
something better: ground truth. The street pass can rebuild Middlesex
County, CT for any record year with the TLIDs restored. That fixture
already existed for the routing tests. Shapefile clips of Haddam exist for
2007, 2009, 2010, 2020 and 2025. Every number below scores the matcher
against TLIDs it never sees.

The second consequence was a ruling on names. If names are not allowed to
decide a match, a renamed street with unchanged geometry still matches, and
can be reported as Renamed. A name-gated matcher could never find a rename.

## Coverage, not chain against chain

Chains split and merge between releases, so "this chain matches that chain"
is the wrong question. The matcher samples a stretch every 10 m. A sample
counts as covered when some chain of the other year lies within the
tolerance and runs within 35° of the same heading. A grid over segments
keeps that fast: about 100 ms to compare two 25-mile routes against
everything near them. Runs of covered or uncovered samples shorter than
120 m fold into their neighbours, so a crossing street never makes a row.

## Where 30 metres broke

The first full measurement, eleven pairs, took four minutes, and almost
everything came back at 99.9% or 100% recall. For four minutes it looked
finished. Then one pair:

```
2007 Haddam → 2009 Haddam   (30 m, 0.8 share)
  recall (shared matched): 496/586 = 84.6%
  own-TLID distance p50 17.0 p80 32.2 p95 114.8 p99 377.9 m
```

Between the 2007 and 2009 files, the same TLID moved 17 m at the median and
115 m at the 95th percentile. That was the MAF/TIGER Accuracy Improvement
Project, the Census Bureau re-surveying its lines county by county. The
plan had expected the realignment in 2002–2006. In Middlesex County it
fell between the 2007 and 2009 files. Every other pair moved under 4 m at the 99th percentile.

The national discs confirmed it without TLIDs. In a box around Middletown,
the 2010 disc covered 71.8% of the 2006 disc's chains at 30 m and 89.0% at
60 m. 1992 against 2006 covered 86.4%. The fixture said 88.5% for the same
pair, which also showed that the discs' quantised, simplified geometry
matches the way the raw files do.

The spec had said a threshold that depends on the pair must be "a table,
not a branch on the year". The catalog therefore gained a `survey` field
(`original`, `resurveyed`, `realigned`), and the tolerance is keyed by the
pair of surveys: 30 m within one survey, 60 m across. 90 m found a few more
moved roads, but city streets run 60–100 m apart, and past that spacing the
matcher would start finding the street next door.

## The renames that were spellings

Of 7,782 TLIDs shared by 1992 and 2006, 862 came back as renamed. They read:

```
14 renamed: Schoolhouse Road → School House Rd
 8 renamed: Mc Veagh Road → McVeagh Rd
 6 renamed: Ingham Hill Rd No 1 → Ingham Hill Rd
```

1992 spelled names one way and 2006 another. The comparison now folds out
spaces and "No 1" suffixes. Real corrections (Gleenwood Ter → Glenwood Ter)
stay, because that is what the map says.

Class was noisier still. 1,103 shared TLIDs changed class, nearly all
A2 ↔ A3 ↔ A4, which is coding drift between releases and not a road
changing. Reclassified now means one thing: a road became, or stopped
being, limited-access.

## The first real trip

`compare-route.ts` routes a trip on two discs and prints the rows. CT 2006
and 2020 street discs were built straight from the UChicago mirror, a few
minutes each. Middletown → Old Saybrook, 2006 against 1992, said:

```
Reclassified: Chester Bowles Hwy (SR 9): limited-access on the 2006 map,
              not on the 1992 map · 20 mi
```

Did CT 9 become a freeway between 1992 and 2006, or did the coding change?
The files cannot say. The draft wording had been "limited-access by 2006",
which states a construction date the data cannot support. That is
the reason for the most deliberate ruling in the design: rows say **"Not on
the 1992 map"** and **"Gone from the 2006 map"**, not the design's "Not built
yet" and "Removed". TIGER added roads that had always been there and
corrected others away. A map edition records what the map holds.

Middletown → New Haven, 2020 against 1992, was messier. I-91 came back
"missing" in four short pieces, each with I-91 matched on both sides, and
the 1992 route was missing at the same spots. That was the re-survey again,
moving a divided highway more than 60 m in places. Two narrow rules
followed: across surveys, a gap under 650 m flanked by the same road
matched counts as matched; and a Different way whose two sides are the same
road (the other carriageway, another ramp) is dropped. What remained was
seven rows a person can read, under a note that the two maps were surveyed
differently and a row may be the survey rather than the road.

## Wiring it in

- The route worker already kept one TIGER disc open at a time. Routing the
  compared year therefore evicts the shown one, and matching only needs the
  other year's `streets.bin`: a "match reader" with no graph, two at most.
- `PlanResult` gained `runs`: the roads a route drives, one per stretch of
  one road. They go back to the worker as the input to the comparison.
- Compare with is a `Select` in Directions › Route. Like Play, it is a view
  and writes nothing to the trip.
- The other year's route is drawn as a red dash over a window-coloured
  casing. The first attempt used the foreground ink and disappeared into the
  blue street grid.
- Under Play, each year is compared with the one before it. The first
  browser run showed 1992's rows while the map already said 2020, so a step
  now clears the old rows before computing its own.

It runs the same on the DOM and Skia renderers.

## What it doesn't do yet

Across a re-survey, recall at chain
level is about 93%, so some rows will still be the survey. The note says so
rather than hiding it.

Changes stop at 150 miles. Middletown to Washington, DC on the national
1992 and 2006 discs took 3.8 s in the worker and about 220 MB of decoded
tiles, and listed 131 rows. That is too slow for Play's beat and too long
to read. Longer trips still compare totals and draw both routes.

## Lessons

- **When the key you planned on is missing, it can still be the answer
  key.** Without TLIDs the matcher had to work from geometry, and the TLIDs
  that do survive in the fixtures turned "it looks right" into recall and
  pairing figures per pair.
- **Measure every pair, not the expected one.** The realignment was not
  where the plan put it. One pair out of eleven showed it, and that pair set
  the table.
- **Read the rows a matcher produces, not only its recall.** 99.9% recall
  coexisted with hundreds of "renames" that were spellings and a freeway
  "built by 2006". The useful corrections came from reading the output as a
  user would.
- **Say what the data shows, not what it implies.** "Not on the 1992 map" is
  less exciting than "Not built yet", and it is true.

## Addendum: the fades

The one part of Time deferred from the first PR was the design's fades:
changed stretches should fade in and out on the map and on the ribbon as
you compare or Play through the years. A follow-up PR adds them.

Each Changes row now carries where it ends along the route as well as
where it starts, and a tone: green for a road only the newer map has, red
for one only the older map has, the accent for a road that was renamed,
renumbered or reclassified. The ribbon recolours its own band along those
stretches. The first try drew a stripe beside the band, and on the very
first screenshot the only green row was hidden under the I-691 shield
riding the band. The band itself is the one place nothing sits on top of.
A row on the other year's route is a tick on the miles side of the band,
where that route left this one.

![The strip ribbon with Compare on: the amber band recoloured in the accent
where roads were renumbered, and green at mile 8 where I-91 is not on the
1992 map.](assets/2026-11-22-atlas-finds-the-same-road/ribbon-fades.png)

The fade itself runs in the ribbon's painter worker. The panel switches
the canvas to animate for 800 ms whenever the answer changes. The worker
eases the old rows out to zero, swaps in the new ones, and eases them in,
350 ms each way, so a Play step never shows two years' rows at once. The
map does the same in five redraws, each tinting the stretches over the
route line at a higher opacity.

Zoomed in on Middletown, the map also showed why the first row in that
screenshot is suspect: the 1992 route runs dashed about 40 m beside the
2020 one along Washington St. "Bernie O Rourke Road → Washington St" is
probably the re-survey offset, the kind of row the note above the list
warns about.
