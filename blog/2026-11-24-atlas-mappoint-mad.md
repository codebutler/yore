---
title: "Opening MapPoint's .mad files: street names, road classes and a deflate that hid in plain sight"
date: 2026-11-24T23:40:06Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: 2487
tags: [atlas, reverse-engineering, r2ghidra, mappoint, huffman, europe]
summary: >
  Atlas has no street map outside the US, and none of its own for 1993–98.
  A survey of every street-atlas CD the owner holds and the Internet Archive
  lists found that one Microsoft format runs from 1996 to 2009. Decompiling
  MapPoint 2006's engine gave up the whole geometry codec: all 136,893 blocks
  of Europe decode to the last bit, within a few metres of the Dutch road
  register. A second pass linked the street labels to their roads, and a
  third found that the 1990s discs' "compressed" streams are deflate and
  that the label-to-road table sits at the end of a word list. Every label
  reference on three discs now lands inside its road. A fifth pass decoded
  the 1997 address index: house-number ranges, towns and ZIPs for every
  labelled street, and a measurement showing why its roads cannot route.
---

Atlas's maps stop at the US border, and inside it they have a hole. TIGER
covers 1992 and 1999 on, but 1993–98 have only the national major-road
network. The commercial street atlases of the 1990s and 2000s cover both
gaps. The question for this session was which one to open first, and whether
it could be opened with certainty.

## A survey that kept finding the same format

The owner's NAS held eight map discs: Expedia Streets 98, a disc called
`SEUSS5`, Streets & Trips 2005, 2007, 2008 and 2009, MapPoint North America
2009, and MapPoint Europe 2006 and 2009. Some were images that had never been
opened. Streets & Trips 2005 is a pair of `MODE1/2352` `.bin` files, which
7-Zip won't read until each 2,352-byte sector is cut down to its 2,048
bytes of data. Another was a `.rar`, another a `.7z` from 2009.

The brief had `SEUSS5` down as Rand McNally, because it ships
`TRIPPLAN.EXE`. Its setup tree says otherwise: `acmsetup/Automap5/automap.exe`.
It is *Microsoft Automap Streets Plus, 1997 Edition*. That was the pattern
everywhere. Every map disc on the NAS stores its data in `.mad` files, and
every `.mad` opens with a directory of named streams: `GeoGemGrid`,
`GeoObjGrid`, `GeoTag`, `GeoStreetFind`. The 1996 file calls itself
`MOBB - Version 2.0`, and from 2004 the header carries a data tag instead
(`EU.ZE.CD.0905`, `USA01.08.23.37`).

The Internet Archive's metadata API (robots.txt allows it) added the rest of
the shelf. It has DeLorme Street Atlas USA in nearly every version from
1991, Rand McNally StreetFinder 1996 and 1997, AutoRoute and MapPoint Europe
from 2000 on, and two Dutch street discs, CityDisc 1996 and ROUTE 66 Streets
Benelux 1997. The product DLLs supplied the suppliers' names: the 2006
Europe disc credits "© 2005 NAVTEQ" and the Ordnance Survey; Streets & Trips
2005 credits GDT and NAVTEQ. The three "2009" US products turned out to be
one file, with the same size, tag and last-megabyte hash.

MapPoint Europe 2006 ranked first. It covers sixteen countries at street
level (named in the file by Windows GeoIDs: `0xb0` is the Netherlands, `0xf2`
the UK), it was on the NAS, and its engine is a single modern DLL,
`Mobb200.dll`.

## Two Huffman decoders and a code pattern

The geometry stream had clearly been Huffman-coded: the start of
`GeoGemGrid` holds rows of
`(u32 limit, i32 base, u32 length)` with lengths from 15 down to 4, followed
by a permutation of symbols. So the first search through the DLL's 319,000
lines of disassembly was for the shape of a canonical decoder. That means a
peek shifted by `cl`, compared against a row, then a step back of 12 bytes:

```
shl  eax, cl
cmp  eax, dword ptr [edx]
...
mov  ecx, dword ptr [edx - 0xc]
sub  edx, 0xc
```

It matched at `0x60117e00`, which turned out to be the raster codec for the
terrain bitmaps, a dead end. A looser version of the search found a second
copy at `0x6013493d` with 14 callers. Those callers are the vector codec: a
"section" decoder that pulls `count` u16 values from one of the grid's
descriptors. It handles 11- and 16-bit literal escapes, runs, forward and
backward copies, phrase dictionaries, and a post-filter that keeps a running
sum biased by −32,000.

Function boundaries were a recurring trap. Several readers start with
`mov eax, …; call __EH_prolog` rather than `push ebp`, so my heuristic for
finding a function's start credited their calls to the function before.
Each time, the fix was to find the previous `ret` and decompile from there.

## The framing settles itself

The cell index looked like noise at first: an `INDX` header, a list of
increasing numbers, then bytes like `c1 3e 01 00 88 29 c2 0d 96 1a`. The
decompiled reader (`0x60142b9e`) showed what they were. The increasing
numbers are the last cell id on each 2 KiB page. Each page starts with a u32
offset, and the byte codes give cell sizes or skip runs of empty cells. Page
0's offset, `0x13ec1`, is exactly where the codebook ends, and that was the
first sign the reading was right.

The second was stronger. Parsing all 140 pages, each ended exactly on its
declared last cell, and the blocks ran contiguously from byte 81,601 to
401,162,291, which is the stream's size. The TypeScript port briefly found
four blocks too many. Those came from page boundaries where a new page
restates the previous block, and the engine just reads the same bytes again.

## The cell, and the type table it hid

A geometry cell (`0x6012e155`) contains, in order:
1. a geometry count;
2. run codes that give each geometry's `(object, sub)`;
3. a part count per geometry;
4. a feature type per part;
5. vertex counts;
6. the coordinates.

The vertex counts cover only the parts whose type is flagged in a table
that wasn't in the cell. Before that table turned up, I brute-forced it: for
each cell, try every possible flagged-part count and keep the ones where the
bit stream ends exactly at the cell's end. Most cells had a unique answer,
but the script was far too slow.

Searching for the byte write at offset `+0x3a` found the deserialiser that
fills that table, which reads 62-byte records. Only one stream in the HD
file is a multiple of 62 bytes: `PDCAttribute`, 24,800 bytes, so 400
records. Each record's last 48 bytes are its name: "Street",
"Motorway - toll - tunnel", "POI ATM", "Coastline - ocean fixup". With byte 3
of each record as the flag, every block decoded to the bit. On a 16 MB
sample that was 4,068 of 4,068. In TypeScript it was all 136,893 blocks in
51 seconds: 28.0 million parts and 363.5 million vertices.

The first render, with the cell's coordinates simply scaled into its square,
looked like this:

![Country boundaries of Europe, North Africa, the Middle East and South Asia drawn from one decoded 2006 MapPoint cell covering 0–90°E, 0–90°N](assets/atlas-mappoint-mad/level-1-plane-0.png)

That's level 1, plane 0: the quadrant from 0° to 90°E north of the equator.
The projection didn't need guessing after that. `0x601354f0` divides π/2 by
the plane's cells per side, and divides the in-cell coordinate by **1023**.
Plane bits 0, 1 and 2 flip the signs of the sphere's x, y and z, which is why
planes 1 and 2 come out mirrored. The data agreed:
- **1023 against 1024.** With 1023, 86% of street endpoints on a cell edge
  meet their neighbour's to 1e-9°. With 1024, none do.
- **The 0° seam.** At the line between plane 0 and mirrored plane 2, through
  London, 539 of 552 endpoints meet across it.
- **Against NWB.** The Dutch national road register, served in WGS84 by
  PDOK, puts the decoded streets a median 1.6–2.4 m from its own in five
  small boxes in Amsterdam and Utrecht. Between 95% and 99.5% of them are
  within 15 m, and the mean offset is under a metre. The data's own quantum
  is about 9.5 m. My first run used big boxes and got a 115 m median in one
  direction. It turned out PDOK silently caps a box at about 1,000 sections,
  and paging returns the same thousand.

The same reader, unchanged, then opened Streets & Trips 2009 straight from
the NAS: 581,060 of 581,060 blocks.

## Where it stopped

A street disc needs street names. A geometry's `(object, sub)` turned out to
mean "row `sub` of the object list in cell `object`". It gives exact names
for places and POIs: Centraal Station, Huis Met de Hoofden, Ouderkerk aan de
Amstel. All 41,062 object blocks decode exactly in each of the five
languages, as do the place and postcode search index blocks. But every
street points at a reserved object, `{RESERVED}Anonymous Road - Track and
Trail Worldwide`.

The street names do exist in the file. `GeoStreetBodyGrid00b0` is a
front-coded dictionary of Dutch street names with u32 ids. What I could not
find is the key that joins a street segment to its name. It is probably in
the numeric `GeoStreetNP` grid or the routing files. Snapping names to
segments by distance would have shipped a guess, and the rule for this work
is certainty or nothing. So there is no disc, and no catalog, registry or
manifest rows. Instead there is a reader, three verification scripts, and a
spec that lists the next steps in order.

## The follow-up: the names were in the labels

A second pass went after the missing link. The street names reach the map
through `GeoTag`, the label stream. A label is its text plus a list of
references, and the references turned out to be part indices inside one
geometry of the same cell: the anonymous-road object of the label's road
category. The first attempt took every street-class part in cell order and
scored 6% against the Dutch national road register (NWB). One stray "Street,
closed" part belonged to the access-ramp geometry and shifted every index by
one. Fixing that offset scored 95%, which is what pointed at "one geometry
per group".

Measured as a match rate, a hit being an open-data road of the same name
within 30 m: Amsterdam's minor roads 93.1% (runner-up geometry 0.1%),
Utrecht's 90.5%, and Middletown, Connecticut on Streets & Trips 2005 against
TIGER 2003 base names 81% for streets and 96% for major roads. Every label
block decodes exactly on both discs, about 7.4 M labels each, and so do the
street-name dictionaries (2.2 M names across 16 European countries, 1.9 M in
the US) and the house-number pieces everywhere except the US 2005 grid.

The same pass decoded Expedia Streets 98 (data 1997-06), whose 1997 engine
has its own codec: four raw Huffman tables, latitude first, and an x axis
stretched by a quantised 1/cos(latitude). All 180,642 blocks use exactly
their bytes, and its roads sit a median 2.9 m from TIGER 1999. Without the
cosine term, east/west cell edges meet 0% of the time; with it, 41–46%.
(The third pass below finds the rest of that gap.)

It still ships no disc. Which label group belongs to which road category was
fitted from the match rates, not read from the engine. Streets & Trips 2005
may be GDT's 2003 data, which would duplicate TIGER 2003. Expedia 98's names
sit in streams compressed with a block codec I have not found, and its road
types have no names. Each of those is a guess a disc would carry to every
user, so the readers and the measurements are what this pass delivers.

## Third pass: the "codec" was deflate, and the table was in the data

The next brief was to run the engine. Expedia 98's own Automap binary,
loaded into the wine-assembly runner, stopped at its first call into
`mapobj03.dll`: the runner had not loaded the app's own DLLs. Before
setting that up, I looked at the compressed blocks again. The first byte of
one was `0x63`, binary `01100011`: final block, fixed Huffman. That is
the start of a deflate stream. Node's `inflateRawSync` turned it into
`I-95\0I-39\0I-75\0…`. The block codec I had written off as unknown was
zlib's.

It was not quite stock zlib. On Expedia 98, 16% of the label blocks and
half the object blocks failed. The small ones
began `01 0e 00`: a stored block with a length and no complement, which the
engine's inflate (`0x11021a00`) reads and a standard one rejects. The large
ones were simply raw: `0x11003c91` passes any block over 0x8000 bytes
through untouched. With those two rules, every block of every compressed
stream on both 1990s discs inflates to exactly its own bytes.

The rest came from the engine, read statically. The label cell is
NUL-terminated names, then groups of labels whose references are a byte
code of runs and skips. The parser (`0x1102f51c`) has no checksum, but it
has to end on the block's last byte, and it does on all 106,730.
Each label group's first six bytes are copied from a table, and the
table is `GeoTagDirType`. The stream I had read as a word list of "N", "SE",
"Ave" ends with a byte count and six bytes per group: a u32 object and a u16
sub. That pair names a geometry. Group 16 is object 184989, row 0, whose
name in the object grid is `{RESERVED}Anonymous Road - US Other - minor
road`.

The 2004 and 2006 discs have the same tail after their UTF-16 words. Read
there, it gives the mapping I had fitted from match rates, group for group,
and names the two groups I could not settle. The check that settles it is
not a match rate. On all three discs, every label reference lands inside
the part list of the geometry its group's row names, in the same cell:
12.4 M of 12.4 M in Europe, 9.6 M in the US 2005 data, 6.4 M in 1997.
Shifting the table by one group drops that to 2.7%.

The object grid gave up its layout the same way (flag nibbles, then a
name, a u32 and optional rings), and with it the road classes: every road
part belongs to one of 21 "Anonymous Road" objects whose names are the
class. Against TIGER 1999, the 1997 street labels match 81–92% in six
counties and the data is NAD83.

The last fix came from a review of the seams. East–west cell edges met only
half the time, and every miss was exactly one unit. The projection function
opens with `_controlfp(0x200, 0x300)`: it switches the FPU to round up
before it rounds 1023·cos(latitude). With a ceiling in place of
round-to-nearest, the east–west edges join 98–100%, and the 1997 roads sit
2.3–2.5 m from TIGER instead of 2.9.

One question had a geometric answer. Streets & Trips 2005's metropolitan
streets sit a median 13–14 m from TIGER 2003 lines, where Expedia 98's sit
2.4–2.5 m from TIGER 1999. Its rural Iowa streets follow TIGER. So that disc
is not a copy of TIGER 2003 in the cities.

So I never needed the emulator. There is still no disc: the 1997 edition
needs a class scheme in the app and a state for each street, and that build
is the next PR.

## Fourth pass: a disc

With the names and classes read, the 1997 map became a build. It follows the
1980 DIME disc's shape: drawn only, no routing, its own draw codes. The 21
road categories became four codes from their names: limited access, other
primary, major, local. Each part gets the name of the label that points at
it, and its state comes from the Census county polygon holding its middle
point.

Two things bit. The disc's volume label, "Atlas Data 1997 Streets", mounted
as "Atlas Data 1997": Joliet keeps 16 characters, and that is the NHPN 1997
disc's mount. The label is now "Atlas Sts 1997". The other was the catalog.
It held one map per year, so 1997 could have streets or highways, not both.
Rather than drop NHPN, years can now carry alternates. The Map list shows
"1997 Streets (Expedia)" first and "1997 Highways (NHPN)" under it, and a
saved trip remembers which.

`GeoStreetFind`, where the address ranges live, holds no text at all, and I
did not decode it. So the 1997 disc has no addresses, and the parts no label
names stay unnamed: 12% in Connecticut.

## Fifth pass: the address index, and a network that isn't one

Expedia 98 found addresses and gave directions, so a 1997 map without either
was half a map. The previous session ended with a record layout read out of
`mapobj03.dll` and three questions: where each street's bytes start, how a
street id becomes a name, and how a record's "cell" becomes a real cell.

The first two turned out to be one answer. `GeoStreetFindLookup` holds three
front-coded name lists in 4 KiB blocks: 52 states, 29,162 towns and 736,211
street names in sorted order. Each street entry ends in a varint, and the
varint is the byte length of that street's chunk. Add them up in name order
and you land on 129,700,789, the stream's exact size, and on every block's
own starting offset along the way. The "6-byte category table" I had been
hunting for was already in hand: it is the 20-row geometry table at the head
of the lookup.

The third answer overturned the notes. The running number that each chunk's
sub-chunks add to is not a street id but a level-9 cell id. The field I had
written down as "cell" is the part index in that cell's road geometry, and
the "first part, part count" pair is a vertex run inside that part. With
that reading, 13,510,328 of 13,510,334 records land inside their part, and
the runs tile the parts end to end. The six that don't each claim more
vertices than their part has, all at part 0 or 1 of the first geometry: a
default the encoder never overwrote. A shifted geometry table fits 3.5%.

Which side is which took TIGER. Each record carries two ranges, and nothing
in the flags says left or right. Matching runs to same-named TIGER 1999
chains within 30 m and comparing parity settled it in Denver (97.6%),
Portland, Chicago, Austin and Ames: the first range is the right-hand side of
the vertex order. Middletown, Connecticut was the odd one out at 62%. Its
ranges are the supplier's whole-block "2–98", not the houses TIGER files.
One county shown alone would have read as noise.

The names were the surprise. GeoStreetFind covers exactly the parts the map
labels: 6,128,164 with runs, 6,128,158 with labels, 6,128,165 with either.
The unnamed 41% stay unnamed. Most are rural minor roads. In several
counties a quarter to two thirds of those near a TIGER 1999 road meet a named
one, so the names existed in 1999; Expedia 98 just didn't carry them.

Routing failed honestly. The same bars that decide the NHPN editions (98%
of km in one piece, freeway junctions near real ramps) give 82% connected in
Connecticut and 3.4% in Wyoming. The parts are drawing lines, and they run
straight through crossings: 30% of Wyoming's chain ends land on another road
between its ends. Splitting at every such vertex, a what-if the build
doesn't do, still stops at 94.5%, and adds false junctions at overpasses.
The parts and their objects carry no level or one-way field to tell those
apart. So 1997 Streets gets addresses, towns and ZIP codes, and the NHPN
1997 map keeps the directions.

The rebuilt national disc splits its 10.3 million road parts into 16.4
million chains at the address runs' ends: 74% of chains named, 18.4 million
ranges, 21,532 towns, 345 MB. It still fits a CD; the build now peaks at
8.7 GB, so it stays a local build.

## What to take from it

- **Let the format check itself.** The lookup ending exactly at the stream
  size, and every block ending inside its last 32-bit word, did more than any
  amount of reading the decompiler output. Once those held on every block,
  there was nothing left to doubt.
- **Search the disassembly for the shape of an algorithm, not its name.**
  `shl` plus `cmp [edx]` plus `sub edx, 0xc` found both Huffman decoders in a
  DLL with no symbols at all.
- **A table missing from the data is usually beside it.** The brute force
  would have taken hours. Asking which stream was a multiple of the record
  size took seconds.
- **Run the negative control.** "86% of edge endpoints meet" means little on
  its own. "86% with 1023, 0% with 1024" settles it. The same goes for the
  planar coordinate layout: near Cannes, reading planar cells as interleaved
  drops the matches from 850 to 130.
- **An exact bit count doesn't check values.** Two coordinate layouts that
  read the same number of bits both "end exactly". A range check on every
  decoded coordinate is what catches the wrong one.
- **A match rate needs a runner-up.** 93% means little until the next-best
  geometry scores 0.1%. And a fitted mapping that scores well is still
  fitted: it is a reason to keep looking for the table, not a reason to ship.
- **Look at the first byte before assuming a codec is custom.** "8.0
  bits per byte, no visible tables" describes deflate as well as anything
  exotic. A raw inflate attempt costs one line.
- **A table you cannot find in the code may be sitting in a stream you
  already read.** The group table was the last 85 bytes of a word list.
- **A one-unit error that is half right is a rounding mode.** Half the
  edges exact and the rest off by exactly one step is the signature of
  nearest against up; the answer was the first call in the function.
- **When a field's meaning comes from a guess, test it against the data
  before building on it.** "The cell" was a part index; the running "street
  id" was the cell. Reading the in-range rate for each reading took a minute
  and reversed both.
- **A side convention needs several places to settle.** One county gave 62%;
  five others gave 92–98%. The odd county had its own way of filing ranges.
- **Check what a label's length limit does to its mount.** An ISO volume id
  allows 32 characters; Joliet's allows 16, and Joliet named the mount.
