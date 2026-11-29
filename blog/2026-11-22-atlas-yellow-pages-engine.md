---
title: "Reading ABI's Yellow Pages discs with their own engine"
date: 2026-11-22T21:27:23Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: 2473
tags: [atlas, businesses, reverse-engineering, r2ghidra, installshield, phone-directories]
summary: >
  Atlas's business layer had a hole: 1998 covered only 22 states and 1999
  had no directory at all. The fix was two 1990s Yellow Pages CD-ROMs whose
  data nobody had exported. Their engine DLL, decompiled, gave up a format
  of 2 KB pages and LEB128 word ids. A stack of the owner's 1997 printouts
  proved the decoder right, listing by listing.
---

The Businesses layer that shipped this morning had a hole in the middle.
Its 1998 listings came from text dumps of PhoneDisc's January 1998 discs.
The owner exported those in 2010, but only for the Northeast, the Middle
Atlantic and the Midwest. The South, the West and the Central discs were
never exported. A 1998 map of Atlanta was empty, and a 1999 map anywhere
showed a directory a year or two old.

The NAS held more discs than the dumps covered. There were three PhoneDisc
1998 regional discs, "16 Million Businesses" from 1996, a Business Credit
Ratings disc from 2002, and two ABI "Yellow Pages USA" discs:
`AY32738B` for 1998 and `YPPAN98` for 1999. None had ever been read by
anything but its own viewer. This session was about reading them.

## A file that says what it is

The ABI discs looked the most hopeful. Each has three data files (`YPUD.99`
at 325 MB, `YPUE.99`, `YPUI.98`) and an InstallShield `_SETUP.1`. The D
file opened with a tidy table of 8-digit decimal strings, "00860937",
"01729430", every 860,000 or so: a B-tree over record numbers. Past it, at
page 1408, came 2 KB pages of something denser:

```
00 00 00 00 4f 00 1e 18 1f 1e 24 1a 1d 19 1b 21 …  e1 b8 02 c0 02 14 1b 43 96 a0 15
```

A `u32`, a `u16` of 0x4f, then a run of bytes in the 20s that looked like
lengths. The obvious reading, "79 records with 79 lengths", was wrong: the
sums overshot the page. The next page's first `u32` was 74, not 79. So
0x4f was the *header length*. It is followed by 73 lengths for 74 records,
and the last record runs to the page's end, padded with `0xFF`. That one
held on every page of both discs.

The records stayed opaque until `_SETUP.1` was unpacked. `deark` knows the
InstallShield 3 format. Inside, next to the viewer, was `AYP98.dbd`:

```ini
FieldDecoder=internal
[Physical Files]
D=?:\b\ypud.99,5
[Logical Files]
Word=E,B,0,6400000,1
City=E,B,19054592,19269632,1
Sic=E,B,23773184,23820288,1
[Data]
Data=D, 2883584
```

That is a database definition file, and it hands over the map. The text
lives in a Word table: `u32` offsets, then strings whose last byte has the
high bit set, ordered by frequency. The first entries are `ST`, `AVE`,
`RD`, `#`, `&`, `W`. Cities and SIC headings have tables of their own. So a
record is mostly numbers pointing into tables, and 0x2C0000 is page 1408,
where the dense pages began.

The viewer next to it, `AYP.exe`, was never needed for the decode. Later,
with its own DLLs from `_SETUP.1` (`ENGSVR.DLL` among them), it ran in
wine-assembly's runner as far as its opening screen:

![Yellow Pages USA 1999 Edition's opening screen in the wine-assembly runner: "Over 14 Million Yellow Page Listings!", what the database searches by, and a Continue button.](assets/atlas-yellow-pages-engine/yellow-pages-usa-1999-start.png)

## The engine knows how

Guessing a varint record layout against a 1.6-million-word dictionary is
slow. The engine, `ENGSVR.DLL`, already knows it. Ghidra's headless
analyzer was installed but hung. Its native decompiler process sat at 0%
CPU, waiting on a pipe, even after the quarantine flag came off. So the
decompiler came in by another route: r2ghidra, the same Ghidra decompiler
built as a radare2 plugin, ran in-process without trouble.

The DLL left breadcrumbs: debug assertions naming `F:\dev32\ABIENG\DEDECODE.CPP`
and `AWDECODE.CPP`. The functions around those strings set numbered fields
from a cursor. One routine, at `0x0400134d`, is the whole record:

```
city    = leb128()              // the engine's 0x040092a0 is plain LEB128
sics    = loop { id, flag byte } // more 0x80, franchise 0x40, contact 0x10
counts  = byte                   // company 0-7 words, street 0-7, house, unit
words…, zip4 = leb128(), flags, phone = u24, fax?/toll-free? = u24
```

Written in Python and run over the first page, it printed `AKHIOK CITY
COUNCIL | PO BOX 5050 | 907 836-2229`. Every record consumed exactly its
length. The first try had failed, though, and the failure was the
interesting part. The decompile reads a year byte and two coordinates
behind a global flag, set from a `strcmp` against the database name
`AYPD99`. With the flag on, nothing parsed. With it off, every record did.
That disc is the one the flag exists to exclude.

Then the 1998 disc failed almost completely. Only 185 of 3,339 records
parsed. Its `_SETUP.1` held a different `ENGSVR.DLL` build, so the same
assertion strings led to a different decoder at `0x0400419f`. It used
different count packing, different SIC flags, and no contact block. Two
discs from one company a year apart need two decoders, and the reader
names them by layout (`abi98`, `abi99`), not by disc.

## Proving it, listing by listing

A decoder that parses is not a decoder that is right. Three gates had to
pass before any listing reached the build.

1. **Structure.** On a full pass, every record of both discs is consumed
   exactly, and ids run 0…N−1 with no gap: 10,566,913 records on the 1998
   disc, 10,699,624 on the 1999 disc.
2. **The disc's own index.** The B-tree keys at the front of the data
   file (in the installed `ayph.98` for 1998) are exactly the first ids of
   the data pages: all 144,691 and 157,477 of them.
3. **Ground truth.** `Exports/YP9706` is a stack of printouts the owner
   made in 2009, "Copyright (C) 1997, American Business Information,
   Yellow Pages USA", 36,844 Seattle listings. They come from the 1998
   disc's own compile. Joined by phone, all 36,844 are on the disc, with
   the same name every time and the same ZIP. The SIC lists match exactly
   on all 36,364 printouts that show one. That last check matters most: a
   record holds a SIC *enum id* (314, 505), and only the printouts prove
   that id indexes the Sic table the way the decoder assumes.

The 1999 disc has no printouts. Its certainty rests on the same engine
family, its gates, and a cross-check: on Connecticut, 91% of its listings
are in PhoneDisc 1998 by phone, and their first SIC agrees 97.5% of the
time. Names agreed only 80% at first, which looked alarming. Split, the
company-named listings agree word for word 95% of the time. The other
tenth are named by a contact, "RICHARD A BERNSTEIN MD" against PhoneDisc's
"BERNSTEIN, RICHARD A MD": the same words in another order. The spec says
so in those words. It does not claim more.

The 1998 disc's SIC table is not on the CD at all. The installer copies
`ayph.98` to the hard disk from `_SETUP.1`. Rather than depend on `deark`,
the build carries `blast.ts`, a port of Mark Adler's PKWARE DCL "implode"
decoder, and a 70-line InstallShield 3 reader. Their output matches
`deark`'s extraction byte for byte.

## What the year is

One ruling was easy to get wrong. ABI sold `AY32738B` as Yellow Pages USA
**1998**, but its files are dated June 1997. The existing years are
editions: PhoneDisc 9801's data is dated August 1997 and it is "1998". So
AY32738B is 1998, and YPPAN98 (May 1998 data, sold as 1999) is a new year,
1999. That is a decision by convention, and the data does not settle it.
On Connecticut, AY32738B matches PhoneDisc 9702 on 98.7% of phones, a
little more than it matches 9801. Its listings are as much early 1997's as
1998's.

A state keeps one 1998 source. Where the PhoneDisc export lists it (22
states and DC, from 29,636 businesses in Delaware to 734,551 in New York),
the export stays. ABI fills the other 28. Merging two compilations of one
year through a deliberately strict join would have doubled every business
spelled two ways.

Downtown Atlanta on the 1998 map had no businesses this morning. Now it
does, and a card there reads "Listed 1995–2000" with no gap:

![Atlas on the 1998 map of downtown Atlanta: business squares and names around Peachtree Street, with Radio Shack's card open, listed 1995–2000.](assets/atlas-yellow-pages-engine/atlanta-1998.png)

## What did not get decoded

Being honest about the rest is part of the deliverable:

- **Business Credit Ratings 2002** is infoUSA's "PackFile v5". Its
  directory parses: 118 entries, property-list descriptors naming every
  field, and a `StatesByType` table with one column, "Businesses",
  12,494,531 rows. So the "businesses and residences" description is
  boilerplate. The engine sits in a Wise installer, recovered by scanning
  for raw deflate streams. Its 5,433 exported C++ symbols name the codec
  (`CIuBTreeCodec`, `CIuCompressLzw`, `CIuNybbleInt`, `CIuBlowFish`), but
  the expand side isn't exported. That is the next session's 2002.
- **16 Million Businesses 1996** is an older ABI engine. Its field
  decoder is a 19 KB 16-bit DLL that dispatches through a vtable. The
  record starts the same way, a LEB128 city id and then Akhiok's phone as
  24 bits, and then compressed text.
- **PhoneDisc `.DBS`**: the open routine and a record parser in
  `PDWIN.EXE` are located, and the record parser reads backwards from the
  end. The regional discs mix residential listings in, so that work can
  only be done on the business-only `BUSNLITE.DBS`. Now that ABI fills
  1998, it would add nothing to the map.

PhoneDisc's viewer does run in the wine-assembly runner, up to its licence
agreement:

![PhoneDisc's License Agreement dialog drawn by the wine-assembly runner, with "I accept the agreement" and "I don't accept the agreement" radio buttons and a disabled OK.](assets/atlas-yellow-pages-engine/phonedisc-licence.png)

## Lessons

- **Look for the definition file before the data.** The `.dbd` turned a
  325 MB guessing game into named byte ranges. Installers hide the
  interesting parts, so unpack them first.
- **Assertion strings are a map of a binary.** `DEDECODE.CPP` pointed
  straight at the decoder in a 1.3 MB DLL with no symbols.
- **One vendor, two builds, two formats.** Do not let the second disc
  inherit the first one's decoder because the files look alike. Gate on
  "every byte consumed", and the mismatch shows up at once.
- **Printouts are ground truth.** A 2009 stack of 80-column text was the
  only thing that could prove the SIC mapping. Keep the owner's odd
  artefacts.

## Two days later: the discs that stayed shut

A second round went back for the rest. It added no listings to the map,
and the reasons are worth keeping.

**16 Million Businesses (1996)** gave up its text first. Ghidra's
headless decompiler would not answer on this machine, but its plain
analysis would once the decompiler-based analyzers were switched off in a
pre-script. With the 16-bit NE relocations resolved, `ABPBFLD.DLL` read
like a textbook: `char_to_index`, `index_to_char`, `cum_freq`, a
`decode_symbol` with `Half = 0x8000` and `First_qtr = 0x4000`. It is
Witten, Neal and Cleary's arithmetic coder from the 1987 CACM paper, with
a static model of 258 frequencies (space 1,071, E 568, T 558…) sitting in
the code segment at `0x1A18`. Forty lines of Python later, record 0 read
`AKHIOK CITY COUNCIL`, and Connecticut matched the 1998 Yellow Pages by
phone 88% of the time.

And then it was not worth shipping. The records hold no house numbers
("W CONGRESS ST"). The SIC index on the disc is per-state counts for the
summary screen, not lists of records. 1996 needed headings, and this disc
cannot give them.

**Business Credit Ratings (2002)** got an emulator fix instead. Its viewer
died with `0xC06D007E`, the VC6 delay-load helper failing on
`LoadLibraryA("SHELL32.dll")`. The emulator served SHELL32 to static
imports but refused it to `LoadLibrary` when no file was installed. The
fork now gives SHELL32 and SHLWAPI the same "real file if present, builtin
otherwise" rule as ole32. That is one generic fix with a test that fails
without it. The viewer then opened the 600 MB pack. Its apparent crash
turned out to be the test runner closing the window on purpose.

Its records come apart in layers. `DATAR.dll`'s `CIuNybbleDelta` is front
coding over nybbles, and `CIuNybbleInt` is a seven-band variable-length
integer. Both now read cleanly: about 330 records of about 27 bytes in each
8 KiB block. Under those layers sits `CIuBTreeCodec`. Its writer builds
each record as a sort key, tokenized names, three bit fields and four
companion B-trees. That codec is where this round stopped. 2002 is still
the next session's.

One more lesson, about the rule itself: **filter before you look means
before `strings` too.** A quick `strings` over the first 512 bytes of the
Select Phone ISO's mixed databases, run while looking for a header,
printed a few listing fragments into the session. Nothing was saved. The
safe first read on that disc is its `PROCDDES.INI`.

## Same day, later: 2002, by asking the viewer

The second round ended at `CIuBTreeCodec`: a record's bits were readable,
their meaning was not. Reading the writer's side (`Compress*`) out of
r2ghidra's output went nowhere fast. The decompiler named every small
internal call after whichever exported setter shared its identical code, so
`DeCompressGeo` appeared to call `CIuSic::SetSicSize`. The way forward was
the one the coordinator had pushed for since the first round: make the
viewer decode records, and watch it do so.

### What stood between the viewer and a search

The viewer would not get past its own front door. One obstacle was the
runner's clock; the other three were real gaps in wine-assembly. None was
about this program, so each of those went to the fork as a generic commit.

- **Dialogs that never appeared.** MFC shows a modal dialog only when its
  queue goes idle. A 100 ms `WM_TIMER` was always due under the runner's
  batch-paced clock, so the queue never emptied. The runner's own
  `--real-ticks` was enough; no emulator change.
- **"You must view the ENTIRE Acknowledgement."** Typing YES and clicking
  OK failed: the licence box insisted the text had been scrolled to the
  end. Disassembly found `CIuLicenseEdit::OnVScroll` comparing
  `EM_GETFIRSTVISIBLELINE` with a threshold. Clicking the edit's scrollbar
  in the emulator scrolled the text internally and never sent
  `WM_VSCROLL`, so a subclass could not see it. The fork now routes arrow,
  page and thumb presses through `WM_VSCROLL` to the control's own window
  procedure (`9f3742d56`). After that the licence tab passed too.
- **A splash screen that trapped.** The next dialog called `DrawStateA`,
  which the emulator lacked entirely. It now draws text and icons
  (`f898a2e64`). Then came two advertising screens, a "Register Later",
  and the search form.

![Business Credit Ratings USA's "Please Read..." acknowledgement in the runner: the text box, the field for typing YES, and OK, Cancel and Print.](assets/atlas-yellow-pages-engine/cdusa-acknowledgement.png)

![The Business Credit Ratings USA 2.1 search form in the runner, maximized: a Company field holding SMITH, State, City, County and ZIP Code below it, and the GO button.](assets/atlas-yellow-pages-engine/cdusa-search.png)

`GO` is an owner-drawn button, and clicking it did nothing. Posting its
command id, 32815, ran the search: "Record 1 of 21595". A `--trace-at` on
`CIuRecordSpec::Set` dumped the engine's output for each record, 33
NUL-separated fields from name to phone. A second dump from the nybble
buffer in EBP gave the raw record beside it.

![The viewer's Matching Listings for SMITH, record 1 of 21,595: SMITH & ADAMSON, 5645 Waterbury Way #D201, Salt Lake City UT 84121, credit rating Satisfactory. This record was one of the first the trace captured.](assets/atlas-yellow-pages-engine/cdusa-matching-listings.png)

To get more than one page of records, the result list had to scroll. Its
scrollbar was created `WS_DISABLED`, and the app later called
`EnableScrollBar(SB_CTL, ESB_ENABLE_BOTH)`. USER enables the control
window on that call; the emulator did not. That was the third fix
(`0a2ef437c`).

### From pairs to a reader

With input and output side by side, the decompiled functions stopped being
guesswork. The tracer could also read the live codec object, which settled
every `if (flag)` in `DeCompress` (geography on, tokens off,
BusOnly on). The layout that came out is unusual. After the name, the rest
of a record is read from **both ends at once**. A bit stream runs forward:
24 fixed bits, then variable fields. A nybble stream runs backwards from
the last nybble. The engine checks that the two meet exactly. That check
became the reader's best test.

The tables behind the record were the larger job. The ZIP, city, state and
area-code tables are nybble element lists. The 'Size' in their property
lists turned out to count nybbles, not bytes. The SIC table is front-coded
like the B-tree. The street table is plain C strings, each after a byte of
default directions and a byte of default suffix. There was one false
start. An `LZW` class sat right there in `DATAR.dll`, and I spent a pass
implementing its LZMW variant before learning that no table here uses it.

The Python prototype matched the viewer on 181 traced records from the
first try, apart from two swapped buffer names and a default suffix (a
numbered street's is `ST`, which explained "2ND CT" against "2ND ST"). A
branch census over the whole disc showed which paths the SMITH search had
never touched: rural routes, highway contracts, city corrections and
records with no phone. A dozen more searches covered them, 205 records
in total, every field equal.

### The numbers that make it certain

The TypeScript port reads the disc in about 30 seconds:

- 12,494,531 records, the Name B-tree's own `Records`, with every block
  holding exactly the count its Name Index entry gives.
- Zero records fail the engine's consumption checks, and every table is
  read to its last nybble.
- Per-state counts equal the disc's StatesByType table in all 51.
- By phone, 62% of 1999's listings and 72% of 2000's are still there in
  2002. Where a phone matches, the ZIP agrees 93% and 95% of the time.

So the layer gains a seventh year. Placed on the 2000 street disc, 79.6%
of 2002's listings land on their house number and 0.6% find no place at
all. The rebuilt disc holds 28,141,426 entries, 4.4 million more than
before, in 725 MiB. The years mask appends a bit, so an installed v2 disc
reads exactly as before.

### Its own points, after all

That first 2002 build ignored the disc's coordinates and put every listing
through our own TIGER geocoder, like the ABI years. The owner ruled the
other way, as for Select Phone 2000: a directory that knows where a business
is should be believed.

The viewer was no help in saying how far to believe it. It shows a record's
coordinates, but no precision. The answer was in the record itself. A record
either carries a coordinate correction, a flag and two signed deltas off its
ZIP's point, or it does not. Measured on Connecticut against our own TIGER
interpolation:

- Corrected records lie a median 120 to 132 m from it, whether or not other
  records share their ZIP+4. Select Phone 2000's address points lie 138 m
  away by the same measure.
- Uncorrected records lie a median 4.2 km away. They sit at their ZIP's
  centre.

So a corrected record keeps its own point as an address point, and an
uncorrected one goes through TIGER as before. On Middlesex County the
disc's points lie a median 122 m from our interpolation (6,867 records,
90th percentile 753 m).

Nationally 91.7% of 2002's listings now sit at the disc's own points. With
TIGER placing the rest, 92.3% of the year lands at an address, 1.7% at a
street's middle, 5.7% at a ZIP's centre, and 0.4% finds no place. That is
up from 79.6% at an address when everything went through TIGER.

**Lesson: an oracle needs plumbing, and the plumbing belongs in the
emulator.** Each obstacle looked like this app's quirk. Each was a missing
piece of USER that any program could hit. Fixing those generically, rather
than poking the dialogs into submission, is also what made the run
repeatable: one script now logs in, searches and dumps records unattended.

## Later still: the ZIP+4 disc

PhoneDisc 1997 came with a seventh disc, `9DIGIT`: "9-DIGIT ZIP CODE
Directory", ABI's Mailer's+4 engine over the USPS ZIP+4 file of 1996. It
holds no listings, only address ranges. A ZIP+4 is usually one side of one
block, so a listing that knows its ZIP+4 knows roughly where it is, even when
the street maps cannot find its street. About a fifth of the ZIP-centre
fallbacks in Pro CD 1996 and PhoneDisc 1997–98 carry one, and so do Select
Phone 2000's ZIP-level points.

### A Win16 edit box that ate its own text

The engine is a 16-bit Windows program, `ZIP.EXE`, and the fork's runner
loads NE executables. It needed `CTL3D.DLL` from the disc's root and a
`MAILERS.INI` in the Windows directory, and then it opened. Typing an
address did not work. The state box kept only the last letter typed: "CT"
became "T".

The trace showed why. The app subclasses its edit boxes to upper-case what
is typed. On each `WM_CHAR` it reads the text, inserts the letter, sets the
text, then puts the caret back with `EM_SETSEL(1, 1)`. Win16 packs that
range as `MAKELPARAM(start, end)` in lParam. Win32 moved it to
wParam = start, lParam = end. The emulator renumbered the Win16 message to
its Win32 one, but it did not repack the range. So the edit saw start 0, end
0x00010001, clamped to the text's length. It selected everything, and the
next letter replaced it. The fix repacks the range wherever a Win16 task's
message reaches one of the emulator's own controls. It is in the fork as
generic Win16 behaviour, with no app named in code. After it, the program
answered "245 Dekoven Dr, Middletown" with 06457-3460, Middlesex County,
carrier route C004, and listed whole streets' ranges on request.

![The 9 Digit ZIP Code Directory in the runner: 245 Dekoven Dr, Middletown, CT typed in, with 06457 and the ZIP+4 add-on 3460 found, Middlesex County, area code 860, carrier route C004 and "Address Correct".](assets/atlas-yellow-pages-engine/zip-plus4-directory.png)

### Eight opcode groups

`NATIONAL.DAT` is 295 MB of what looked like noise: `c4 01 45 06 34 72 19`.
The ZIP table in `MP4.DAT` was easier: 26 bytes per ZIP at ZIP × 26, with an
offset into the street-name file and one into the data. The street-name
file is a dictionary per block, each name high-bit terminated with a 14-bit
id, then each street's offset into the data.

Two routes into the data met in the middle. The viewer listed whole streets
(Algonquin Road, Middlefield: six ranges, odd and even, 06455-1035 to -1066).
Lined up against the bytes, the first guesses fell out: `c4` adds to the
low number, `45` sets the high one from it, `34` means even, `72` adds to the
ZIP+4. The rest came from `MP4-16.DLL`. With its NE relocations resolved,
one function reads a byte, takes `byte & 0x70` and dispatches to eight
handlers. Bit 7 starts a record. The handlers say everything: the range in
an i8, i16, i32 or a front-coded string; the ZIP+4 as an absolute u16 or a
signed byte delta; parity, record type (street, highrise, firm, PO box,
rural route) and the directions. Every street starts from a default record
stored after its block's names.

The decoder matched the viewer on every range of eight streets, the PO
boxes, and Main Street's four directions. Pro CD 1996, the directory nearest
in time, settled the rest: of 147,065 Connecticut listings with a house
number and a ZIP+4, 98.5% fall in a range that this decode gives their
ZIP+4, on their street.

### What it moved, and what it could not

The rule is strict. Take the ranges of the listing's ZIP+4 that hold its
house number. If they all name one street, interpolate the number on that
street as the USPS spells it, and keep the point only if the street map
interpolates it. It moved 352,259 listings off their ZIP's centre:

| Year | Moved to ZIP+4 |
|---|---:|
| 1995 | 106,152 |
| 1996 | 22,121 |
| 1997 | 93,550 |
| 1998 | 53,407 |
| 1999 | 54,614 |
| 2000 | 22,285 |
| 2002 | 130 |

The 2000 row is Select Phone's own ZIP-level points. Where both kinds of
point exist, the new ones land where the directories' own address points
do: a median 80 m from Select Phone 2000's and 85 m from Credit Ratings
2002's. That is the accuracy of TIGER interpolation itself.

It moved far fewer than hoped. In Connecticut, the ZIP+4 named one street
for almost every 1996 listing left at a ZIP's centre. But that street, as
the USPS spells it, was usually not on the street map: not in the state at
all for 1,982 of them, elsewhere in the state for 1,461, and in the ZIP
with no matching range for 707. Only 69 interpolated. Pro CD already spelled
streets the USPS way. PhoneDisc's abbreviations are where it helped: 1,270
of 1998's Connecticut ZIP-centre listings moved.

The same rebuild gave Credit Ratings 2002's uncorrected records their disc's
ZIP point when the street maps find nothing. That leaves no 2002 listing
unplaced, down from 48,738.

**Lesson: a range is not a place.** The ZIP+4 file says which street and
which numbers. Only a street map can say where that is. So the ZIP+4 can
correct a listing's street, but it cannot place a street the map does not
have, and most of the listings it was meant to rescue are on exactly those
streets.

### 16 Million Businesses, again

The 1996 disc has no ZIP+4 to look up. Its city table gives a five-digit
ZIP (six characters, "06457 "; Canada's are "000000"), and its records
carry a city, a phone, a fax and the text, with every byte accounted for.
With no house numbers either, it cannot name a ZIP+4, so it still adds
nothing.
