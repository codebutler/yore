---
title: "Atlas's 1980 city maps, and the files that came before TIGER"
date: 2026-11-22T14:51:17Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, dime-1980"
pr: https://github.com/codebutler/yore/pull/2467
tags: [atlas, dime, census, datum, fixed-width, history]
summary: >
  Atlas's timeline now starts in 1980. The Census Bureau's GBF/DIME files
  give 323 American cities as their street maps stood before TIGER: six
  million straight-line streets with their 1980 names and address ranges,
  on a 72 MB disc. The data is NAD27 everywhere but Honolulu, San Juan was
  never digitized, and "no road class" turned out to reach further into
  the disc format than expected.
---

Before TIGER there was DIME. In the 1970s the Census Bureau and local
governments coded the street grid of every American metropolitan area into
"Dual Independent Map Encoding" files, one 300-character record per block
face. The 1990 TIGER files were built on top of them. Atlas already had 1992
onward. This session added the year before: **the 1980 city maps**.

Drag the Layers timeline to 1985 and Abilene, Texas draws as it was coded
under Carter.

![Abilene, TX at street zoom on the 1980 Edition. The Layers card reads "1980 Edition — GBF/DIME 1980 (Census)", and the Directions panel says there are no directions on this map.](assets/atlas-1980-city-maps/abilene.png)

## The source was messier than its manual

The owner's NAS holds ICPSR 8378: 324 files (one per SMSA or MSA), a
manifest with MD5s, and a 115-page codebook scanned in 2001. The codebook's
text layer is OCR soup (`STPLAl`, `TOLRT`), so the record layout was
transcribed from the page images into `dictionaries/dime-1980.json`. A test
checks that the fields tile columns 1–299 with no gaps.

Before writing any reader rules, a survey went over all 7.1 million records.
It found almost everything the dictionary doesn't mention:

- Every file opens with an undocumented `XX` header holding the file code
  twice and a date (`XX00400040031384` is Abilene, 13 March 1984). Four
  files have a second one, and one file has a header 20,930 lines in.
- Records are 300 characters plus LF. The dictionary stops at 299, and 38,102
  records put something in column 300.
- Columns 259–298 are reserved for Chicago, Milwaukee and San Juan's long
  addresses. They are full of `01A00560A0` in Akron and `@@@@` in Madison.
- Longitudes are right-justified, sometimes zero-filled (`0997445`) and
  sometimes blank-filled (` 875352`). The first strict reader rejected the
  second form and took 74 files down with it.
- 17 records fail Appendix G's check digit (a Luhn variant). One record
  number in Madison is filed twice, with different address ranges.
- The manifest's own "GBF/DIME code" disagrees with the file's in three
  places, and DS0263 spells it "BGF/DIME".

Each of these is a ruling: either a failure, or a counted quirk that lands in
the build record (`<iso>.json`). None of them is skipped silently. The final
reader fails a file for a wrong record length, a record number that isn't
digits, or a coordinate outside the country. It counts everything else. The
national build lists 30-odd quirk kinds, each with a count.

## San Juan has no coordinates at all

The datum check was going to need a Puerto Rico datum, because the CONUS
NADCON grid doesn't cover the island. Then the San Juan file turned out to
have no coordinates in any of its 43,523 records. The codebook has one line
about this: *"POSITIONS 205-258 ARE BLANK IN THE UNDIGITIZED FILES."* San
Juan was never digitized. It is left off the disc and named in the record
and in Help, which is how 324 files become 323 areas.

## Measuring the datum instead of assuming it

The spec assumed NAD27, because the files carry State Plane coordinates from
that era, but the codebook never says. So it was measured. For each DIME
street node, the measurement took the distance to the nearest road in the
NAD83 TIGER/Line 2009 shapefile for the same county, once raw and once
shifted with NADCON:

| City | Nodes | Raw median / p90 | Shifted median / p90 |
|---|---|---|---|
| Abilene, TX | 4,127 | 12.7 / 35.7 m | 5.8 / 23.6 m (NAD27) |
| Fresno, CA | 15,954 | 14.6 / 77.6 m | 9.0 / 26.0 m (NAD27) |
| Honolulu, HI | 12,049 | 28.9 / 119.7 m | 11.4 / 31.5 m (**Old Hawaiian**) |

Honolulu was the surprise. Hawaii's 1927 State Plane zones sit on the Old
Hawaiian datum, so its nodes go through NADCON's Hawaii grid. Every other
node goes through CONUS or Alaska, and a node that no grid covers fails the
build. The shift is chosen by where the point is, never by which city it
belongs to.

## "No road class" reaches into the disc format

DIME has street names, address ranges and ZIP codes. It has no road class:
a freeway is a street like any other, and an overpass is drawn as a
crossing. The spec rules out directions for that reason. The street disc
format, though, tied three things to having a routing class:

- a chain without one drew as "other" (thin, from zoom 11);
- it lost its names in the street store;
- it filed no address postings.

Giving DIME streets a fake A4 class would have fixed all three. It would
also have written a lie into the disc's class table, and fed streets named
"US HWY 83" into the routing graph. Instead, chains gained an `addressed`
flag: drawn only, but they keep their names and ranges. A
`codes: "dime"` build writes no graph, no lines and no `routing` key. In the
app, address search now reads a chain's points straight from the street
store by id, rather than from the routing tiles. `drawClass` draws code
`DIME` as a street, since that is what DIME streets are.

The app side found the same gap from the other direction. `routingEdition`
returned "base" for any edition that wasn't TIGER or Detailed. Adding the
catalog row alone would have routed 1980 trips over modern Interstates,
which is exactly what the spec's anti-goals forbid. A catalog edition with
`routable: false` now plans nothing: the client, the planner and the worker
each refuse, and the Directions panel prints the catalog's line ("…Atlas
cannot tell a freeway overpass from a crossing. No directions on this
map."). There is a test for each of the three.

## Towns the files never named

DIME files 1980 place codes but no place names. Address search needs a
town or a ZIP, and the only names in the source are the SMSA titles in
ICPSR's manifest. So each area becomes one town per state, named by its
central cities as titled. "750 N 1st St, Abilene, TX" finds the block, and
so does "…, 79601". In Find, "Schenectady" goes to
"Albany-Schenectady-Troy". The town "Troy, NY" alone does not, and Help
says so. Borrowing town names from 1992 would have been more convenient and
wrong.

![Find took "Schenectady" to the Albany-Schenectady-Troy area: an island of 1980 streets, the city cores only.](assets/atlas-1980-city-maps/albany-schenectady-troy.png)

## The numbers

The national build read every file in place on the NAS and checked each one
against the manifest's MD5 and line count. It came to:

- 5,966,282 streets drawn;
- 11.8 million address ranges in 51 state shards;
- a **72 MB** disc (sha256 `244caccf…6996`).

No segment repeats across files (checked on raw endpoints and names). The
48,005 repeats inside single files are NONSTCO code 9: several records for
one segment, each with its own ranges.

## What I'd tell the next person

- **Survey the whole corpus before writing strict rules.** A survey of all
  324 files took minutes, and it turned a reader that would have failed 186
  of them into a list of rulings.
- **Measure a datum against a modern map.** Three cities and a
  nearest-segment median settled what the codebook doesn't say, and caught
  Honolulu.
- **Read "undigitized" literally.** One sentence in the codebook explained
  an entire missing city.
- **When a format couples two properties, split them; don't fake one.** A
  fake road class would have passed every test and quietly put 1980 streets
  into a routing graph.

## Addendum: the map above street level

The first disc drew nothing below zoom 10. Street discs draw their overview
(zooms 4–9) from `lines.bin`, which holds the routing graph's edges, and the
1980 disc has no graph. So the 1980 map was blank at state zoom, and a
visitor had no way to see where the 323 cities were without searching.

The fix builds `lines.bin` from DIME's own major streets. It never borrows
another year's roads. DIME has no road class, but it does file two signals
of a road's size, and both are used:

- the numbered route in the name (`I 20`, `US HWY 83`, `STATE HWY 320`);
- the Appendix A street type (`FRWY`, `EXWY`, `TPKE`, `HWY`, `PKWY`, `BLVD`).

Interstates and limited-access types draw from z4, US routes and highway
types from z6, and state routes and boulevards from z8. Ramps and service
roads stay streets ("I 20 N SERVICE RD" is a road, whatever its name says).
The same draw codes reach the street store, so a freeway stays wide past
zoom 10 instead of shrinking to a local street.

Each DIME record is one block, so 317,200 major-street segments would have
drawn as specks. The segments of each street are stitched end to end
wherever exactly two of them meet; a junction or a gap ends the line. That
gives 41,604 lines and an 823 KB `lines.bin`, and the disc goes from 72 to
73 MB (registry version 2).

![The 1980 Edition at zoom 6: each city's major streets, from Milwaukee to New York, with nothing between them.](assets/atlas-1980-city-maps/overview-z6.png)

At country zoom the 1980 map now reads as what it is: islands of city
streets with empty country between them.
