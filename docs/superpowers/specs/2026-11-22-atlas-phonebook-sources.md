# Atlas Businesses: the phone-directory discs behind the text dumps

**Issues:** #2512, #2545
Status: survey and reader decisions for filling the Businesses layer's
missing years and regions from the original CD-ROMs on the owner's NAS
(`/Volumes/mediaz/Data/Phonebooks/Sources`). It follows
`2026-11-22-atlas-businesses-design.md`, whose binding rulings hold here:
business listings only; residential rows are never written anywhere; a
business at a home address is kept; licences do not matter; no logins.
Numbers marked *measured* come from runs on 2026-11-22.

## What ships

Three discs supply whole editions or fill gaps in state coverage:

| Disc | Edition | Data compiled | Records | Kept | Adds |
|---|---|---|---:|---:|---|
| Yellow Pages USA 1998 (`AY32738B`) | 1998 | June 1997 | 10,566,913 | 10,566,912 | 1998 in the 28 states the PhoneDisc 1998 export lacks (5,463,926 listings) |
| Yellow Pages USA 1999 (`YPPAN98`) | 1999 | May 1998 | 10,699,624 | 10,699,622 | a new listing year, every state and DC |
| Business Credit Ratings USA 2002 (`BrUsV21`) | 2002 | December 2001 | 12,494,531 | 12,494,531 | a new listing year, every state and DC (third round, below) |

The 1997 Healthcare and FAX97 discs supplement that year’s export with
207,581 US business listings on 179,880 additional phone numbers. The
fifth round below gives the record accounting and fax-matching results.

So 1998 now covers every state, 1999 has a directory of its own
instead of falling back to 1998 or 1997, and 2002 follows 2000.

### Ruling: the year is the edition's

The existing years are editions: PhoneDisc `9801` is "1998" though its
`NERDISC.DBS` is dated August 1997, and PhoneDisc `9702` is 1997. ABI sold
`AY32738B` as Yellow Pages USA **1998** (its data files are dated June 1997,
the same vintage as PhoneDisc 9801) and `YPPAN98` as Yellow Pages USA
**1999** (May 1998). So `AY32738B` is 1998 and `YPPAN98` is 1999. This is
a decision by convention (the existing years, and the discs' own titles),
not something the data proves: on Connecticut AY32738B agrees with
PhoneDisc 9702 on 98.7% of phones and with 9801 on 95.0%, so its listings
are as much early 1997's as 1998's.

### Ruling: one 1998 source per state

PhoneDisc 1998's text export covers 22 states and DC; Yellow Pages USA
1998 covers all 51. Joining two compilations of one year duplicates the
businesses whose two spellings differ (the join is strict by design), so a
state keeps one 1998 source: the export where it lists at least
`PD_COVERED_MIN` (1,000) businesses, ABI elsewhere. *Measured:* the export
lists 29,636 (DE) to 734,551 (NY) in its 23, and 1 (a stray Alabama row)
anywhere else.

## The ABI engine (Yellow Pages USA 1998 and 1999)

Both discs carry `B/<x>D`, `<x>E` and `<x>I` data files and an
InstallShield 3 `_SETUP.1`. Inside `_SETUP.1` are the viewer (`AYP.exe`),
the engine (`ENGSVR.DLL`) and a **database definition file**, `AYP98.dbd`,
an INI file naming the physical files, the byte ranges of the logical files
and the indexes. The 1998 disc also installs `ayph.98` (its H file: the
data index and the SIC table) from `_SETUP.1`. `blast.ts` (PKWARE DCL
implode, after blast.c) and `installshield.ts` read them; both are checked
byte for byte against `deark`'s extraction.

The record decoder was read out of `ENGSVR.DLL` with radare2's r2ghidra
decompiler. Its source-file assertions (`AWDECODE.CPP`, `DEDECODE.CPP`)
point at the routines: the 1999 build's record decoder is at
`0x0400134d`, the 1998 build's at `0x0400419f`. The format:

- **Logical files** (Word, City, Sic): a `u32` offset table, then strings
  whose last byte has its high bit set. The Word table is ordered by
  frequency (`ST`, `AVE`, `RD`, `#`, `&`, `W`, …).
- **City entries** are per place and ZIP: 1998 `ST AC(3) county(3)
  PLACE~ZIP coordinates`; 1999 `ST AC(3) county(3) ZIP lat(9) lon(9)
  county name(17) place(30) [MSA]`. A record's area code comes from here.
- **Data pages** are 2,048 bytes: `u32` id of the first record, `u16`
  header length h, then h − 6 record lengths; the last record runs to the
  page's end, padded with `0xFF`. Ids run 0, 1, 2, … over all pages.
- **Integers** are LEB128 (the engine's `0x040092a0`); text is LEB128
  word ids; a phone is a 24-bit integer (seven digits).
- **1998 records:** two counter bytes (unused), city id, a byte of word
  counts (company 0–7, street 0–7, house 0–1, unit 0–1), the word lists,
  phone, fax, then SIC entries (SIC id; a LEB128 flag word with "more" in
  0x80 and "franchise codes follow" in 0x100; franchise bytes).
- **1999 records:** city id; SIC entries (SIC id; a flag byte: more 0x80,
  franchise 0x40, contact block 0x10); a byte of word counts; a contact
  byte when flagged; the company, street, house and unit words; the
  contact's last and first names; ZIP+4; a flag byte; phone; fax and
  toll-free numbers when flagged. The engine reads a year byte and two
  coordinates for any database whose name is not `AYPD99`; on this disc no
  record has them (every record is consumed exactly without).
- A 1999 listing with no company words is named by its contact, as the
  engine itself names it ("first last"): a professional listed under a
  person's name. Otherwise the contact is never read out, and neither is a
  gender code.

`abi.ts` implements exactly this and refuses a disc that fails its gates.

### Certainty

- **Structure** (*measured*, full pass): every record of both discs is
  consumed exactly by its length byte, the last record of a page is
  followed only by `0xFF` padding, and ids are contiguous: 10,566,913
  records on 144,691 pages (1998), 10,699,624 on 157,477 pages (1999).
- **The disc's own index:** the data index's keys (8-digit record numbers,
  in D for 1999 and H for 1998) are exactly the first ids of the data
  pages, all 144,691 and 157,477 of them.
- **Malformed:** on the 1999 disc 2 records decode with bytes left over
  (both are SIC 10857 with franchise codes, then a street for a name); on
  the 1998 disc 1 record decodes exactly but has no name. All three are
  counted, by reason, and dropped.
- **AY32738B against `Exports/YP9706`** (the owner's printouts of
  Yellow Pages USA, "Copyright (C) 1997, American Business Information",
  Seattle): all 36,844 printed listings are on the disc by phone, with the
  same name (100%), ZIP (100%) and address (36,836; the other 8 are
  printouts cut at 30 columns). The SIC list matches exactly on all 36,364
  printouts that show one (480 lost their SIC lines to page breaks). This
  is the check that the SIC enum id indexes the Sic table, and that a
  6-digit code is its first six characters.
- **YPPAN98** has no same-year dump. Its engine build is the one the 1998
  disc was proved with, apart from the record layout, and its gates pass.
  Phone-joined to the text dumps on Connecticut (*measured*): 91.0% of its
  141,971 listings are in PhoneDisc 1998, with name 80.0%, ZIP 97.8%,
  street 92.3% and first SIC 97.5% equal; 86.9% are in Select Phone 2000
  (name 76.9%, ZIP 95.4%, SIC 94.6%). Split by kind (*measured*):
  the 119,690 company-named listings have the same name, word for word, as
  PhoneDisc 1998 for 95.2% of those found; the 22,281 named by their contact
  read "RICHARD A BERNSTEIN MD" where PhoneDisc reads "BERNSTEIN, RICHARD A
  MD", so they match as sets of words (90.2%), not in order. The ZIP+4 is
  PhoneDisc's for 92.7% of company-named and 88.1% of contact-named
  listings that have one there.
- AY32738B on Connecticut, for comparison: in PhoneDisc 1997 98.7%
  (name 90.6%, ZIP 99.2%, SIC 99.2%), PhoneDisc 1998 95.0%, Select Phone
  2000 80.3%.

## Sources not decoded

Each is left out; this says why and how far the work got.

| Source | Edition | What it would add | How far |
|---|---|---|---|
| "16 Million Businesses" (`16MBUS96`, `B/PHONE*.96`) | 1996 | SIC headings for 1996 (Pro CD has none); 11,367,936 records including Canada | Text decoded in the second round; it carries no SIC and no house numbers, so it is not shipped |
| PhoneDisc 1998 SE, WR, CN (`SERDISC/WRDISC/CRDISC.DBS`) | 1998 | nothing now: ABI 1998 fills these states | Not decoded |
| PhoneDisc `BUSNLITE.DBS` (1997 businesses) | 1997 | the development target for the `.DBS` format (business-only, and its export is ground truth) | Not decoded |
| Select Phone 2000 ISO | 2000 | possibly businesses the export lacks | Not opened (mixed residential); see the second round |

**16 Million Businesses 1996** is an earlier ABI engine (`ABPB.DBD`,
"American Business Phone Book, 11/95 update", inside `SETUP.Z`):
`FieldDecoder=abpbfld.dll`, a 19 KB 16-bit Windows DLL whose `DECODE`
export dispatches through a C++ vtable. `PHONED.96` starts with a table of
11,367,936 `u32` record offsets (the "Display" logical file, 0 to
45,471,744), then the records: a LEB128 city id, the phone as 24 bits
(Akhiok City Council's `0x7f98f5` = 836-2229, as on the 1999 disc), then
compressed text. The `.dbd` lists Canadian provinces and a Canada SIC
index, so the disc mixes in Canada. Next step: disassemble `DECODE`'s
target in 16-bit mode (r2 `-b 16`; Ghidra's headless analyzer hung on
this host) or run `ABPBENG.EXE` under a Win16-capable emulator, and check
against the 1996 Pro CD dump by phone.

**Business Credit Ratings USA 2002** was listed here after the first two
rounds; the third round decoded it (below).

**PhoneDisc `.DBS`** files begin with a title ("PhoneDisc Business Name &
Business Type Index", "PhoneDisc PowerFinder South 1998 Edition 1"), then
a name index whose keys are high-bit lowercase text, then compressed data
(entropy 7.96) from about 0x90000. The viewer is `PDWIN.EXE` (32-bit, with
"Export Listings", which is how the owner's 1997 and 1998 dumps were
made); its engine is inside it (`FILES001.Z` holds only system files).
r2ghidra shows the open routine (the one that reads a 14,000-byte header
and checks the version byte at 0x36 against 0x1a): a header flag at 0x37
(0x40 on `BUSNLITE.DBS`) picks the record decoders (0x427805 and
0x428d41, else 0x4285db and 0x428f21), and tables are loaded from the
offsets at 0x3a, 0x42 and 0x5e. 0x427805 parses a record from its end
backwards, looks names and cities up in those tables, and spells the state
from a 2-letter table indexed by a record byte. That is as far as it got:
it adds nothing to the map now that Yellow Pages USA fills 1998's other
states. The regional 1998 discs mix residential and business listings, so
any work on the format must be done on `BUSNLITE.DBS` (business-only, with
`PhoneDisc 1997 Businesses.txt` as its export) and must locate the
business flag before a regional record is looked at.

### The viewers as oracles (berrry-wine's runner)

Both remaining Win32 viewers were run headless under the berrry-wine
fork's Node runner (`node test/run.js`, fork `main` of 2026-11-22, no
emulator changes):

- **`PDWIN.EXE`** (PhoneDisc 1997 businesses), with `--vfs-include` for
  `MUSTREAD.2UZ`, `PHDUPDATE` and `PD.EXE` beside it, boots, reads its
  licence file and stops at its License Agreement dialog, drawn correctly
  (a `--png` of the screen). Driving it past the dialog to a search and
  its "Export Listings" (the route the owner's own dumps took) is the
  next step: an export from `BUSNLITE.DBS` can be compared with
  `PhoneDisc 1997 Businesses.txt` row for row.
- **`CDUSA.EXE`** (Business Credit Ratings 2002) needs its ten app-local
  DLLs passed with `--dll-seed` (the runner loads only registry-listed
  DLLs by itself). With them it loads all twelve modules, runs MFC's
  start-up and its own, and then refuses at its system-file check: after
  `GetFileVersionInfo` on the system DLLs it requires (comctl32 4.72,
  Roboex32 8.0) it shows "You will need to run the System Update Utility
  on the installation disk." Getting past that needs those system files
  in the guest's VFS, not an app patch.

**Healthcare (`HMYP786B`)** was subsequently decoded in the fifth round. It has an ABI `.dbd` (`HMD.DBD`, Word, City and
Sic tables like the 1998 disc) but its engine is inside `HMD.EXE`, and
neither later ENGSVR record layout fits it (*measured*: 6,318 of 20,001
records with the 1998 layout).

## Out of scope

`CAN97` (Canada), the residential "Homes" discs, and the Microsoft Streets
& Trips / MapPoint discs (not used at all). `9DIGIT` (ZIP+4), `STREETS`
(1996 street map) and `CENS786B` (census viewer) are not directories.
`Data/` on the NAS holds only `GIS`, `Phonebooks` and `Visible Human`.

## Second round (2026-11-24)

Order: Business Credit Ratings 2002, then 16 Million Businesses 1996, then
the Select Phone 2000 ISO. None of the three adds rows to the disc this
round; what each reached is below.

### Business Credit Ratings 2002: the viewer runs and opens the disc

Under berrry-wine's Node runner, `CDUSA.EXE` stopped first at its check
of system file versions. That was not an emulator gap: the check reads
`C:\WINDOWS\SYSTEM\msvcirt.dll`, `comctl32.dll` and `Roboex32.dll`, which
its installer copies there. Giving the guest those files fixes it: the VC6
redistributable's `comc95.dll` as `comctl32.dll`, and from the disc's own Wise
installer its `MSVCRT.DLL`, `MSVCIRT.DLL`, `MFC42.DLL` (6.1.8637 / 6.0.8665)
and `ROBOEX32` (a DLL, despite its `.EXE` name). The runner's
`--vfs-tree` puts them in a `WINDOWS/SYSTEM` tree.

Past that it died with exception `0xC06D007E`: the VC6 delay-load helper
calls `LoadLibraryA("SHELL32.dll")`, and with no SHELL32 file the emulator
refused, although static imports of the same DLL fall through to its
builtin handlers. That was an emulator bug. It is fixed in the fork
(`codebutler/berrry-wine` `51b8cc3e2`, "LoadLibrary: SHELL32 and SHLWAPI
fall back to their builtin modules"). The fix gives both DLLs the same
"real file if installed, builtin module otherwise" policy that ole32 and
comctl32 have, and the policy test covers it.

With the fix, the viewer draws its main window (File / Tools / Search /
Options / Internet Links / Help, status bar). It finds `BrUsV21.iu`
through its own `C:\*.iu*` scan once the file is in the guest's
`C:\` (`--vfs-include`). It reads the pack's 512-byte header and its
0x23BA-byte directory, and the main window idles with the database open.
A trace first looked like a crash: a call through a null vtable slot in MFC
(`mfc42+0x6c372b9f`, `call [edx+0x14]`, EIP 0). That happened during
shutdown, which the runner itself starts. Without `--no-close` it injects
`WM_CLOSE` once the first window is shown. The frame is destroyed and its
object freed (`HeapFree` of `0x01e7cc44`). Then a `WM_NOTIFY` from the
child with control id `0xEF00` (MFC's first pane, the view) reaches the
freed `CWnd`. That is a shutdown-ordering problem, possibly MFC's own, and
it does not block use of the viewer. Driving its search window to show
records (`--control-stdin`) is the oracle route that is still open.

The pack's own layout is decoded down to its records. The `Name` B-tree's
descriptor (a property list in the pack) gives
`BlockSize` 8192, `MinimumRecordSize` 1, `Records` 12,494,531, `Blocks`
38,230, `GeoBits` 16, `FixedBits` 24, `SicBits` 14, `PhoneCount` 1 and
`BusOnly` true. Name Data is 38,230 blocks of 8 KiB. `DATAR.dll`'s
`CIuNybbleDelta::Reset`/`Goto` read each block as a front-coded nybble
stream (low nybble first): the first record is `GetUIntCompressed` + 1
nybbles. Each later one is `new = GetUIntCompressed + 1` and
`keep = GetUIntCompressed`, then the record is the previous record's first
`keep` nybbles plus `new` more. `CIuNybbleInt` writes an unsigned value as
one nybble below 8, then `8|bit` + 1 nybble below 0x28, `10|bit` + 2 below
0x228, `0xC` + 3, `0xD` + 4, `0xE` + 6 and `0xF` + 8 nybbles (low first),
each band offset by its base. Parsed this way, blocks 1 and 1,000 hold 329
and 340 records of 44 to 73 nybbles and end within two nybbles of the block
(the rest is padding). Block 0 ends with a final entry that would run past
the block, so the end-of-block rule is not yet exact. What is not read
is the record itself: `CIuBTreeCodec` packs the name through its tokenizers
and the fixed, geography, phone and SIC fields as bit fields. The address,
phone, ZIP+4 and franchise B-trees each have a pointer file of 37,494,784
bytes (about 3 bytes for each of the 12,494,531 records) that ties them to it. The
`CIuBTreeCodec::Compress*` exports (`CompressKey`, `CompressPhone`,
`CompressGeo`, `CompressAddress`, `CompressTokens`, …) describe that
layout from the writer's side and are the next thing to read.

### 16 Million Businesses 1996: text decoded, not shipped

Ghidra's headless analyzer works on this host only with its decompiler
analyzers off (`setAnalysisOption` in a pre-script: "Decompiler Switch
Analysis" and "Decompiler Parameter ID" false). The native decompiler
process never answers. With that, `ABPBFLD.DLL`'s 16-bit code
disassembles with its NE relocations resolved. Its field decoder is
**Witten, Neal and Cleary's arithmetic coder** (CACM 1987), with 16-bit
code values, bits read least significant first, and a static order-0 model:

- `FUN_1000_0000` builds `char_to_index`, `index_to_char` and `cum_freq`
  from a frequency table at `CS:0x1A18`. That table is 258 words, totalling
  8,945; space 1,071, E 568, T 558, …, end-of-text 237, NUL 236.
- `FUN_1000_00dc` is `decode_symbol`: Half 0x8000, First quarter 0x4000,
  Third quarter 0xC000.
- A record (from the `u32` offset table at the head of `PHONED.96`: 11,367,936
  offsets, data from 45,471,744) is a LEB128 city id, the phone as 24 bits,
  the fax as LEB128, then the arithmetic-coded text "name NUL street NUL
  NUL", ended by the end symbol.
- City entries (`PHONEE.96`, 0 to 225,280) are `count(8) ZIP(6) ST AC(3)
  PLACE`. The disc includes Canada. Of the 11,367,936 offsets, 477 are
  `0xFFFFFFFF` table fill; 10,206,954 records are US (three text fields)
  and 1,160,505 Canadian (a fourth field).

*Measured* on Connecticut (141,973 records):
- Against Yellow Pages USA 1998, 88.4% are found by phone. Of those, names
  are equal 76.2%, streets end the same 83.1%, ZIP 97.8%.
- Against Pro CD 1996, 92.9% are found by phone and the ZIP matches 89.2%.
  Pro CD's own names often differ ("Abington Cong Church").

The decode is right. It is still left out, because it would not give 1996
what it was wanted for:

- The records carry **no house numbers** (the street is "W CONGRESS ST").
- A full pass accounts for every byte. Each record's text ends with the
  end symbol, and the coder reads at most its usual two bytes past the
  record. Where more bytes are left (1 record in 7 sampled, 18,035 of
  them), the record is the last on a 2,048-byte page and the rest is
  `0xFF` fill (all 18,035). There is no hidden field.
- They carry **no SIC**. The third text field is empty in all 10,206,954
  US records.
- The `SIC:US` index on `PHONES1.96` holds per-state counts for the
  summary screen ("these are used for SIC summaries screen", the `.dbd`
  says), not record lists.

So 1996 would gain a second, weaker directory and no headings. Leaving it
out is a judgement call; it can be added if the owner wants the extra rows.

### Select Phone 2000 ISO: not decoded

What was read: the file list, `CONTENTS.INI`, `SETUP.INI` and
`MOREINFO.TXT`. Before that, `strings` was run over the first 512 bytes of
four `.MST` files (GRTLAKES, MIDATBUS, SOUTH, 800LIST) to look for a
header. That was a mistake under the business-only rule: those files mix
residential listings, and a few listing fragments (street names, phone
fragments) printed into the session transcript. Nothing was written to
disk, a log, a fixture or a commit, and the files were not read again.
`SELPHONE/PROWIN/PROCDDES.INI` is metadata and is the safe first read for
anyone who returns to this disc.


Its seven regional `.MST` databases (plus `800LIST`) mix residential and
business listings ("millions of business and residential listings",
`MOREINFO.TXT`). The engine is ProCD's (`SELPHONE/PROWIN`). The owner's
export already holds 11,308,696 business rows nationally, which is the
size of the national business directory of the time. Reading the ISO
would mean decoding the business flag of a mixed format first. It is not
attempted, because there is no evidence it holds businesses the export
lacks.

## Third round (2026-11-24): Business Credit Ratings 2002 decoded

The viewer was used as the oracle and the codec was then read out of the
engine and written as a static reader, `scripts/atlas/businesses/brus.ts`,
which adds the 2002 listing year.

### The oracle

`CDUSA.EXE` runs in the berrry-wine runner as in the second round, now
past its start-up dialogs and into a search. Three emulator gaps stood in
the way, each generic and each fixed in the fork (`codebutler/berrry-wine`
`main`):

- `9f3742d56` EDIT: a press on a multiline edit's own scrollbar scrolled
  inside the control and never sent `WM_VSCROLL`, so a subclass (the
  licence box that wants its text scrolled to the end before OK) never saw
  it. Arrow, page and thumb presses now go through `WM_VSCROLL` to the
  control's window procedure, and the edit handles `WM_VSCROLL`.
- `f898a2e64` USER: `DrawStateA` was missing (the first call trapped). Text,
  prefix text and icons are drawn; bitmaps and complex images return FALSE
  and the disabled look is not drawn yet.
- `0a2ef437c` `EnableScrollBar(SB_CTL, ESB_ENABLE_BOTH)` now enables the
  scroll bar control window, as USER does; the result list's scroll bar was
  created disabled and stayed so.

Driven by `--control-stdin` (`--real-ticks`, so MFC's modal loops reach
idle), the viewer accepts the acknowledgement and licence, skips
registration, takes a company name and runs the search (`GO` is its
command 32815). A `--trace-at` on `CIuRecordSpec::Set(const BYTE*, int)`
(ENGINER `0x190af460`) with `--trace-at-mem` dumps, for every record the
viewer shows, the engine's decoded fields (33 NUL-separated strings: name,
ZIP+4, city, state, state FIPS and name, MSA, county, coordinates, median
home value and income, the address parts and line, credit rating, SICs and
headings, franchise, sales and employee codes, phone) and, from the
`CIuNybbleBuffer` in EBP, the record's raw nybbles. 205 distinct records
were captured, from searches chosen to reach every decoding branch (all
but five of the eleven one-nybble common streets, which differ from the
others only in their table index).

### The format

Read from `ENGINER.dll` and `DATAR.dll` with r2:

- The Name B-tree's records are a key, the business name in the
  `nsBusinessName` nybble codec, then one region read two ways: a bit
  stream from its front (LSB first; the codec's `FixedBits` = 24 fixed
  bits, then variable bit fields) and a nybble stream from its back. The
  engine rejects a record unless the fixed bits are exactly 24 and
  ceil(variable bits / 4) + backward nybbles fill the region exactly.
- Field order, with this disc's codec settings (read from the live
  `CIuBTreeCodec`): the ZIP index (16 bits) into the ZIP table, then an
  optional city correction and an optional coordinate correction (signed
  compressed integers, coordinates shifted by `LatLongPrecision` 3), the
  ZIP+4 (15 bits); the address: a 2-bit selector picks one of 11 common
  street names (a nybble), RR, HC, PO BOX, a literal street, a street-table
  index (3 or 4 nybbles, 69,643 names, each with default directions and
  suffix) or a numbered street (1 or 2 nybbles plus its ordinal), then the
  house number, the unit, the suffix (from 29) and the directions; the two
  no-solicitation bits; the credit rating nybble; the SICs (a compressed
  count, then per SIC a 14-bit index into the SIC table, a franchise flag
  with its codes, a 3-bit ad size and a years-in-database nybble); and the
  phone: raw (9 nybbles), area code from the ZIP plus 7 digits (6), or one
  of the ZIP's exchanges plus 4 digits (4 nybbles).
- The geography tables are nybble-coded element lists (`Size` in the
  property list is in nybbles): a ZIP is its code and 13 compressed values
  (coordinates and their range, home value, income, MSA, area code,
  county, city and state indexes, each + 1) and its exchanges; a city is
  its state code and name ("MAAGAWAM"), a number and a range list; states
  and area codes are a code, a name and a range list. The SIC table is
  front-coded nybble records whose first string is the 6-digit code. The
  address table is plain: the 29 suffixes, then the street names, each
  after a byte of default directions and a byte of default suffix.
- The string codecs' tables (characters and tokens of `nsBusinessName`,
  `nsAlpha` and `nsNumeric`) are in `DATAR.dll`; the reader carries them
  as `data/brus-codecs.json`.

### Certainty

- Every one of the 205 traced records decodes to the viewer's own name,
  ZIP+4, city, state, address line, phone, SICs, latitude and longitude.
- A full pass reads **12,494,531** records, the Name B-tree's `Records`.
  Each Name Data block holds exactly the records its Name Index entry
  says, every record passes the engine's two consumption checks, and every
  table is consumed to its last nybble. No record is malformed.
- Per state the counts equal the disc's own StatesByType table, all 51.
- Phones (*measured*): of the 10,699,622 Yellow Pages USA 1999 listings
  with a phone, 6,646,274 (62.1%) are in 2002 under the same state, with
  the same ZIP for 93.2% of them and a shared name word for 85.0%. Of
  Select Phone 2000's 11,308,696, 8,204,182 (72.5%) are, with the same ZIP
  for 95.1% and a shared name word for 87.3%.

The disc carries its own coordinates: an address-level point for 91.7% of
records, the ZIP's centre for the rest. A record has one when it carries a
coordinate correction (a flag, then signed latitude and longitude deltas,
each shifted by the Name B-tree's `LatLongPrecision` of 3, applied to its
ZIP's point). The viewer shows no precision of its own, so what the flag
means was *measured* on Connecticut against our TIGER interpolation (the
2000 street disc):

- Corrected records lie a median 120–132 m from it, whether or not other
  records share their ZIP+4 (179 m for those with no ZIP+4). Select Phone
  2000's address points lie 138 m from it.
- Uncorrected records lie a median 4.2 km from it: they sit at the ZIP's
  centre.

Following the owner's ruling for Select Phone 2000, a corrected record keeps
its own point as an address point; an uncorrected one is placed like the
ABI years, on the nearest TIGER street discs (2000's, then 1999's). On
Middlesex County the disc's address points lie a median 122 m from our
TIGER interpolation (25th percentile 35 m, 75th 328 m, 90th 753 m; 6,867
records).


## Fourth round (2026-11-25): the 1996 ZIP+4 file

### 9-DIGIT ZIP Code Directory (PhoneDisc 1997, `9DIGIT`)

The disc is American Business Information's Mailer's+4 engine (`ZIP.EXE`,
`MP4-16.DLL`, 16-bit Windows) over the USPS ZIP+4 file of 1996:
`MP4.DAT` (6 MB), `NATIONAL.STR` (52 MB of street names) and
`NATIONAL.DAT` (295 MB of ranges). It holds no listings. Firm records name
a firm at an address, and the reader does not keep those names.

**The oracle.** `ZIP.EXE` runs in the fork's runner. It needs `CTL3D.DLL`
from the disc's root as a Win16 library and `MAILERS.INI` in the Windows
directory. Typing into it needed one emulator fix (codebutler/berrry-wine
`55bc33e3d`): Win16's `EM_SETSEL` packs its range as
`MAKELPARAM(start, end)`, and the runner renumbered the message without
repacking it. The app's upper-casing edits select everything after each
keystroke, so each letter replaced the last. With that fixed, it answers
an address with its ZIP+4, and "Find ZIP+4 for a Street" lists a street's
ranges (`dump-listbox` reads them).

**The format** (`scripts/atlas/businesses/ninedigit.ts`, read out of
`MP4-16.DLL`'s third segment with its NE relocations resolved):

- `MP4.DAT` starts with 100,000 26-byte ZIP records, ZIP n at n × 26. Bytes
  10 and 14 are u32 offsets into the two national files. Neighbouring ZIPs
  may share a block, and a record's own ZIP is in the stream.
- A `NATIONAL.STR` block: 37 u32 first-character offsets, then the street
  names. Each name is high-bit terminated and followed by a 14-bit id
  (7 bits, then 8). Then one u32 offset per street plus one, a length byte,
  and the block's default record. An unnamed street is its id alone.
- A `NATIONAL.DAT` block holds each street's records in turn, each street
  starting from the default record. A record begins at a byte with bit 7
  set. Each byte is an operation whose group is `byte & 0x70`:
  - 0x00: miscellaneous fields (ZIP, suffix, unit designator, firm name,
    carrier route, directions, end).
  - 0x10: carrier route.
  - 0x20: record type (0 firm, 1 general delivery, 2 highrise, 4 PO box,
    5 rural route, 6 street, 7 alias).
  - 0x30: parity of the primary and unit ranges.
  - 0x40 and 0x50: the primary and unit ranges, as i8/i16/i32 deltas or
    front-coded strings.
  - 0x60: the ZIP+4 as a u16.
  - 0x70: signed byte deltas to the ZIP+4, the ranges and the ZIP.
- The suffix codes (1 to 205, ALY to XING) are a table in the DLL's data
  segment. Directions are 1–8 = N, S, E, W, NW, NE, SW, SE.

**Certainty.**

- The viewer: every range it listed for eight Middlefield streets (Algonquin,
  Bittersweet, Burt, Cherry Hill, Chipeway, Hubbard, Kickapoo, Laurel
  Brook) and Middle Haddam's PO boxes decodes the same. So do the ZIP+4 it
  gave 245 DeKoven Drive and the predirections of Middletown's four Main
  Streets.
- A full pass decodes all 42,116 ZIP blocks with no failure: 33,362,026
  records, 30.4 million with a numeric street, highrise or firm range.
- Against Pro CD 1996, the nearest directory in time (Connecticut): of
  147,065 listings with a house number and a ZIP+4, 144,870 (98.5%) fall in
  a range this decode gives their ZIP+4, on their street. Another 1,329
  (0.9%) are on the street but outside every range, and 866 (0.6%) are on
  another street. D.C.'s quadrants in the same listings fixed the diagonal
  directions.

**Placing by ZIP+4 (geo.ts).** A listing that would otherwise go to its
ZIP's centre, or find no place, is tried by ZIP+4 when it carries one and a
house number. So is a Select Phone 2000 listing whose own point is
ZIP-level. The ranges of its ZIP+4 that hold its number must all be on one
street. The number is then interpolated on that street as the USPS spells
it, and only an interpolated answer is kept, as precision 3, "zip4". The
code was added after "zip" so older discs keep their meaning; it ranks
between street and ZIP.

- *Control* (Connecticut): on listings TIGER already places by address, the
  same method gives the same point (median 0 m). On Select Phone 2000's
  address points it lies a median 80 m away (90th percentile 419 m); on
  Credit Ratings 2002's, 85 m (441 m). That is the accuracy of TIGER
  interpolation itself. The ZIP+4's street differs from the listing's for
  2–5%, and those lie no farther (86 m, 91 m), so they are spelling, not
  reassigned ZIP+4s.
- *Why the yield is small* (Connecticut ZIP-level rows with a ZIP+4 and a
  number). The ZIP+4 names one street for nearly all of them. That street,
  as the USPS spells it, is usually missing from the TIGER street map:
  - 1996: 1,982 are not in the state's index at all, 1,461 are in it but
    not in that ZIP or town, and 707 are in that ZIP but match no range;
    69 interpolate.
  - 1998: 1,857, 1,069 and 500 respectively; 1,270 interpolate.

  Pro CD already spells the USPS way, so ZIP+4 gains it little. PhoneDisc's
  abbreviations ("W CHGO AVE") are where it helps.

Moved to ZIP+4 nationally: 1995 106,152; 1996 22,121; 1997 93,550; 1998
53,407; 1999 54,614; 2000 22,285 (Select Phone's ZIP-level points);
2002 130. Total 352,259.

**Credit Ratings 2002's ZIP points.** An uncorrected record now also carries
the disc's ZIP point in the spill. TIGER still places it first, and the
disc's point is used only when TIGER finds nothing: 48,738 listings, which
were unmatched in v4.

### 16 Million Businesses 1996, again

Its records carry no ZIP+4. The city table (`PHONEE.96`) gives each city a
six-character ZIP field: a five-digit ZIP and a blank (49,852 entries) or
"000000" for Canada (6,013). The records hold a city id, the phone, the fax and the text, with
every byte accounted for. With no house numbers either, the disc cannot
name a ZIP+4, so it still adds nothing.

## Fifth round — Healthcare and FAX97 (1997 editions)

Both discs ship Win16 viewers with CodeView NB09 symbols in the executable
inside `SETUP.Z`. The segment map locates `Decoder::process` at file offset
0x408a8 in HMD.EXE and 0x4d1c2 in FAX.EXE. Both call
`Decoder::decodeNameAddress` (0x40e22 and 0x4d3a2 respectively).
Neither record starts with the 1998 counter bytes. Each starts with a LEB128
city ID and a count byte. Its low nibble counts company words and its high
nibble counts full-address words. Both lists use LEB128 word IDs.
City strings are state/province (2), area code (3), county (3), place (16)
and ZIP (5). FAX97 also reads a NUL-terminated postal-code string after the
word lists. Canadian records use it with a zero ZIP. Each phone is a
little-endian 24-bit local number followed by a LEB128 local fax number.

Healthcare ends with one or more LEB128 SIC ID and flag pairs. Flag 0x80
continues the SIC list and flag 0x100 introduces a franchise byte chain,
with bit 7 set on all but its last byte. The viewer displays up to four
franchise slots. Some on-disc chains extend further. FAX97 ends at the fax
number. Its DBD defines a SIC counts index for summaries.

The record lengths between offset 6 and the first record on each 2,048-byte
page are LEB128 values. Twenty-four Healthcare pages need a two-byte
length. Every page starts at the next expected record ID, and the first IDs
match the keys in each disc's data index.

| Full-disc result | Healthcare | FAX97 |
|---|---:|---:|
| Indexed data pages | 18,034 | 26,958 |
| Records | 1,370,986 | 2,243,218 |
| Excluded for a malformed SIC/franchise tail | 3 | 0 |
| Structurally valid records without a name | 0 | 3 |
| Named records in the 50 states and DC | 1,370,983 | 2,101,880 |
| Distinct phones in those records | 899,094 | 1,724,494 |
| Phones in the 1997 business export | 850,231 | 1,585,537 |
| Phones absent from the export | 48,863 | 138,957 |

Healthcare record 3,977 has bytes left after the final SIC. Records 290,938
and 733,441 end during a franchise chain. The reader drops all three.
FAX97 includes 141,336 records outside the 50 states and DC, one of them
nameless. The other two nameless records are US listings.

The comparison uses ten-digit voice numbers. The export has 9,591,466
distinct numbers. The additions in the table are measured against the
export independently, so the two counts can overlap. For a phone added by
both discs, the build prefers Healthcare, which supplies SIC headings.
For an existing listing it accepts a fax only when the phone, name, ZIP
and nonempty address match and the matching sources agree on the fax.
Fax numbers on the card identify their 1997 edition.

The national 1997 ingest retains all 10,793,113 export rows and appends
207,581 rows on 179,880 distinct additional phones. The two supplements
share 7,940 of those phones. At this stage 1,350,354 export rows and
153,958 added rows carry a fax. These counts precede geocoding and the
join across listing years.
