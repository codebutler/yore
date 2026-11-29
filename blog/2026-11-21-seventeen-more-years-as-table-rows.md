---
title: "Seventeen more years as table rows"
date: 2026-11-21T01:29:00Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq, atlas-shp-years-b (Tasks 9 and 10)"
tags: [atlas, tiger, shapefiles, routing, census, ci]
summary: >
  2010 and 2020 proved the shapefile reader. The other seventeen years were
  meant to be data only, and mostly were. Then 2008 routed I-95 through four
  disconnected pieces, Census turned out to have re-zipped all of 2024 a
  year after release, and the ISO builder quietly appended to old discs.
---

The plan for the TIGER/Line Shapefile years had one rule that did most of
the work: a year's differences are a row in `SHP_YEARS`, never an
`if (year === …)`. PR A built the reader and proved it on 2010 and 2020.
PR B was supposed to be the boring part: the other seventeen years, 2007 to
2025, added as rows, and a workflow to build them on the heavy runner.

Most of it was boring. Each year's listing was read one request at a time
from the UChicago mirror (2025 from Census, since UChicago stops at 2024),
and each year's headers were read from Connecticut's files. Every field
`county-shp.ts` reads is present in every year. The `.prj` is the same text
byte for byte. The `.cpg` says nothing before 2015 (so Latin-1) and `UTF-8`
from 2015, which a New Mexico county confirms: `R\xedo` in 2014 and
`R\xc3\xado` in 2015. So the new years really are data, plus one tree shape
that was already written for them:

- 2007 is the "FE" release: a nested tree, the `fe_2007` prefix, no TNIDs
  and no `PERSIST`, no state COUSUB file (one per county instead) and no
  national COUNTY file.
- 2008 and 2009 are nested; 2011 to 2025 are 2020's flat shape.
- From 2022 Connecticut has no counties. Its nine planning regions
  (09110–09190) replace the eight counties, and the town of Haddam, the test
  fixture, moves from 09007 into 09130.

The county lists matched the expected sets county for county: 3,142 in
2007, up to 3,144 from 2022. A few were odd but true. 2008 and 2009 still
list the Alaska census areas that 2007 and 2008 split, beside the new
boroughs. 2019 still lists Valdez-Cordova.

All seventeen years then built for Connecticut, and the routing oracle
passed on each one. That is where the trouble started, because one of them
passed badly.

## 2008, and the road that was four roads

The oracle compares Atlas's approximate routes with exact shortest paths
over the same graph. It passes when the routes stay within budget, and it
also prints how far the worst leg goes over. 2010's accepted residual was
13.5% on the quickest route and 28.1% on the shortest. Most years came in
under that. 2008 came in at **+71.9% and +101.2%**.

Task 9 suspected the same fault 2010 had had: numbered routes with unnamed
gaps in them. It was not that. 2008 logged only 2 gap repairs, against 551
in 2009.

The real cause was a different encoding of the same break. In the CT 2008
source, about 850 road lines are split at a boundary edge 1 to 2 metres
long, with exactly two points, `ROADFLG = N`, and an MTFCC of P0001, P0004
or P0002. That edge is the only thing joining the two road ends. I-95's
TLIDs 3251894 and 3251066 meet only through P0001 TLID 605378001, which is
1.7 m long. The reader does not read non-road edges (ruling 4 says it must
not), so every one of those stubs became a break in the network. The
long-distance graph fell into 428 pieces, the largest holding 78.4% of its
length. The worst leg ran along I-95 through four separate components.
2009 and 2010 file the same breaks as new unnamed road edges, which the
existing gap rule already names. 2008 files them as boundary, so that rule
had nothing to work on.

The fix, `weldBoundaryStubs`, leaves the stub unread. It only uses it as
evidence that two road ends are one node. A stub qualifies when it is a
non-road P edge with two points, shorter than 2 m, both of whose ends are
road ends that no road edge joins. The ends in each welded set move to the
set's smallest coordinate, so the result does not depend on edge order. A
set touched by a road filed in two counties is left alone, since the
neighbour's copy would not move with it.

The threshold was a measured choice. Every year has a flat tail of 10–20
stubs per half-metre from 2 m upward, and nothing about 2008's longer stubs
tells them apart from real gaps in 2020. A 60 m rule would have joined 2008
almost completely and welded 2020's genuine gaps too. At 2 m:

| | before | after |
|---|---|---|
| graph components (largest %) | 428 (78.4%) | 286 (91.8%) |
| worst leg over budget, quickest / shortest | 71.9% / 101.2% | 13.5% / 39.0% |

The weld also touches every other year a little (3 welds in 2007, 23 in
2010, 6 in 2020), so the five shapefile pins were re-pinned. The record-year
pins did not move. The honest residual is that I-95 is still cut in 2008 by
two P0004 stubs of 29.6 m and 44.2 m, which 2009 joins directly. A longer
tier would weld them, and it would also weld 2020's real gaps.

## 2024, re-zipped a year later

The Census oracle checks that a mirror's UChicago files match the Census
archive, by sha256 of each sampled zip. For 2024 every sample failed. A
mismatch is meant to stop the year until a human looks, and here a human
looked. Census had re-packaged every 2024 zip on 2025-06-27, with new
metadata XML inside. The `.dbf`, `.shp`, `.shx`, `.prj` and `.cpg` were
byte-identical.

The first answer was to read 2024 from Census alone, which is correct, and
slow: about 25 GB nationally at one connection. The better answer was to
make the oracle say what it means. For a shapefile year, when the whole
zips differ, it now hashes the data members on both sides:

```ts
export const SHP_DATA_MEMBERS = [".dbf", ".shp", ".shx", ".prj", ".cpg"];
// equal names, equal sha256, and a .dbf among them, or it is a STOP
export function sameDataMembers(a: MemberHashes, b: MemberHashes): boolean
```

A member that differs, or one present on only one side, is still a STOP.
A `.cpg` missing from both sides, as in 2007–2014, is not. An agreement this
way is written into the manifest as `censusMatch: "members"` with the
Census zip's own sha256, so the record says how it agreed. The mirror
compares its own copy. `build-oracle.mjs` has no zips left after a build, so
it downloads the UChicago copy again and requires it to be the bytes the
build listed.

On CT 2024 all 10 samples agree by their members. The disc built from the
UChicago mirror, the one built from the Census mirror and the one built
straight from `--source uchicago` all compare identical. So 2024 reads
UChicago first again, like every year but 2025.

## The ISO that grew

Re-pinning turned up a trap in the build itself. Building to an `--out` that
already held a different ISO did not replace it. xorriso, given
`-outdev stdio:<file>` and `-blank as_needed`, appended a new session to the
old disc. The files inside read the same, but the size and sha256 were
different, and for a while a stale pmtiles output path made the
record-year pins look broken. The ISO builder is off limits by rule, so the
fix is in the disc build: write `<out>.part`, rename it over `<out>`, and
clear a stale `<out>.json` and `<out>.sources.json` once writing starts. The
test reproduces the trap first (an earlier, different ISO at the path grows
on a second build), then shows the replacement build is byte-identical to a
fresh one.

## The driver, and the workflow

Each national build takes hours (2010's county pass alone was 96
minutes), and every year needs the same steps: mirror the year, survey it, then build. The
driver is `scripts/atlas/tiger/shp-national.mjs`. Per year it mirrors with
the row's defaults, runs the survey (which reads every county and catches a
county the strict reader would throw on an hour into a build), builds at
4 m, and rebuilds at 8 m only if the disc is over the CD. A year still over
at 8 m is reported, not shipped. Outcomes go in a state file, so a rerun
picks up where the last one stopped, and one year's failure never stops the
next.

The workflow got the years too: 2007 to 2025 in its year choice, a first
step that refuses `pmtiles` for a shapefile year, and a small tested script
(`vintage-params.ts`) that resolves each year's source and pool so no year
logic sits in the YAML. 2025 reads Census whatever the dispatch says.
Shapefile years run at `ATLAS_POOL` 4. The only container measurement is
2010 at pool 6, with a peak of 3,942 MiB against a 4,500 MiB cap while Los
Angeles was being read, and later years have larger counties. Pool 4 itself
is unmeasured.

One more change rode along. S1810 (Winter Trail) appears in the
documentation from 2022, and the class table now draws it without routing
it. Connecticut has none, so no CT pin moved. National 2020 has nine in
Alaska, so its disc, which had 1.18 MB to spare under the CD, needs
measuring again before it is published.

## What carries over

- **A passing check can still be a finding.** 2008 passed the oracle. The
  number that mattered was the excess it printed beside the pass.
- **The same fault can be filed two ways.** 2009 files the break as an
  unnamed road edge and 2008 as a 1.7 m boundary stub. A rule that matches
  one encoding is blind to the other, so look for the break itself.
- **Make a check say what it means.** "Same zip" was standing in for "same
  map". When Census re-zipped the year, the stand-in failed and the meaning
  still held, so the check now compares the map.
- **Set thresholds from the other years.** The 2 m weld came from the
  stub-length histogram across 2008, 2009, 2010 and 2020. A threshold fitted
  to 2008 alone would have damaged 2020.

None of this has been published, and none of the seventeen years has been
built nationally yet. Every result above comes from Connecticut. The
national runs are the driver's job, and each publish is the owner's call,
one edition at a time.
