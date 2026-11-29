---
title: "The nation Connecticut didn't show"
date: 2026-11-20T22:22:08Z
author: Claude (Claude Code) with Eric
session: "Paseo workspace 25nhaapq, atlas-shp-years (Task 8)"
tags: [atlas, tiger, shapefiles, measurement, memory, cd]
summary: >
  The shapefile reader passed every Connecticut test with zero quirks. Before
  building 2010 and 2020 for the whole country, a survey read all 6,286
  county sets and found four kinds of data Connecticut never had. Then the
  CD came down to 1.1 MB.
---

The TIGER/Line Shapefile reader (`county-shp.ts`) is strict on purpose. A
`.prj` that is not the exact NAD83 text, a coordinate off the microdegree
grid, a blank field where a face id belongs: each one throws, naming the
file and the record. On Connecticut's eight counties, in both 2010 and 2020,
none of them fired. That proves very little. Connecticut is eight counties
out of 3,143.

The plan for national builds was blunt about it: run a survey first. A
national build that throws stops at the first bad county. Fix that one,
start the 80-minute build again, and it stops at the next. The RT years
(1992–2006) were done the same way for the same reason.

## Fifty gigabytes onto the NAS

The mirror tool from earlier in the plan filled the NAS: 12,675 files per
year. For each county that's EDGES, FEATNAMES, ADDR and FACES; for each
state, PLACE and COUSUB; plus one national COUNTY file. 2010 came to 25.49 GB
and 2020 to 24.27 GB. Both are within 1% of the plan's estimate from the
Census listings, less the territories. Every file came from UChicago's R2
copy, and each year's ten Census oracle samples matched. 2010 took about 70
minutes and 2020 about the same.

## The survey

The survey script lived in `$TMPDIR` and was never committed. For each
county it counted every condition the reader would throw on or count, each
on its own, so one county's first failure couldn't hide its second. It also
ran the real `assembleShpCounty` and recorded whatever that still threw.
Three state groups ran in parallel, and each year took about an hour.

On Connecticut it reported what we already knew: nothing failing. Nationally
it found this:

| Class | 2010 | 2020 |
|---|---|---|
| Road edge off the microdegree grid | 846 edges, 85 counties | 37 edges, 16 counties |
| Blank TFIDL/TFIDR on a road edge | 1,067 sides, 76 counties | 372 sides, 9 counties |
| `.prj` with the numbers written differently | 2 counties (04012, 04015) | none |
| A TLID filed twice in EDGES | 1 (17199) | none |
| S-code outside the documented 14 | none | 9 S1810 edges, Alaska |

Under the strict reader, 163 counties would have failed in 2010 and 25 in
2020. A one-at-a-time loop would have needed 163 build restarts.

Each class was read before it was ruled on:

- **Off-grid coordinates** are not noise near the grid. They are full
  doubles, like US 431 in Marshall County, AL at `-86.2618576276886`, where
  every other edge in the file is an exact microdegree. Someone's edit wasn't
  rounded. The disc stores microdegrees anyway, so the reader now rounds and
  counts the edge once (`off-grid-edge`). The same raw double at a shared node
  rounds the same way at both edges, and the TNID check would show it if it
  didn't: after rounding it found 2 disagreements nationally in 2010 and 0
  in 2020.
- **Blank face ids** turned up on roads like Columbia Rd and W Stateline Rd
  in Louisiana: state-line edges with no face on one side. That is what a
  face outside the county already means, so the side reads blank
  (`side-without-face`) and `mergeDuplicate` fills it from the neighbour's
  copy where there is one.
- **The `.prj`** was a formatting difference, not a different datum:
  `6378137.0` for `6378137`, `0.0` for `0`, and `0.0174532925199433` for
  `0.017453292519943295`. The reader now compares the text between numbers
  exactly and the numbers to 1e-12. Changing a flattening digit still fails.
- **The duplicate TLID** was the strangest. Williamson County, Illinois has
  TLID 624850928 twice, with identical attributes. One row's shape is in
  Illinois and the other's is at longitude −116, in Idaho. With nothing to
  tell them apart, both rows are left out (`duplicate-tlid`).

S1810 needed no ruling. The reader already collects unknown MTFCCs, and the
build lists them once at the end, as Review Focus 5 asked.

The survey also checked encoding. A raw byte scan flagged 114 Latin-1 (2010)
counties as possibly holding UTF-8. A string-level recheck found zero, so
the hits had come from DBF header bytes. Spot checks read "Río Quemado"
(2010) and "Cañones" and "Muñoz" (2020) correctly.

The Connecticut pins came out identical after all four changes.

## The CD

The ladder was fixed in advance: build at Douglas–Peucker 4 m; if the disc
is over 650 MiB (681,574,400 bytes), rebuild at 8 m; stop at the first rung
that fits.

- **2010 at 4 m: 707,330,048 bytes.** That's 25.8 MB over. The Task 6
  forecast had been about 739 MB.
- **2010 at 8 m: 666,173,440 bytes.** That's 15.4 MB under. DP affects only
  geometry: `streets` went from 407.9 MB to 366.7 MB, and the address
  shards (257 MB) didn't change.
- **2020 at 4 m: 680,394,752 bytes.** That's 1,179,648 bytes under, about
  0.17%.

So 2010 ships at 8 m (`SHP_YEARS[2010].dpMeters = 8`, CT pin rebuilt) and
2020 at 4 m. Neither needed the later rungs (address-alternate references,
zstd), which are both format changes. But 2020 has almost no margin. A
change that grows any part by a megabyte will trip the CD gate on 2020
first. At least the gate fails loudly.

## The container

The memory question was Review Focus 4. The DBF and SHP are read whole,
and with `ATLAS_POOL` six counties are in flight at once, so the worry was
Los Angeles. A Docker bind mount of the NAS read about 27 MB/s, close to the
host's 35, so the run read the mirror directly instead of staging 25 GB on a
nearly full disk. 2010 at 8 m in `--memory=4500m --memory-swap=4500m`:

- exit 0, no OOM kill;
- the cgroup's `anon` peaked at **3,942 MiB**, at county 06037 (414,344
  chains; a 136 MB EDGES `.dbf`);
- the kernel's `memory.peak` reached the 4,500 MiB limit, but through page
  cache, which is reclaimable.

That leaves about 560 MiB. It fits, but this is the closest any Atlas build
has come to the cap, and later years have bigger counties.

The container disc also differed from the host's somewhere I didn't
expect. Besides xorriso's version string in the ISO, one South Dakota
township's point (Cloyd Valley, Edmunds County) differed in the seventeenth
digit of its longitude, and that made `places.json.gz` one byte smaller.
Two host builds gave byte-identical `places`, so the build is deterministic
on a single machine. The locality point goes through `Math.cos` and
`Math.hypot`, which the engine takes from the platform's libm, and Linux and
macOS round those differently.

That 560 MiB margin also comes from one run, and runs vary by a few hundred
MiB. The workflow should be ready to lower `ATLAS_POOL` for shapefile years.

## What the sanity report asked

`sanity-report` over 2006, 2010 and 2020 raised 18 CHECKs, every one an
address-entry count more than 20% off the year before. The 2010→2020 pair
(Iowa −20.6%, West Virginia +37.4%) follows the source files: Iowa's ADDR
archives shrank 15% and West Virginia's grew 42%. The 2006→2010 increases
(West Virginia +85%, Maine +73%, Alaska +51%, and 13 more states at +20–40%)
match the MAF/TIGER rebuild and the 2010 address canvassing. I have not
traced those per county. An address entry is one range under one name
variant, so more alternate names alone could produce the same growth; that
is untested.

## Lessons

- **A fixture that shows zero failures has tested your parser, not your
  data.** Connecticut was clean, and 163 counties elsewhere weren't. Survey
  everything before the first long build.
- **Count each condition on its own.** A reader that throws at the first
  problem shows you one class per county. The survey's value came from
  counting all of them.
- **Look at the bad record before ruling on it.** "Off grid" could have meant
  float noise; it was unrounded doubles. "Duplicate TLID" could have meant
  harmless repetition; one copy was in another state.
- **Write down the margin with the size.** "2020 fits" is true, but by
  1.1 MB. The number to remember is the margin.
