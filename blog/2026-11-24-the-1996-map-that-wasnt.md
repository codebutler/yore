---
title: "The 1996 map that wasn't"
date: 2026-11-24T22:09:41Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, atlas-nas-maps"
tags: [atlas, reverse-engineering, atlas-gis, datum, dating, findings]
summary: >
  A 1996 CD-ROM looked like the missing year between Atlas's 1995 and 1997
  highway maps. Its Atlas*GIS layers decoded cleanly, but the roads turned
  out to be about six years older than the disc, and it still draws the San
  Francisco freeway that was torn down in 1991. Nothing shipped except the
  findings.
---

Atlas's timeline has a hole at 1996. FHWA's National Highway Planning
Network fills 1995 and 1997, but no 1996 copy survives. Then a survey of
the owner's NAS turned up a disc in the PhoneDisc 1997 pile called
`STREETS.iso`, with layers named `US_HWYS`, `US_INTR` and `USA_CR`. A 1996
street and highway map, apparently. The plan was to decode it, measure it
the way the NHPN years were measured, and drop it into the gap.

It decoded. It just wasn't 1996.

## The other source took ten minutes

The second source on the list was `GIS/shapefiles/`: two ArcInfo coverages,
`msp_arc` and `sea_arc`, apparently Minneapolis and Seattle. The ArcCatalog
metadata gave it away in one line:

```
CopyFeatures C:\Temp\dime\msp\arc "C:\Temp\dime\msp shapefile\msp_arc.shp"
```

`dime`. The coverage's INFO table lists `PRE_DIR`, `L-F-ADD`, `L-TRACT_BASIC`,
`F-NODE`, which is the GBF/DIME record layout, field for field. The rows of
`arc0000.dat` are the 1980 DIME records themselves, with the same `CODING
LIMIT` lines and the same coordinates as ICPSR 8378's DS0158. Seattle came
with a PostGIS dump whose table is literally named `seattle1980`. Someone
converted two of the 1980 files in 2009. Atlas's 1980 edition, built two
days ago, already holds both (87,622 Minneapolis streets, per its build
record). That one stopped there.

## Atlas*GIS, byte by byte

`STREETS.iso`'s primary volume descriptor reads `AMERICAN BUSINESS
INFORMATION` / `BUSINESS AMERICA ON CD-ROM 1996`, mastered 21 August 1996.
The viewer is Strategic Mapping's Atlas*GIS engine. Each layer is four
files: `.AGF`, `.AIF`, `.AGX` and `.AWX`. Some of them end in `_`, which
turned out to mean MS-COMPRESS (`SZDD`). That needed a twenty-line LZSS
decoder before anything else could be read.

The `.AGF` opens with a copyright banner, a coordinate system spelled out in
English (`NAD-27 Latitude/Longitude, Scalars in Degrees of Latitude`) and
then geometry. The geometry was easy to spot: `01 00 00 00` (one part),
`05 00 00 00` (five points), then pairs of little-endian int32s that read
as microdegrees (`c3eabafa` is −88.413501). After the points came a name,
`US Hwy 45`. But the names were interleaved with other names, so there was
no telling where one record ended.

The `.AIF` resolved it. Its first record began `35 02 00 00 0a 00 05 02 00
00 30 00`. Those are the `.AGF` offsets of the name (0x235) and the
geometry (0x205), and their lengths (10 and 48 bytes). After them came a
17-byte ID, a centroid, two float32s, a bounding box, a flag word and a
point. Every record is exactly 73 bytes. The count is a u32 at `0xb2` in the
`.AGF` header, and it matched in every layer. Of the 123,903 records with
explicit geometry, every parsed length matched the `.AIF` length and every
vertex extent matched its bounding box.

The trap was the other 92,931 records, whose geometry offset was zero.
Every one of them had flag `0x04` plus some mix of `0x08` and `0x10`. The
reading that fit was that they are two-vertex lines stored inline, with the
bounding box's corners as the endpoints. That leaves a question: which
diagonal? Topology answered it. For each flag class, the choice of
diagonal decides whether the endpoints meet the rest of the network. The
answer came out without exceptions: `0x04` and `0x1c` sit on the main
diagonal, and `0x0c` and `0x14` on the anti-diagonal. So `0x08` means
"start at xmax" and `0x10` "start at ymax". After every line was placed, one
record out of 146,203 disagreed.

The region layers (parks, water, states) first crashed the reader with a
point count of 3.3 billion. That was because a polygon's second and later
parts each carry an extra flag word before their count. Nothing in the road
layers had needed it. And `Kansas\x04KS` explained where `_NAME2` lives: in
the same string as `_NAME`, after a 0x04 byte.

## The IDs that weren't TLIDs

Strings like `TGR5894033` all through the `.AIF` looked like a gift:
TIGER record numbers, which would let every line be checked against the
real TIGER. They weren't. Connecticut's 598 `TGR` records run from 5,876,762
upward, sequential across the whole country, and not one matches a
Connecticut TLID in TIGER 1999. The prefixes are the compilers' (`TGR`,
`SKIMMICH`, `SBW`, `GUIDO`), not keys.

The geometry still told the story. 5,634 Connecticut vertices sit a median
39 m from TIGER 1999's roads as filed. Through NADCON, NAD27 → NAD83, the
median drops to 0.1 m, and 82–87% of vertices land *exactly* on a TIGER
vertex. So the data is NAD27, as the header says, and it is drawn on TIGER's
own geometry.

## Dating it

The disc is 1996, but that is the pressing date. The NHPN years are filed
under their data vintage, not their release (the NTAD 1996 release is
Atlas's 1995). So the roads needed a date of their own, and the first
attempts at one were weak.

**Corridor probes.** The first idea was to look for freeways with known
opening dates. I-105 in Los Angeles (October 1993) and the last link of
I-287 in New Jersey (November 1993) both looked absent from little boxes
drawn over their routes. But these lines are generalised: one I-49 record
runs 50 km on 9 vertices. A box can sit on a line and contain none of its
vertices, so an empty box proved nothing about I-287. The H-3 in Hawaii
was absent too, but the Interstate layer has no Hawaii at all. And I-394
being present set no floor, because its number was signed on that corridor
for years before it was finished. Most of the first round of evidence
carried no information.

**Distances instead.** The working method was a systematic diff against
NHPN 1995, which was already on disk. It samples every Interstate-signed
link at 1 km steps and takes the point-to-segment distance to the nearest
shifted ABI line. 1.3% of NHPN 1995's Interstate km is more than 1 km from
the disc's Interstate layer, and the gaps are a list of openings:

- I-105 in Los Angeles (October 1993);
- the Monitor–Merrimac bridge-tunnel on I-664 (April 1992);
- I-165 in Mobile;
- I-39 between Rockford and Bloomington;
- I-49 into Shreveport;
- I-565 to Decatur;
- I-705 in Tacoma.

Against all three layers together the gap falls to 0.45%, but some of that
is the method's blind spot: Imperial Highway runs parallel to I-105, well
inside the 1 km threshold.

**The reverse test settled it.** If this were 1996 data, some lines would be
far from NHPN 1995 and on NHPN 1997. Sixteen Interstate-layer lines
qualified. Nearly all of them were California freeways that NHPN only
started covering in 1997. And one was `Embarcadero Skwy`: the double-decker
freeway on San Francisco's waterfront, closed after the 1989 earthquake and
torn down in 1991. The 1996 disc still draws it.

So the Interstates are about 1990, and nothing anywhere on the disc is
newer than about 1992. Filed under 1996, scrubbing the timeline would show
I-105 open in 1995, gone in 1996 and back in 1997, with a demolished
freeway on the waterfront for the one year. That is precisely what the
owner ruled out: another year's roads drawn under a year.

## And it wouldn't route anyway

The NHPN bar for routing is 98% of km in one connected piece, in
Connecticut and in Wyoming. These layers are route-level polylines that
are neither split where roads meet nor reliably joined. Joined only at their
ends, the national network falls into 92,783 pieces, the largest 1.3% of
the km. Joined at *any* shared vertex, which is generous, Wyoming still
reaches only 47.6%.

## What's actually interesting on the disc

Most of the disc's 650 MB is 49 files named `<fips>.GHP`. Each one opens
with a plain-text header before turning to noise:

```
Copyright (C)1996 by Strategic Mapping, Inc.
Tue Aug 06 14:09:17 1996
GCBUILD 3.0 (23:21:49 Aug  5 1996)
TIGER 94
```

That is a street geocoder built from TIGER/Line 1994, which is one of the
years the timeline names as lost. The body is packed at 6.3 bits per byte in
an undocumented format, and decoding it with certainty was not something to
attempt as a side quest. The findings document records it as the best lead
on the disc. DC's file is 232 KB, which makes it the place to start.

## What shipped

A findings document, `docs/superpowers/specs/2026-11-24-atlas-nas-maps.md`.
It records both sources, the full Atlas*GIS layout (so nobody has to
rediscover the 73-byte record or the diagonal flag), the datum and dating
measurements, and the `.GHP` lead. No disc, no registry rows, no reader
checked in without a consumer.

## Lessons

- **A product date is not a data date.** The 1996 pressing date was on
  every file; the roads were six years older. Date the content against an
  independent reference before you label it.
- **Test absences with distances, not boxes.** Generalised lines cross
  probe boxes without leaving vertices in them. Point-to-segment distances
  from a sampled reference line are what an absence claim needs.
- **Run the diff both ways.** "What the reference has that you lack" gives
  a ceiling. "What you have that the reference lost" (the Embarcadero) gives
  a floor, and it is the more convincing half.
- **An ID that looks like a foreign key needs checking.** `TGR5894033` read
  as a TLID and was a sequence number. The real cross-check was the
  geometry, which matched TIGER vertex for vertex.

## Addendum: the lead, followed

The `.GHP` files turned out to be the real find. They are now the **1994
Edition**: every street of TIGER/Line 1994, with its names and address
ranges, decoded from the geocoder files and built into a disc
(`docs/superpowers/specs/2026-11-24-atlas-tiger94.md`).

### Running a 1996 DLL as the answer key

The format had no documentation, so the plan was to make the program that
reads it say what it reads. The wine-assembly runner could not help: every
binary on the disc is a 16-bit Windows NE, and the runner speaks Win32 PE.
So the geocoder DLL went into unicorn's 16-bit real mode.

- **The loader** was 200 lines of Python. It maps each NE segment at its
  own paragraph and applies the relocation chains. It sets `__AHINCR` to
  0x1000, so huge-pointer arithmetic works in real mode exactly as it does
  in protected mode. Imports go to a thunk of `int F0h; retf n`, whose
  interrupt hook is Python implementing `GlobalAlloc`, `_lread` and the DOS
  calls.
- **Three setbacks**, none of them about the file:
  - The first run died with SIGILL before executing a single instruction.
    Unicorn's JIT needs executable pages the sandbox does not grant.
  - The first thunks set CS:IP from inside a code hook, and unicorn did not
    always honour it. Execution slid off the thunk's NOPs into zeros.
  - The second API call ran with the previous call's CS, because the
    harness passed a linear start address and never loaded the segment
    register.
- **Then it worked.** `GHPINIT`, a `FindFirst` over `*.GHP`, and
  `GHPPOSITION` with a key of `state << 24 | page << 11 | item`. After that,
  `GHPGETFIELD` handed back `New Jersey Ave` and its vertices.

### Reading what the engine reads

With an oracle on tap, the disassembly only had to explain the bytes:
- **The values** are delta-coded columns. A byte is a repeat run, a ±32
  step, a 14-bit step, a +1 run, or a 29-bit jump.
- **The items** are 6-byte runs. Each packs a name offset, a street type,
  the vertex count, the address-range count, a class, and the direction
  codes.
- **The names** use an order-1 context Huffman code. A fixed 16-leaf tree
  picks the k-th likeliest character after the previous one, from rank
  tables in the DLL's own data segment.
- **One bit was wrong.** The escape reads seven literal bits, not eight: the
  loop counts down from 7 while the pre-decrement value is nonzero.

**The result.** The TypeScript reader equals the DLL on every one of DC's
15,924 items, and on 2,040 random items across all 51 files. The test
holds the first claim with one sha256.

### What it is, and what it isn't

- **The vintage.** Against Census's 1992 and 1999 files, the disc sits
  between the two: chains added after 1992, chains changed by 1999, and
  names and ranges siding sometimes with one year and sometimes the other.
  The first count overstated the change: it matched 1992 exactly and 1999
  within a unit. With the same tolerance for both, DC's change is 1–2% each
  way.
- **The datum** is NAD27 in the lower 48 and Alaska, as 1992's is. Hawaii,
  measured against 1999, is already on NAD83 and is drawn as filed.
- **No directions.** The class field is the engine's drawing layer, not a
  road class, and ramps are filed as streets. A rule of thumb ("an unnamed
  street touching an Interstate") finds 85% of 1992's ramps, but it is a
  guess, so the 1994 Edition draws and finds addresses (by ZIP code, since
  the files name no towns) and does not route.
- **Georgia's orphans.** Nineteen of its route names have no street filed
  under them. They are real pieces of road, so they stand as streets of
  their own instead of failing the build.

### More lessons

- **A program that reads a format is a better spec than its bytes.** Run it
  before reading it: the emulator settled in an afternoon what the
  disassembly alone would have argued about for days.
- **Compare against two years with the same yardstick.** An asymmetric
  tolerance invents change.

### Addendum: the towns were in a dBASE table

The street files name a ZIP for each range and no town, so the first 1994
disc found "1325 Naylor Ct 20001" and nothing for "…, Washington". The same
CD carries the geocoder's city table, `GC_CTYST.DB_`. It is COMPRESS.EXE's
SZDD (a few dozen lines of LZSS) around an ordinary dBASE III file:
74,001 rows of ZIP, post office, state and name.

The table is not a gazetteer. It is every name the post office accepts for
a ZIP: 10001 is New York, but also Empire State, G P O and Macys Finance,
and 06001 is Avon, Auon and Av0n, misspellings kept so a geocoder would
still match them. Nothing marks the main name. Checked against TIGER's own
place names for each address range, the table names the right town for
100% of DC's ranges and about 97% of Hartford and New Haven counties'; the
rest are villages inside towns, such as Plantsville in Southington.

So the disc now takes a town as a set of ZIP codes. "720 Main St, Winsted,
CT" finds the address the post office files under 06098, and so does
"…, Winchester". A first pass also listed the names as towns in Find. It
was cut before it shipped, because a list that offers "Av0n" as a town is
worse than none: a name with no main-name flag can match a query but
should not be offered as one.

- **A lookup table and a gazetteer are different things.** One answers
  "does this name mean this ZIP?", the other "what is this place called?".
  This table can answer only the first.

### Addendum: directions, and the Texas that wasn't there

The 1994 files keep how a road was drawn, not what it is, so a ramp looks
like a street and the map had no directions. The owner allowed one way
round it: a 1994 road whose vertices are exactly a 1992 road's takes the
1992 road's class. Exactly, it turned out, means cut toward zero: the
geocoder truncated 1992's microdegrees to its 11 m grid. Rounding them
first matched 4.9% of Wyoming; truncating matched 97.6%.

Even then the routing network had holes. The geocoder had dissolved nodes,
filing two consecutive 1992 roads as one, and such a road matched nothing.
Under the plain rule it kept its own class, usually street, and fell out
of the long-distance network: western Maryland came loose, and the router
could not reach it. Counting showed most unmatched roads were whole 1992
roads joined end to end. Taking the class when every joined road shares
it closed the holes, and every routing oracle passed.

The national connectivity bar still failed, at 0.9791 against 0.98. The
whole shortfall was Texas. The STREETS disc's Texas file carries 612,327 km
of road against 1992's 1,027,284. A geocoder needs streets with addresses,
and much of rural West and South Texas has none, so it was left off. What
remains falls into pieces: Texas's largest piece holds under half its
road. The rest of the country measured 0.9888.

So 1994 keeps drawing and finding addresses, without directions: the
owner's call. A class rule can relabel road; it cannot supply road the
source never carried.

- **Look at what a source left out, not only at what it got wrong.** Every
  per-chain check passed; only the country-wide total showed a third of
  Texas missing.
