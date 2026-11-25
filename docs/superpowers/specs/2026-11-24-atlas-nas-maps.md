# Atlas: two map sources on the NAS

Status: findings (2026-11-24). Two sources on the owner's NAS were examined
as candidate Atlas editions. **Neither becomes an edition.** This document
records what each one is, how that was established, and what could still be
done with them.

| Source | What it is | Verdict |
|---|---|---|
| `Data/GIS/shapefiles/` (and `shapefiles.zip`) | A 2009 ArcGIS conversion of two 1980 GBF/DIME files, Minneapolis–St. Paul (DS0158) and Seattle–Everett (DS0234) | Duplicates the 1980 edition. Stopped. |
| `Phonebooks/Sources/PhoneDisc 1997 2nd Edition/STREETS.iso` | ABI's *Business America on CD-ROM 1996* map disc: Strategic Mapping Atlas*GIS layers (major roads, parks, water) and a TIGER 94 street geocoder | Decoded; the roads are c. 1990–92, not 1996, and not routable. No edition. |

## 1. `shapefiles/`: the 1980 DIME files again

**What it is.**
- Two ArcInfo coverages (`msp/arc`, `sea/arc`, with `info/` tables), each also exported to a shapefile (`msp_arc.shp`, `sea_arc.shp`, plus `*_tic`).
- The ArcCatalog metadata (`*.shp.xml`, 2009-11-25, ArcGIS 9.3.1, host `SHERMANPC19`) records the lineage `CopyFeatures C:\Temp\dime\msp\arc …`.
- `sea_arc.sql` is a PostGIS dump of the same lines into a table named `seattle1980`, SRID 4326.
- The shapefiles' DBFs carry only `ID`, `FROMNODE`, `TONODE`, `LEFTPOLYG` and `RIGHTPOLY`.

**How it was identified.**
- The INFO table's item list (`info/arc0000.nit`) is the GBF/DIME record layout: `PRE_DIR`, `STREET_NAME`, `L-F-ADD`, `L-TRACT_BASIC`, `F-NODE`, `L-BLOCK` and so on.
- `info/arc0000.dat`'s rows are the DIME records themselves. They hold the same `CODING LIMIT` lines and the same coordinates as ICPSR 8378 DS0158 (`45.2199 / 93.3372…` in both).

**Counts.**

| | Shapefile arcs | ICPSR lines | Streets on `atlas-1980` |
|---|---|---|---|
| Minneapolis–St. Paul (DS0158) | 88,991 | 100,663 | 87,622 |
| Seattle–Everett (DS0234) | 75,092 | 75,504 | 67,635 |

Both files are already on the 1980 disc. Its build record (`atlas-builds/dime/atlas-1980-v2.iso.json`) lists DS0158 and DS0234 by name, with their sha256s and street counts. The shapefiles add nothing: no other year, no attributes the ICPSR files lack, and a lossy copy of the geometry (no address fields in the DBF).

## 2. `STREETS.iso`: ABI / Strategic Mapping, 1996

### The disc

- The ISO 9660 header reads:
  - volume `STREETS`;
  - publisher `AMERICAN BUSINESS INFORMATION`;
  - application `BUSINESS AMERICA ON CD-ROM 1996`;
  - mastered 1996-08-21.
- It is the map companion to ABI's business directory, which also ships as the PhoneDisc 1997 discs.
- The viewer is Strategic Mapping's Atlas*GIS engine (`AGIS.DLL`, `STREETS.EXE`).

| Files | What they are |
|---|---|
| `US_INTR.*` | "Interstates" line layer, 12,610 records |
| `US_HWYS.*` | "Highways" line layer, 55,953 records |
| `USA_CR.*` | "SecRoads" line layer (state and county routes), 146,203 records |
| `HIWAY.*` | A small-scale Interstate layer with label points |
| `US_PARKS.*` | National parks, forests and refuges, 232 regions |
| `PARKS.*` | Local and state parks, 9,840 regions |
| `HYD.*` | Water polygons, 95,740 regions |
| `STATE.*`, `COUNTY.*`, `MINPLA.*`, `TOPPLA.*`, `TOP100.*` | Boundaries and places |
| `<fips>.GHP` + `USA.GHX` | Street geocoder, 50 states and DC (51 files), 439 MB (see § 2.6) |
| `SMID.97`, `SMII.97`, `SMIE.97_` | ABI's business database |

### 2.1 The Atlas*GIS layer format, decoded

The files ending `_` are MS-COMPRESS (SZDD: an 8-byte magic, LZSS with a 4 KB window initialised to spaces, and the original final character of the name stored in byte 9).

**Each layer has four files.**
- `.AGF`: geometry and a string heap.
- `.AIF`: one fixed record per feature.
- `.AGX`: an R-tree spatial index.
- `.AWX`: B-trees on `_ID`, `_NAME`, `_NAME2` and `_SDX`.

**The `.AGF` file.**
- It opens with `\r\nATLAS*GIS\r\nCopyright (C) 1990, 1992\r\nStrategic Mapping, Inc. …\x1a`.
- The record count is a u32 at `0xb2`. This was checked equal to the `.AIF` count in every layer.
- The coordinate system is named in the header: `NAD-27 Latitude/Longitude, Scalars in Degrees of Latitude`, ellipsoid `CLRK66`.

**The `.AIF` file.** It is a 0xfe-byte header, then 73-byte little-endian records:

| Offset | Size | Field |
|---|---|---|
| 0 | u16 | soundex of the name (`_SDX`) |
| 2 | u32 | `.AGF` offset of the name |
| 6 | u16 | name length (NUL included); `_NAME` and `_NAME2` are packed as `NAME\x04NAME2` (`Kansas\x04KS`) |
| 8 | u32 | `.AGF` offset of the geometry, or 0 when the geometry is inline (below) |
| 12 | u16 | geometry length in bytes |
| 14 | 17 bytes | `_ID`, NUL-padded |
| 31 | i32 × 2 | `_CENTX`, `_CENTY` (µdeg) |
| 39 | f32 | `_AREA` (`0x7b4097ce` for lines: none) |
| 43 | f32 | `_LENGTH` (miles) |
| 47 | i32 × 4 | bounding box: xmin, ymin, xmax, ymax (µdeg) |
| 63 | u16 | flags |
| 65 | i32 × 2 | a point (the centroid for an inline line) |

**Geometry in `.AGF`.**
- The layout is `u32 nparts`, then `u32 npts` and `npts × (i32 lon, i32 lat)` in µdeg.
- Every part after the first is preceded by a u32 flag word. Only the region layers have more than one part.
- For each of the 123,903 explicit line records, the parsed length equals the `.AIF` length and the vertices' extent equals the `.AIF` bounding box. There are no exceptions.

**Inline two-vertex lines.**
- These are 92,931 records across the three road layers with geometry offset 0.
- Flags `0x04` mark them. The endpoints are bounding-box corners.
- Bit `0x08` means the line starts at xmax, and bit `0x10` means it starts at ymax. So the line runs on the anti-diagonal exactly when the two bits differ.
- The rule was read from topology: in each flag class, every non-tied line meets the network on the predicted diagonal and none on the other. After every line was placed, 1 of 146,203 records in `USA_CR` met the network better on the other diagonal, and none did in the other two layers.
- An independent check against TIGER 1999 vertices by flag class was not run (no edition was built).

**Record IDs.**
- They name the compiler, not TIGER: `TGR5875861`, `SKIMMICH13643`, `SBW9824199`, `GUIDO…`, `0_TGR…`, and `DYNA…` in the water layer.
- The `TGR` numbers are sequential across states (5,876,762 to 5,914,393 in Connecticut alone). They are not TLIDs: none of Connecticut's 598 matches a TIGER 1999 TLID.

### 2.2 Datum: NAD27, measured

- 5,634 vertices of the three road layers in Connecticut were compared with the vertices of TIGER/Line 1999's A-class chains there (NAD83).
- Raw, the median distance is about 39 m and no vertex lands on a TIGER vertex.
- Shifted NAD27 → NAD83 through NADCON (`scripts/atlas/tiger/datum.ts`), the median is 0.1 m and 82–87% of vertices land within 0.2 m of a TIGER vertex:

| Layer | Vertices | Raw median / p90 | Shifted median / p90 | Shifted exact (< 0.2 m) |
|---|---|---|---|---|
| Interstates | 593 | 39.4 / 85.4 m | 0.1 / 98.1 m | 484 |
| Highways | 744 | 38.1 / 136.9 m | 0.1 / 137.7 m | 613 |
| SecRoads | 4,297 | 38.9 / 45.3 m | 0.1 / 35.2 m | 3,732 |

So the layers are NAD27 and drawn on TIGER's own geometry. Hawaii (1,266 vertices, outside the CONUS grid; probably Old Hawaiian, as DIME's Honolulu was) and Alaska were not measured.

### 2.3 The roads are c. 1990–92, not 1996

The disc was mastered in August 1996. The geocoder beside the layers says it was built from `TIGER 94`. The road layers themselves were dated against FHWA's NHPN 1995 (NTAD 1996) and 1997 (both already in Atlas), the same reference Atlas's NHPN editions use.

**What NHPN 1995 has that the disc lacks.**
- The method: NHPN 1995's open Interstate-signed links were sampled every kilometre, and each sample was measured to the nearest NADCON-shifted line of the disc.
- 956 of 72,686 km (1.3%) lie more than 1 km from any `US_INTR` line.
- Against all three layers together the figure is 325 km (0.45%). Here a parallel surface road can fall inside the 1 km threshold: Imperial Highway hides I-105. The harbour crossing of I-664, I-165, I-49 into Shreveport, I-39, I-565 and I-705 stay missing.
- The non-business gaps are freeways that opened between 1990 and 1994:
  - I-105 Glenn Anderson Freeway, Los Angeles (25.6 km), opened October 1993;
  - I-664 Monitor–Merrimac bridge-tunnel (22.7 km), opened April 1992;
  - I-165, Mobile (7.8 km);
  - I-39 between Rockford and Bloomington (41.3 km);
  - I-49 into Shreveport (9.5 km);
  - I-565 Huntsville–Decatur (34.6 km);
  - I-88 to the Quad Cities;
  - I-40's last stretch to Wilmington;
  - I-490 Cleveland;
  - I-705 Tacoma.
- By name:
  - the disc's I-664 ends at Newport News (36.995 N);
  - its only `I- 105` is Eugene's;
  - its I-476 is the Blue Route alone, with no 1996 renumbering of the Turnpike's Northeast Extension.
- US routes are nearly complete. 1,098 of 225,591 km (0.5%) of NHPN 1995's US-signed links are missing from all three layers together. Most of that is Yellowstone's park roads and a few new freeway alignments (US 131 near Big Rapids, the US 31 Niles bypass).

**What NHPN 1997 has that NHPN 1995 lacks.**
- The method: each disc line's midpoint was tested. A line far from NHPN 1995 but on NHPN 1997 would be a 1996 change.
- 16 of 12,610 Interstate-layer lines and 51 of 55,952 highway lines qualify.
- None is a road that opened in 1995–96. They are roads NHPN 1997 added to its coverage: California state freeways (Soledad, Warren, Marina del Rey), `International Brdg`, and town streets on US routes.
- One of them dates the Interstate layer from the other side. The disc draws the Embarcadero Freeway in San Francisco (`Embarcadero Skwy`, four lines). That freeway closed after the October 1989 earthquake and was demolished in 1991.

Nothing newer than about 1992 was found, and something older than 1991 is drawn, and roads that opened in 1992–93 are missing. The layers mix vintages: the Interstates are the oldest, and the secondary roads follow TIGER's geometry, which itself is post-1990. **The disc cannot be labelled 1996.** Filing it under 1996 would show the Interstates of about 1992 between NHPN 1995 and 1997, and the I-105 and the Monitor–Merrimac crossing would vanish for a year. That is another year's roads under 1996, which the owner has ruled out.

**No other year fits either.**
- **1993:** the layers lack April 1992's Monitor–Merrimac and October 1993's I-105.
- **1994:** the `TIGER 94` label belongs to the geocoder, not to these layers.

There is no single honest year. And for its era, the full TIGER/Line 1992 edition Atlas already has is far richer than a major-roads extract. (The disc was not compared with TIGER 1992 directly.)

### 2.4 Not routable either

The layers are route-level polylines. They are not split where roads meet, and they are often not joined end to end.

| Area | Links | Components (end nodes) | Largest share | Components (any shared vertex) | Largest share |
|---|---|---|---|---|---|
| CONUS | 214,045 | 92,783 | 1.3% | 6,698 | 88.8% |
| Connecticut | 2,239 | 407 | 7.3% | 61 | 93.9% |
| Wyoming | 952 | 287 | 4.6% | 114 | 47.6% |

The NHPN bar (`scripts/atlas/nhpn/measure.ts`) is 98% of km in the largest component in Connecticut and Wyoming. Even with every shared vertex treated as a junction, which is generous, Wyoming holds 47.6%. Of 65,604 dangling ends, 44,042 lie more than 220 m from any other vertex. So if the disc were ever built it would draw only.

### 2.5 Other contents

**Parks and water.**
- `US_PARKS` (232 national park, forest and refuge regions, NAD27) and `PARKS` (9,840 local and state parks) decode with the same reader.
- `HYD` (95,740 water polygons named from GDT Dynamap and others) does too.
- They are as old as the roads, or older.
- Atlas's water already comes from NHD and Natural Earth.
- **Proposal:** a park-outline overlay is the one new kind of content. If it is wanted, it belongs with the historic overlays. Each region would be labelled "undated, published 1996" (the spec's rule for undated overlay features), never pinned to a year. Not built here.

**The county roads** are not county roads. `USA_CR`'s layer name is `SecRoads`: state routes and major local streets (`State Hwy 17`, `Main St`). The Southeast shows two to two and a half times NHPN's km in this layer. That is denser source chains, not repetition: only 633 lines repeat within `US_HWYS`, and 73 within `USA_CR`.

### 2.6 The geocoder: a TIGER 94 street network

**Since decoded:** `2026-11-24-atlas-tiger94.md` reads these files and builds the 1994 edition from them. What follows is this survey's first look.

`<fips>.GHP` (50 states and DC, 51 files, 0.2–33 MB each) and `USA.GHX` are most of the disc.

**What the headers and index say.**
- Each `.GHP` opens with:
  `Copyright (C)1996 by Strategic Mapping, Inc. / Tue Aug 06 14:09:17 1996 / GCBUILD 3.0 (… Aug 5 1996) / TIGER 94`.
- `USA.GHX` is an Atlas*Graphics geographic index whose layer table names `Streets`, `Highways`, `Interstates`, `Railroads` and `Alt_Roads`.
- So this is very likely every street of TIGER/Line 1994, the release the timeline names as lost ("No copy of the 1994 edition can be downloaded today").

**Why it was not decoded.** The body after the header is packed (6.3 bits per byte in DC's file) in an undocumented format. Decoding it with certainty was out of reach in this pass. A later attempt would need two things:
- the record and string structure, from the GCBUILD 3.0 output and the `AGISGC.DLL` geocoder that reads it;
- cross-checks against TIGER 1992 and 1999 for DC (`11.GHP`, 232 KB, the smallest).

If it decodes, it is a candidate 1994 edition with streets and address ranges. It would be routable only if TIGER's own topology survives the packing.
