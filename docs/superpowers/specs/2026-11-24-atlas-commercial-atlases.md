# Atlas: commercial street-atlas CD-ROMs, surveyed and ranked

**Issues:** #2510, #2526, #2528, #2551, #2582, #2630
Status: survey (Phase A) done 2026-11-24. Phase B decoded MapPoint Europe
2006, Streets & Trips 2005 and Expedia Streets 98, including the street
labels' link to their roads (§ 5). The 1997 and 2004 US street editions use these readers. This document records what each disc holds, how that was established,
and which source is worth decoding first.

Atlas's US editions have no street map for 1993–1998 apart from the NHPN
major-road years, and Atlas has no street map at all outside the US. The
1990s–2000s commercial street atlases fill both gaps. Everything below was
read from the discs themselves: ISO listings (`7z`), container headers, and
the copyright strings in each product's own DLLs. Where the disc does not
say something, the table says "not stated".

## 1. The owner's NAS (`/Volumes/mediaz/Data/Phonebooks/Sources/`)

**Every map disc on the NAS is one Microsoft format family.** That covers
the 1996 Automap disc, Expedia Streets 98 and every Streets & Trips and
MapPoint disc. `SEUSS5` is not Rand McNally: its setup tree is
`acmsetup/Automap5/` and it ships `automap.exe`. It is *Microsoft Automap
Streets Plus, 1997 Edition*. `TRIPPLAN.EXE` is Automap Trip Planner, a
companion. The Internet Archive holds the same ISO twice (`seuss5`,
`msautomap`).

The data lives in `.mad` files. They are containers of named streams,
read by Microsoft's map engine (`mapobj01.dll` in 1996, `mapobj03.dll` in
1997, `Mobb200.dll` from 2004 on).

| Disc (NAS path) | Container | `.mad` tag / data file date | Supplier (from the product's own credits) | Coverage | Streets? |
|---|---|---|---|---|---|
| `SEUSS5.iso`: Automap Streets Plus 1997 Ed. | MOBB 2.0, `USS_CD.mad` 500,959,159 B | file 1996-08-08; exe 1996-12-13 | not stated (credits read "Microsoft Corporation and/or its suppliers") | USA | yes |
| `ExpediaStreets98.iso` | MOBB 3.0, `USS_CD.mad` 472,027,170 B | file 1997-06-25 | not stated (same wording) | USA | yes |
| `Streets & Trips 2005/tda-st5{a,b}.bin` (MODE1/2352; disc B holds `USA_CD.mad`) | 0x2711, 22 streams, 508,619,578 B | `NA.US.CD.2505`, 2004-05-26 | © 2003 GDT, © 2004 NAVTEQ (`MSM10USA.dll`) | USA, Canada | yes |
| `Microsoft.Streets.And.Trips.2007.iso` | 0x2711, 28 streams, 578,329,479 B | `NA.US.CD.1102`, 2006-02-12 | © 2005 NAVTEQ, © 2005 Tele Atlas North America (`MSM14USA.dll`) | USA, Canada, Puerto Rico | yes |
| `…2008.DVD-SoSISO/sosstreets08.iso` (the `.MDS` is only a descriptor) | 0x2711, 28 streams, 600,513,950 B | `NA.US.CD.1503`, 2007-03-16 | © 2007 NAVTEQ, © 2007 Tele Atlas NA (`MSM15USA.dll`) | same | yes |
| `Microsoft Streets and Trips 2009/` (folder and `.rar`), `MapPoint North American (2009).iso`, `Streets & Trips 2007_09.7z` | 0x2711, 28 streams, 618,320,396 B | `USA01.08.23.37`, 2008-01-09 | © 2008 NAVTEQ, © 2008 Tele Atlas NA, © 2008 Applied Geographic Systems (`MSM16USA.dll`) | same | yes |
| `Microsoft.MapPoint.2006.Europe-XiSO/mp2k6eu-xiso.iso` | 0x2711, 134 streams, `EUR_CD.mad` 838,466,159 B + `EUR_HD.mad` 85,516,408 B | `EU.ZE.CD.0905`, 2006-05-10 | © 2005 NAVTEQ; © Crown Copyright 2005 (OS, licence 100025500) (`MSM13EUR.dll`) | Europe; streets in 16 countries (below) | yes |
| `Microsoft.Map.Point.2009.European-STEALTH/mpe2009.iso` | 0x2711, 134 streams, 1,061,299,231 B | `EU.ZE.CD.1109`, 2008-09-11 | © 2008 NAVTEQ, © 1984–2008 Tele Atlas, OS postcodes, AGS (`MSM16EUR.dll`) | same 16 countries | yes |

**The three "2009" US products are one dataset.** `USA_CD.mad` is 618,320,396
bytes in all three, has the tag `USA01.08.23.37` and the date 2008-01-09, and
its last MiB hashes the same (`8bc11fa1…6017`) in the Streets & Trips 2009
folder and the MapPoint NA 2009 ISO. The `Streets & Trips 2007_09` 7z is the
2007 program with that 2008 map swapped in.

**The 16 street countries of MapPoint Europe 2006 and 2009** are named by
per-country `GeoStCountryData<geoid>` streams. The ids are Windows GeoIDs:

| GeoID | Country | GeoID | Country |
|---|---|---|---|
| 0x0e | Austria | 0x93 | Luxembourg |
| 0x15 | Belgium | 0xb0 | Netherlands |
| 0x3d | Denmark | 0xb1 | Norway |
| 0x4d | Finland | 0xc1 | Portugal |
| 0x54 | France | 0xd9 | Spain |
| 0x5e | Germany | 0xdd | Sweden |
| 0x62 | Greece | 0xdf | Switzerland |
| 0x76 | Italy | 0xf2 | United Kingdom |

The US discs carry 0x27 (Canada), 0xf4 (USA) and, from 2007, 0xca (Puerto
Rico).

### 1.1 The container, as far as read

Every `.mad` opens with a stream directory.

**MOBB 2.0 and 3.0 (1996, 1997).**
- `u32 0x65`, then `u32 count`, then the text `MOBB - Version 2.0` (or `3.0`), then `0xabcd1234` at byte 0x1c.
- At byte 0x40 the directory begins: `count` entries of 32 bytes each, `u32 offset, u32 size, u32 flags, char name[20]`.

**Version 0x2711 (2004 on).**
- `u32 0x2711`, then `u32 count`, then the data tag (`EU.ZE.CD.0905`).
- At byte 0x40 the directory begins: 48-byte entries, `u32 offset, u32 size, char name[40]`. The name's trailing bytes carry further fields, not yet read.

**The geometry streams are the same family throughout.**
- `GeoGemGrid` (geometry), `GeoObjGrid` (objects), `GeoTag` and `GeoStreetFind` appear in 1996.
- The 2004+ files add per-language `GeoObjGrid<lcid>` and `Find …<lcid>` streams, and per-country `GeoStreetBody`/`GeoStreetNP` grids.
- The small `*_HD.mad` holds the indexes. `GeoGemLookup`, `GeoObjLookup<lcid>` and `GeoTagLookup` open with `INDX`, a count, and a table of increasing `u32` offsets into the matching grid.

**The grid streams are compressed.**
- 1996's `GeoGemGrid` has flags 2 and an entropy of 8.0 bits per byte.
- The 1997 and 2006 `GeoGemGrid` blocks carry visible canonical-Huffman decode tables: rows of `(u32 left-aligned code limit, u32 base, u32 code length)` for lengths 15 down to 4, followed by the symbol order.
- `flags = 0` therefore does not mean uncompressed.

### 1.2 Other NAS discs

- The phone-directory discs (PhoneDisc, ProPhone, Select Phone, ABI, BrUS) carry no street geometry. Atlas's Businesses work already covers them.
- The PhoneDisc 1997 `STREETS.iso` is documented in `2026-11-24-atlas-nas-maps.md`.
- `Data/GIS` holds TIGER 2007 FE, TIGER 2009, the 1980 DIME files and world-boundary shapefiles. All of these are public data, already covered or not needed.

## 2. The Internet Archive

`archive.org/robots.txt` disallows only `/control/` and `/report/`. Item
metadata came from `advancedsearch.php` and `/metadata/<id>/files`, with a
generic User-Agent. Nothing was bulk-downloaded.

"Data present" means the item's original files include the disc image(s): every identifier written out in full below had its `/metadata/<id>/files` list fetched. Rows whose identifier is shortened with `…` were not fetched one by one; their "yes" comes from the search result's title and size. **Coverage comes from the titles**, not from opening the discs.
For multi-disc products that means the run/map disc, not just setup.

### 2.1 Microsoft (the same `.mad` family as the NAS)

| Identifier | Title | Year | Size | Coverage | Data present |
|---|---|---|---|---|---|
| `microsoft-automap-streets-1995-microsoft-2-cd-set` | Automap Streets 1995 (2 CD) | 1995 | 1,195 MB 7z | USA | yes (7z of both CDs) |
| `cdrinc_Automap_Streets_CD-ROM_Disc_Two` | Automap Streets, disc two | 1995? | 613 MB ISO | USA | one disc only |
| `seuss5`, `msautomap`, `Microsoft_Automap_Streets_Plus_1997_-_Windows95_Eng` | Automap Streets Plus 1997 | 1996 | 638 MB | USA | yes (= NAS `SEUSS5`) |
| `microsoft-automap-trip-planner-1997-edition` | Automap Trip Planner 1997 | 1996 | 618 MB | USA, roads | yes |
| `02-jewel-case-back`, `1883274668417382` | Expedia Streets & Trips 2000 | 1999 | 711 MB run CD | USA | yes |
| `GEO8NA-557`, `Microsoft_Streets_and_Trips_2001_…X05-38338` | Streets & Trips 2001 | 2000 | 669 / 686 MB | USA | yes |
| `streets-and-trips-2002`, `3135521376_qq_CD1` | Streets & Trips 2002 | 2001 | 387 MB / 1.0 GB | USA | check per item |
| `microsoft-streets-and-trips-2003`, `cd1_20200112` | Streets & Trips 2003 | 2002 | 4.3 GB dumps / 1.0 GB | USA | yes |
| `microsoft_streetsandtrips2004`, `st04_thumb` | Streets & Trips 2004 | 2003 | 1.1 GB | USA | yes |
| `microsoft-streets-trips-2005`, `ms-streets-and-trips-2005` | Streets & Trips 2005 | 2004 | 1.1–1.3 GB | USA | yes (= NAS) |
| `MS_StreetsTrips-2006` | Streets & Trips 2006 | 2005 | 914 MB | USA | yes |
| `X05-77751`, `X05-77753`, `X05-77755`, `microsoft-mappoint-2001-english-europe-select` | MapPoint 2001 Europe (GEO8EU) | 2000 | 633–678 MB | Europe | yes |
| `X08-90757` + `X08-90758`, `MS_MapPoint-2002` | MapPoint 2002 Europe (GEO9EU) | 2001 | 311 + 564 MB; 663 MB 7z | Europe | yes |
| `microsoft-map-point-2006` | MapPoint 2006 (2 CD) | 2005 | 645 + 640 MB | not stated in metadata | yes |
| `MS_MapPoint-2009` | MapPoint Europe 2009 | 2008 | 1.4 GB 7z | Europe | yes (= NAS) |
| `microsoft-autoroute-2001-x05-38624-x05-38625-2000-microsoft-cd` | AutoRoute 2001 | 2000 | 678 MB zip | Europe | yes |
| `microsoft-auto-route-2003` | AutoRoute 2003 | 2002 | 287 + 629 MB | Europe | yes |
| `MicrosoftAutoRoute2005ENG2004` | AutoRoute 2005 | 2004 | 523 + 614 MB | Europe | yes |
| `microsoft_autoroute_2006_from_msdn`, `route66_1` | AutoRoute 2006 | 2005 | 1.1–1.3 GB | Europe | yes |
| `hcg-ar07` | AutoRoute 2007 | 2006 | 1.4 GB | Europe | yes |
| `autoroute-euro-2013` | AutoRoute 2013 | 2012 | 3.4 GB | Europe | yes (out of range) |
| `arx-7-eur`, `auto-route-express-europe-98`, `microsoft-auto-route-express-europe-1997`, `msautoroute98.deu` | AutoRoute Express Europe 1997–2000 | 1996–2000 | 497–552 MB | Europe, roads and city plans (not verified) | yes |
| `gbrarx5`, `microsoft-auto-route-express-great-britain-98` | AutoRoute Express GB 97/98 | 1997 | 78–88 MB | GB, major roads (size says no streets) | yes |

#### Streets & Trips 2001, North America (#2529)

**Decision: no public edition.** Both MADs on the 2001-labelled discs date to **20 February 2000**. The product credits Geographic Data Technology and Navigation Technologies in 1999, and credits Canadian sources including Compusearch. These are copyright years. The source gives no single survey date for all its roads. The two Connecticut controls below show materially different agreement with TIGER/Line 2000 within one county. Neither the disc dates nor the control qualifies this as a new 2001 survey.

**Rights.** The setup disc's `Streets.chm` Credits topic and `MSM8USA.dll` reserve rights to Microsoft and its suppliers. The help topic *About copyrighted material* discusses copying map images into documents and displaying them with attribution. The supplied `stn8eula.txt` (§§1, 4) reserves rights and grants no rights to the underlying content. No grant for redistribution of a converted street database was found. The Archive provides the media for inspection. This decision adds no Atlas disc, package entry or download.

**Media identity.** The named item's disc ZIP is 979,144,053 bytes. Its SHA-1 matches the Archive manifest (`8bd955594fc826099ebeccef912fc40a3d7c0d8f`), and its SHA-256 is `b4f9c75f3dbf4125e3dc24770c64cd02b1eea16cc6606ef3f23ab31075a63792`. Each disc directory holds an MDF, an MDS and a read log. The separate scans ZIP contributes to the item's advertised size. The inventory gives every regular ISO file, size and UTC timestamp. [Archive manifest](https://archive.org/metadata/microsoft-streets-trips-2001-2000-microsoft-2-disc-set) · [250-file inventory](../../../scripts/atlas/mappoint/streets2001-files.tsv)

| Source | Bytes | SHA-256 |
|---|---:|---|
| Setup X05-38330/X05-38332, CD1.mdf | 274,598,352 | `ba8e535ae276c1a94792be1a3d66264f5150e2837dada61aa0d884012fadb420` |
| Run X05-38338/X05-38336, GEO8NA.mdf | 768,471,312 | `05d569824df9b709fbc91ee3cf4f50ac0c76eaae5796ccb4f16d2025da4c6255` |
| CD1, 2,048-byte user sectors, 243 files | 239,106,048 | `5e50d5ed3bf5e59d32006b631f8be27c38454365e3106ec9a92600a3a8f84c41` |
| GEO8NA, 2,048-byte user sectors, 7 files | 669,145,088 | `f7ea240b28a04b016fa39b7da3bf598e59e5bfb6c5f03edc5c9cba4a9c7a96a2` |
| CD1 USA_HD.mad, 05:20:04 UTC | 1,860,142 | `3eca7074d453709100b60d45957567a074af90574c56c134227fa06cce8e1696` |
| GEO8NA USA_CD.mad, 05:21:30 UTC | 575,420,798 | `4f3b90ae8e417d180749e4a2645d8d1e011498b4e48d82dc5ed1e163234beffa` |

**Geometry and names.** Both directories have version `0x1f46`, tag `NA.US.0C.1902` and 48-byte entries, 25 in the CD file and 30 in the HD file. The later MAD block readers decode all 345,403 geometry blocks, 22,749,758 parts and 270,444,091 vertices across all levels and feature types. Every coordinate is in range. All 54,667 referenced object cells resolve (1,979,404 object rows). The Find grid has 2,285,655 rows in 1,117 blocks. All 8,172,810 references from 6,103,224 labels index a part in their declared geometry group.

The in-cell longitude uses the Expedia quantised cosine. In 30 level-9 cells spanning 72.75–72.30° W, 41.25–41.65° N, take the line types selected by `edges.ts` and look at ends with x = 0 and 0 < y < 1023. With `toLonLat97`, 346 of 385 meet an endpoint in a different cell to nine decimal places. With the later `toLonLat`, zero meet. Across all 668,157 occupied level-9 cells (including shared blocks), all 198,542,345 vertex occurrences obey x ≤ ceil(1023 × cos(latitude)). The resulting geographic cell has nominal width 90°/1024. Conversion through radians can round a boundary vertex beyond that envelope. A point query on a road endpoint in cell 2871982 missed the cell by 1.42 × 10⁻¹⁴ degrees. The 2001 reader expands the lookup envelope by 10⁻¹² degrees on each side.

**Period comparison.** For level-9 road parts in the label table, measure each in-window vertex to the nearest TIGER 2000 class-A segment, including RT2 bends, from the committed Middlesex County fixture. For each printable label, test its part's middle vertex against the TIGER primary base name within 30 m. Repeat each test after moving the commercial coordinates 100 m east. Repeated vertices count each time they occur.

| Window | Vertices | Median to TIGER, actual / shifted | Within 5 m, actual / shifted | Same name within 30 m, actual / shifted |
|---|---:|---:|---:|---:|
| Middletown | 2,380 | 14.14 / 25.13 m | 391 / 301 | 252 / 81 of 326 |
| Essex | 753 | 6.59 / 34.70 m | 293 / 59 | 78 / 9 of 108 |

Middletown's 16.4% within 5 m resembles the later metropolitan sample in §5.4. Essex follows TIGER more closely (38.9%). Neither reaches the roughly 80% observed for the TIGER-shaped samples there. Both name joins outperform their displaced controls. This measures two windows and does not identify a supplier or survey year for any individual road.

**Address index.** The US dictionary has 1,518,844 names and 17,820,686 pieces (17 descriptors), and Canada's has 56,911 names and 699,070 pieces (30 descriptors). The US name and piece cursors exhaust together. In Middletown cell 3141106, all 1,503 address runs fit their declared part and vertex span, and 1,386 carry numbers. The dictionary and draw label agree on 1,304 base names, against 53 when the part index is incremented. For 1,035 numbered runs the middle segment matches a same-name TIGER segment within 30 m. Where TIGER's two sides have distinct parities, 1,244 of 1,351 comparable sides agree with A on the left and B on the right after orienting the segments. This supports the US side interpretation locally. Exact house-number accuracy and Canadian side semantics remain unmeasured.

**Routing.** The run disc contains a separate 64,930,723-byte routing-layer VLF, a 269,734-byte GeoBlock index and a 792-byte roads DAT. Testing only draw-part endpoints in the whole cells intersecting the two windows gives 435 components across 307 km in Middletown and 216 across 169 km in Essex. The largest components contain 24.57% and 19.45% of their respective lengths. Neither meets the 98% connected-length gate. The product's native routing graph, directions, turn restrictions and costs have no validated Atlas join.

**Repeat locally.** Extract each MDF from the ZIP. For each 2,352-byte Mode 1 sector, concatenate bytes 16 through 2063 inclusive, retaining every sector for the image hashes above. Extract the two files under `MSMap/PFiles/MSMap/Data` into a writable scratch directory. Use writable copies for Bun's memory mapping.

```sh
bun scripts/atlas/mappoint/verify.ts "$mad_dir" USA
bun scripts/atlas/mappoint/tiger2000-check.ts "$mad_dir"
bun scripts/atlas/mappoint/streets2001-address-check.ts "$mad_dir"
```

### 2.2 DeLorme

| Identifier | Title | Year | Size | Coverage | Data present |
|---|---|---|---|---|---|
| `DeLORME_Street_Atlas_USA_DeLorme_Publishing_1991`, `cdrinc_DeLome_…_1991` | Street Atlas USA 1.0 | 1991 | 596 MB | USA | yes |
| `DeLorme_Street_Atlas_USA_v2.0_Win31_1993_Eng`, `Nova_StreetAtlasUSAv2_USA` | Street Atlas USA 2.0 | 1993 | 612 MB | USA | yes |
| `street-atlas-usa`, `steet-atlas-usa-3.0` | Street Atlas USA 3.0 | 1995 | 611 MB | USA | yes |
| `Street_Atlas_USA_4.0_DeLorme_1996` | Street Atlas USA 4.0 | 1996 | 648 MB | USA | yes |
| `Street_Atlas_USA_5.0_DeLORME_V5.S_100000_Runtime` (+ `…_Setup`) | Street Atlas USA 5.0 | 1997 | 642 MB | USA | yes |
| `street-atlas-usa-version-6.0-delorme-1998` | Street Atlas USA 6.0 | 1998 | 627 MB ISO (+ dumps) | USA | yes |
| `streets-8.7z`, `street-atlas-deluxe-usa-2001` | Street Atlas USA 8.0 / Deluxe 2001 | 2000–01 | 0.7–1.1 GB | USA | yes |
| `DL_StreetAtlas-USA-2004`, `sa2005install`, `DL_StreetAtlas-2006`, `sa2008plus`, `sa-2010-basic` | Street Atlas 2004–2010 | 2003–10 | 0.4–2.2 GB | USA | yes |
| `DeLorme_MapnGo_v2.0_…_1996`, `DeLorme_MapnGo_v3.0_…_1997`, `AAAMapNGoV3`, `Map_N_Go_Version_7.0_…_2001` | Map'n'Go | 1996–2001 | 0.5–0.7 GB | North America, roads | yes |

### 2.3 Rand McNally

| Identifier | Title | Year | Size | Coverage | Data present |
|---|---|---|---|---|---|
| `StreetFinder1996`, `rand-mcnally-streetfinder-1996-edition` | StreetFinder 1996 | 1995 | 623 MB; 2 × 580 MB | USA | yes |
| `strfindr-97-d-1` | StreetFinder 1997 | 1996 | 2 × 615 MB | USA | yes |
| `rand-mcnally-street-finder-deluxe-1999-edition-1998-3-cd-set`, `strfindr-002` | StreetFinder Deluxe 1999 | 1998 | 3.3 GB / 1.3 GB | USA | yes |
| `streetfinder-2000`, `streetfinder-tripmaker-deluxe-2002-…` | StreetFinder 2000, 2002 | 1999–2001 | 2.0 / 4.2 GB | USA | yes |
| `TripMaker1996`, `TripMaker_1997_Edition_…`, `RandMcNallyTripMaker` (1998), `rand-mc-nally-trip-maker-deluxe-1999-edition`, `RandMcNallyTripMaker2000…` | TripMaker | 1995–2000 | 0.3–1.4 GB | USA, roads | yes |

#### StreetFinder media and build decision (#2536)

**No public edition build.** The 1996 discs contain Etak vector street maps for selected metro areas. Their MAP headers reserve rights and identify the data as proprietary. The 1997 README95 and the 1999 and 2000 READMEs explicitly identify Etak as Rand McNally's licensed electronic street-data supplier. The 1996 README and installed help describe map use and printing. The scanned 1999 booklet also reserves rights to Rand McNally. We found no permission to redistribute a converted street database. The reader produces aggregate measurements from local media. A possible owner-supplied local build, subject to the applicable terms, is tracked in [#2630](https://github.com/codebutler/yore/issues/2630).

**Sources.** The inventories below give every regular file's size and ISO path and the SHA-256 of each examined image. The source ISOs and outer archives were checked against the Archive items' SHA-1 digests. The alternate 1996 item lists the same size and SHA-1 as the western ISO. Its [scanned disc label](https://archive.org/details/StreetFinder1996) identifies the Western United States, credits Etak Maps and reserves rights to Rand McNally. It offers no independent copy of the eastern index. The alternative 1999 dump was not opened.

| Product | Source item | Image inventory |
|---|---|---|
| StreetFinder 1996 | [two original ISOs](https://archive.org/details/rand-mcnally-streetfinder-1996-edition) | [558 western and 647 eastern files](atlas-cdrom-catalogue/streetfinder/1996.txt) |
| StreetFinder 1997 | [two original ISOs](https://archive.org/details/strfindr-97-d-1) | [780 western and 910 eastern files](atlas-cdrom-catalogue/streetfinder/1997.txt) |
| Deluxe 1999 | [1998 three-CD set](https://archive.org/details/rand-mcnally-street-finder-deluxe-1999-edition-1998-3-cd-set) | [74 install, 721 western and 894 eastern files](atlas-cdrom-catalogue/streetfinder/1999.txt) |
| Deluxe 2000 | [three original ISOs](https://archive.org/details/streetfinder-2000) | [58 install, 679 western and 857 eastern files](atlas-cdrom-catalogue/streetfinder/2000.txt) |
| Deluxe 2002 | [StreetFinder & TripMaker five-CD set](https://archive.org/details/streetfinder-tripmaker-deluxe-2002-topics-rand-mcnally-5-cd-set) | [262, 313, 265, 4 and 2,688 files in physical disc order](atlas-cdrom-catalogue/streetfinder/2002.txt) |

For Deluxe 1999 the original 7z SHA-256 is `b3e6b38de0175590c8bb8099b99c6984d4a61f1891f73394e8f8b13b6ec7853b`. The corresponding Deluxe 2002 archive SHA-256 is `b878faf8118ad2ecfdc482de79742955aab0fd9d8b737711e28f8c6b793cb65b`. All eight MDFs use 2,448-byte Mode 1 sectors. For each sector through the primary volume descriptor’s declared volume length, take 2,048 bytes starting at byte 16. The inventory pins both the MDF and resulting ISO volume.

**Format and provenance.** In 1996, the western disc's InstallShield 3 archive contains the Windows StreetFinder executable, the GC and SFROUTE DLLs and presentation-layer files. The executable credits Etak. The national overview and attractions occupy a separate DATA tree. The detailed map for each metro consists of an Etak MAP, annotation stream ANN and index IDX. Both 1996 discs together contain 292 metro triples, including 18 metro identifiers on both discs. It would double-count features to sum these as unique roads.

Each MAP carries an `ETAKATE` signature, a build string and tile-local coordinate origins. Anaheim's header names the 0-TRACK V2 tool, its build dictionary and June 1995 processing dates. Across the two 1996 discs the first textual build timestamp is from 1994 in 185 headers and 1995 in 107. The Anaheim headers record April/May 1996 in the 1997 edition, June 1997 in Deluxe 1999, and May 1999 in Deluxe 2000. Across the metro set, first timestamps span 1994–96, 1994–98 and 1998–99 respectively. These establish processing vintage. The underlying road surveys and precise datum remain unverified.

All offsets below are in bytes, integers little-endian. The first u16 gives the MAP header length. Advance to the next even address, then walk the tiles using each tile's own u16 length. Each tile has a 48-byte header and a unique u16 id within the MAP. For a nonempty line table, its start (header +12) must equal 48 plus 14 bytes per directory entry and 16 per preceding point entry. Its end (+14) must equal its start plus 16 times the line count (+20). Each line gives a row-relative shape offset, vertex count and ANN offset. Consecutive line shapes must meet exactly and fit within the tile. A shape occupies four bytes for its first vertex and two per subsequent vertex. At detail level zero, unwrap each initial low word around its signed tile origin, accumulate signed byte x/y deltas and multiply by 360/2²⁴ degrees. Overview coordinate scaling remains unverified.

ANN and IDX have signature 0x3f67, a u32 inflated size, u16 page size, and a six-byte (packed offset, size) entry per page. Two bytes separate the directory from page data. Each page independently uses PKWARE DCL implode. The reader checks the entire packed range, every decompressed length, and both final file boundaries. ANN uses 4 KiB pages. IDX uses 2 or 4 KiB. After inflation, each nonzero annotation record gives its length, type 1 and a terminated payload. A zero word separates groups. Every nonzero line-label reference must land on a record start. The reader uses the referenced label for comparisons. Full alias groups, index lookup, address tables and feature classes remain unresolved.

**2002 layout.** The first three physical discs contain metro MNT/IDX pairs. Each MNT is a single 4 KiB paged DCL stream. Its root combines the provenance header and a tile. Fourteen-byte directory entries give absolute offsets and declared lengths of neighboring tiles, including back-references. Starting at byte zero, visit each offset once, check each target length and verify that tile ids cover zero through the root id exactly once. The line table uses the same 16-byte rows and shape codec. The directory start now comes from header +16. Label references are absolute offsets into the inflated MNT. Check each referenced record's bounds, type and terminator. Of 304 headers, 303 have a first processing timestamp in 2000 and one in 1999. Anaheim names Etak, reserves rights and dates its 0-TRACK V2 build to April 2000. Disc four contains PalmData and disc five is TripMaker. Those two discs were inventoried only. Their payload codecs, the MNT trailer, address lookup and routing remain unresolved.

**Measured counts.** Each row counts the physical metro map files on that disc, including all map levels. Vertices include non-street lines. A failed IDX does not invalidate independently checked MAP and ANN bytes.

| Edition / map disc | Metro files | Tiles | Lines | Named lines | Vertices | ANN or MNT pages | Valid IDX pages¹ |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1996 west | 129 | 1,158,648 | 7,671,612 | 3,648,635 | 81,131,047 | 15,056 | 63,682 |
| 1996 east | 163 | 641,959 | 8,008,012 | 4,947,037 | 65,073,717 | 21,733 | 93,657 |
| 1997 west | 129 | 1,166,749 | 7,682,486 | 3,661,867 | 81,310,207 | 15,118 | 63,991 |
| 1997 east | 163 | 645,772 | 7,992,611 | 4,943,453 | 65,086,954 | 21,689 | 94,291 |
| 1999 west | 127 | 1,160,146 | 7,718,499 | 3,717,266 | 88,002,321 | 15,730 | 48,071 |
| 1999 east | 161 | 637,382 | 8,138,551 | 5,069,755 | 70,762,432 | 22,704 | 77,735 |
| 2000 west | 128 | 1,201,228 | 8,351,160 | 4,090,292 | 101,952,750 | 17,462 | 34,839 |
| 2000 east | 163 | 672,110 | 8,568,648 | 5,341,664 | 78,068,424 | 23,700 | 50,613 |
| 2002 disc 1 | 80 | 260,462 | 6,513,319 | 3,174,621 | 100,759,200 | 119,109 | 49,537 |
| 2002 disc 2 | 124 | 192,015 | 7,734,319 | 4,900,194 | 82,914,239 | 123,790 | 87,290 |
| 2002 disc 3 | 100 | 195,050 | 7,234,010 | 3,866,196 | 85,713,895 | 117,253 | 75,418 |

¹ Pages from fully verified index files. On the 1996 eastern disc, Charleston's CRW_WV.IDX declares 624 pages. Zero-based entry 370 starts at byte 704,862 (EOF) and declares 984 bytes. A second extraction from the checksum-matched ISO produced the same failure. The verifier reports that filename, continues with the other metros and exits nonzero. The 1996 geometry and annotations passed for all 292 MAPs.

**Independent controls.** For the 1996 Anaheim metro, compare every detailed vertex carrying each exact primary label to the nearest segment with the corresponding signed route in California in FHWA's 1995 National Highway Planning Network (1996 NTAD release). Use a local equirectangular distance in metres. The NHPN archive member SHA-256 is pinned in [the source registry](../../../scripts/atlas/nhpn/sources.ts).

| Etak primary label | FHWA sign | Vertices | Median distance | 90th percentile |
|---|---|---:|---:|---:|
| 405 NB | I405 | 276 | 20 m | 41 m |
| 405 SB | I405 | 272 | 12 m | 26 m |
| PACIFIC COAST HWY | S1 | 651 | 2,376 m | 24,202 m |

The I-405 measurements support the sign, axis order and coordinate scale for detailed geometry. The State Route 1 label comparison fails across the metro. The highway-only network is incomplete as a street reference.

A second control uses the Census Bureau's TIGER/Line 1999 Orange County (06059) RT1 road records and all RT2 shape points. For each named detail vertex in ANA_CA, compare its primary label with the Census primary name including direction and type, ignoring case and outer whitespace. Measure distance to the nearest segment *of that name*. This tests name and position together. Alternate names, spelling variations, coverage beyond the county, non-road labels, repeated vertices and differences in vintage affect the denominator. The [1999 county zip](https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/TIGER1999/CA/tgr06059.zip) SHA-256 is `99d38a7a4cad8994d93f18ef9698bcfb5ae27fef442add61a18439eb215a2d3c`.

| Product | Named vertices | Matching name | Within 100 m | Median / p90 for matches |
|---|---:|---:|---:|---:|
| 1996 | 189,232 | 119,524 | 74,686 | 83 / 361 m |
| 1997 | 204,359 | 119,893 | 74,981 | 81 / 409 m |
| 1999 | 211,569 | 123,629 | 77,511 | 81 / 411 m |
| 2000 | 289,672 | 172,160 | 103,559 | 84 / 317 m |

For Deluxe 2002 the same comparison against the [2002 county zip](https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/TIGER2002/06_CA/tgr06059.zip) (SHA-256 `99d98b6eba75e11935e13e794e9100e3fa284e42fd6f1e5214dcbe93a102b3c3`) gives 209,883 matches among 289,268 named Anaheim vertices, with 131,433 within 100 m and median/p90 80/318 m. Pass the MNT filename and `2002` to the Census comparison.

**1996 local qualification (#2630).** The owner installation remains untested. The measurements above and the [page 370 investigation](../../../blog/2026-12-02-streetfinder-tiles.md) concern archived images. A matching image hash establishes byte identity. It cannot establish possession of the original discs or the terms for converting their data. The 1996 product label and the 1994–95 processing dates provide no survey date or datum.

For an owner who has established that the applicable terms permit local processing, run the read-only qualification from the checkout with the two local image paths:

```sh
bun scripts/atlas/streetfinder/qualify.ts /local/STRFINDR001.ISO /local/STRFINDR002.ISO
```

For each disc the command checks its length and SHA-256, then the complete regular-file path/length inventory, before passing its metro data to the reader. It emits counts only. Across both published inventories there are 274 distinct metro paths. All 18 repeats match in three member lengths. The command compares all three member digests to distinguish exact repeats from different versions. Distinct metro names may still cover the same roads. No stitching across boundaries or filling gaps is justified by these counts.

**Pacific Coast Highway control.** We checked local copies of the 1999 TIGER/Line county ZIPs against their source manifest and the 1995 NHPN member against its registered hash. To reproduce, extract the county RT1 and pass it as the first argument to `compare.ts`, followed by the pinned NHPN ZIP. Select Census CFCC A roads with base name PACIFIC COAST and type HWY, allowing directional prefixes. Count both endpoints per RT1 record, including shared endpoints. Measure to the nearest California S1 segment intersecting the southern California bounding box (120°W–116°W, 32°N–35°N).

| County | County ZIP SHA-256 | Endpoints | Median / p90 (metres) |
|---|---|---:|---:|
| Orange | `99d38a7a4cad8994d93f18ef9698bcfb5ae27fef442add61a18439eb215a2d3c` | 330 | 13,567 / 25,198 |
| Los Angeles | `29a7f53048a53421f70117fa6d25a9d1c7be641af2f8458a12d2dabbca7ca1b3` | 728 | 12,356 / 28,241 |
| Ventura | `62092443e524dbe9d2656c50aafd4b2da7a0a4aa3129e0e5989c7ad37bc9d39f` | 52 | 88 / 248 |
| San Diego | `b64d15a387477ae1f12aa82bd90ec872759e01fb05b1565e2a0ee6c3aec67a80` | 0 | — |

The name/sign pairing diverges by kilometres in two independent public datasets in Orange and Los Angeles counties. The Anaheim discrepancy therefore cannot diagnose an Etak datum shift. With verified local media, `census.ts` accepts a county FIPS, an optional exact primary label and a Census CFCC prefix after the original arguments. Compare detail-level lines against both road and non-road controls, e.g. A (roads), B (rail) and H (hydrography). A name/position match is evidence for that sample only. The Etak row classes, duplicate features within/across metro footprints and coordinate datum still require independent identification.

**Edition decision.** Wait for owner-held images of both pinned discs and the applicable disc terms before attempting an installation. Limit geometry controls to level zero. Search qualification needs verified line-to-annotation alias relationships and a successful Atlas lookup against the same locally built edition. A primary-label match in the reader alone does not exercise Atlas search. For eastern Charleston, keep the independently readable geometry and annotations and mark its address index unavailable. Even a fully inflated IDX elsewhere establishes page integrity only. Address lookup and routing remain unqualified. There is no edition artifact, preview payload or release entry.

**Reproduce.** Use xorriso to extract the map tree from each pinned ISO. Run the reader on the extracted directory, with a separate invocation per disc for separate totals. For the controls, unzip the county's RT1 and RT2 files into a directory and provide the NHPN member zip intact.

```sh
xorriso -osirrox on -indev STRFINDR001.ISO -extract /MAPDATA /tmp/streetfinder-west
bun scripts/atlas/streetfinder/verify.ts /tmp/streetfinder-west
bun scripts/atlas/streetfinder/compare.ts /tmp/streetfinder-west/CA/ANA_CA/ANA_CA NTAD1996_SHP_Final_NHPN_1995.zip
bun scripts/atlas/streetfinder/census.ts /tmp/streetfinder-west/CA/ANA_CA/ANA_CA /tmp/tiger06059 1999
```

### 2.4 European publishers

| Identifier | Title | Year | Size | Coverage | Data present |
|---|---|---|---|---|---|
| `citydisc-nl` | CityDisc Nederland | 1996 | 655 MB | Netherlands, streets | yes |
| `980120-2139` | ROUTE 66 Streets Benelux v2.00 | 1997 | 721 MB | Benelux, streets | yes |
| `route66_britain99_unoriginal` | ROUTE 66 Britain 99 | 1998 | 680 MB | GB | yes |
| `route-66-router-planner-europe-from-city-to-city` | ROUTE 66 Route Planner Europe | 1999 | 745 MB bin | Europe, roads | yes |
| `route-66_20230716`, `route-66_202605`, `route-66_202307` | ROUTE 66 Europe 2000, RouteBundle Europe 1999, Belgium 2000 | 1999–2000 | 0.1–0.6 GB | Europe / BE | yes |
| `route-66_202509`, `route-66-disc-1` | ROUTE 66 Route 2005 Deutschland, Europa Professional 2005 | 2004–05 | 1.2–1.4 GB | DE / Europe | yes |
| `cd-1-1151-v-2` | Blaupunkt Tele Atlas Benelux 2001 (nav CD) | 2001 | 1.2 GB | Benelux, streets | yes |
| `routeplannerec`, `r-99-eur-1`, `androute-03` | AND Routeplanner 99 / 2003 | 1998–2003 | 0.1–0.6 GB | Europe, roads | yes |
| `tomtom-routeplanner-europe` | TomTom Routeplanner Europe | n/a | 618 MB | Europe | yes |
| `palmtoproutepm` | Palmtop Route Planner Millennium Europe | 1999 | 453 MB | Europe | yes |
| `berlin_routing_cd` | Berlin Stadtplan CD Routing 1.1 | 2001 | 171 MB | Berlin | yes |
| `falk-navigator-premium-edition-maps-cd`, `falk_20220324` | Falk Navigator maps / content | n/a | 0.5 / 2.2 GB | Germany, Europe | yes |

### 2.5 Other

| Identifier | Title | Year | Size | Coverage | Data present |
|---|---|---|---|---|---|
| `east_20210618` | ETAK SkyMap PC Navigation 1.0 | n/a | 1.5 GB | USA (Etak) | yes |
| `SELATLAS` | Streetmap America, Edition 1 | 1997 | 467 MB | USA | yes |
| `ListingsDeluxeSelectStreetAtlas10` | Select Street Atlas 1.0 | 1995 | 2 discs, 1.07 GB | USA | yes |
| `sierra-stre` | Sierra Streets | 1998 | 484 MB | USA | yes |
| `3d-explorer` | DeLorme 3-D Explorer USA | 1996 | 634 MB | USA | yes |

**Searches that found nothing usable.**
- Michelin: no route-planner CD.
- `"tele atlas"` and `etak`: only the two items above.
- `map&guide`: the search backend returned an error both times. As a phrase, `"map & guide"` matched only magazine cover discs.

## 3. Ranking

Value to Atlas weighs three things:
- **New countries.** Atlas has no street map outside the US, so any European street disc is new.
- **New years.** The US street gaps are 1993–1998 and 2004.
- **Street-level detail and routing.**

Against that sits decoding cost. The Microsoft family dominates because
its stream names (`GeoGemGrid`, `GeoObjGrid`, `GeoTag`) run from 1996 to
2009, so a decoder may carry across vintages. Only the 0x2711 container
(2004–2009) was decoded first (§ 5). Expedia Streets 98 (MOBB 3.0, 1997)
now decodes completely: geometry, objects, labels and the label-group
table (§ 5.5). Its "compressed" streams (flags 2) are plain raw deflate per
block. Automap 1996 (MOBB 2.0) uses its own byte-coded geometry and optional external object IDs. Both readers and the address index are verified in § 5.5.

| Rank | Source | Coverage | Data vintage | Supplier | Why |
|---|---|---|---|---|---|
| 1 | MapPoint Europe 2006 (NAS) | 16 countries, all streets | `EU.ZE.CD.0905`, data 2005 (file 2006-05) | NAVTEQ 2005; OS for GB | First non-US street map. On the NAS, and the oldest Europe disc held there. Engine `Mobb200.dll` is a modern 32-bit DLL that decompiles cleanly. |
| 2 | Automap Streets Plus 1997 Ed. (NAS `SEUSS5`) | USA streets | file 1996-08 | not stated | Fills the 1996 US gap. Oldest container variant (MOBB 2.0). |
| 3 | Expedia Streets 98 (NAS) | USA streets | file 1997-06 | not stated | Fills 1997. MOBB 3.0. |
| 4 | Streets & Trips 2005 (NAS) | USA, Canada streets | `NA.US.CD.2505`, 2004-05 | GDT 2003 + NAVTEQ 2004 | Fills 2004, a TIGER gap. Same 0x2711 container as rank 1. |
| 5 | Automap Streets 1995 (Archive) | USA streets | 1995 | not stated | Fills 1995. Container version unknown until opened. |
| 6 | MapPoint Europe 2009 (NAS) | 16 countries | `EU.ZE.CD.1109`, 2008 | NAVTEQ + Tele Atlas 2008 | Second Europe year; same container as rank 1. |
| 7 | MapPoint 2001 / 2002 Europe (Archive) | Europe | 2000, 2001 | not checked | Earlier Europe years, same family. |
| 8 | DeLorme Street Atlas USA | USA streets | Early source vintages unresolved. Deluxe credits January 2001. | DeLorme, TIGER names in 1.0, GDT in Deluxe | [Disc readback](atlas-cdrom-catalogue/delorme.md) verifies early place points and the Deluxe routing graph. No public edition. |
| 9 | CityDisc NL 1996 / ROUTE 66 Streets Benelux 1997 (Archive) | Netherlands / Benelux streets | 1996–97 | CityDisc finder checked against NWB, see #2531 below | CityDisc road shapes unresolved. [ROUTE 66 vectors checked against NWB](atlas-cdrom-catalogue/benelux.md#route-66-disc-readback-2532). |
| 10 | Rand McNally StreetFinder 1996/97 (Archive) | USA streets | 1995–96 | Etak (1996 and 1997 media verified) | Metro vectors decoded. No public build. See § 2.3. |

**Cross-check with the CD-ROM catalogue** (PR #2488, `docs/superpowers/specs/atlas-cdrom-catalogue/`, open at the time of writing). It lists about 445 products, about 195 of them with an open Internet Archive image. Its top obtainable picks for Europe are:
- Garmin MapSource European City Select 2001;
- MapPoint 2001/2002 Europe;
- CityDisc Nederland 1996;
- Route 66 Europe 2000;
- Blaupunkt Tele Atlas Benelux 2001;
- TomTom Citymaps 3.0.

MapPoint 2001/2002 is rank 7 here; CityDisc and the Benelux discs are rank 9. Garmin and TomTom are further formats, outside this survey. The Archive item `streets-usa-1996.-7z` is ABI's Business America STREETS disc, already decoded and rejected (`2026-11-24-atlas-nas-maps.md`), and is left out.

US Streets & Trips 2007–2009 add nothing Atlas lacks: TIGER covers 2006–2008.
They remain useful as format variants. The AutoRoute series is the natural
extension after rank 6. Those discs carry Europe from 2000 to 2007 in one
format.

## 4. What Atlas would need for a European edition

Atlas today is US-only in every layer: its catalog, the timeline, TIGER
datum handling, the address search and the place gazetteer. A European disc
would need:

1. **An edition kind with a region.** The catalog's editions are US years. A European edition needs a `region` (or a second catalog) so that Europe 2005 and US 2005 are separate rows and the timeline shows one region at a time.
2. **A street-format disc** in the existing compact `street` layout (`streets.bin`, names, `meta.json`). The layout itself is datum- and country-agnostic in WGS84 degrees, so the same reader works once the street pass accepts non-TIGER input.
3. **A non-US home view and coordinate bounds.** `meta.json`'s bounds, and an initial view centred on the chosen country.
4. **Address search** is TIGER-shaped (house-number ranges by side). MapPoint's `GeoStreetFind`/`GeoStreetBody` may carry ranges, but until decoded, a European edition ships draw-only with street names, and Find limited to names.
5. **Help and layer copy** naming the region and supplier, in the honest-gaps style of the US years.

## 5. Phase B: decoding MapPoint Europe 2006

**Outcome: geometry, named objects, search index, labels, street names
and street pieces decode with certainty, in
MapPoint Europe 2006, Streets & Trips 2005 and 2009, and Expedia Streets 98
(1997) decodes completely, its address index included. Street labels reach
street geometry through a table read from each disc's `GeoTagDirType`;
every reference on all three discs lands inside its geometry, and the names
match open data at 81–96%. The 1997 street edition is built (§ 5.8): names,
road classes and address ranges, no directions (§ 5.10).**

The reader is `scripts/atlas/mappoint/mad.ts`. Its header names the
`Mobb200.dll` function behind each rule. The disc's own data files
(`EUR_CD.mad` sha256 `a976941f…8ba3`, `EUR_HD.mad` `08767eee…f217`) were
decoded statically: the engine DLL was decompiled with r2ghidra, and the
format's own counts were checked. The berrry-wine runner was not needed
and no fork change was made.

### 5.1 What the format is

| Piece | Where | Read by |
|---|---|---|
| Codebook at the head of every grid stream: canonical-Huffman tables (`{limit, base, length}` rows, u16 symbols) and descriptors (variants, post-filter mode, marker, modulus, table indexes, u16 phrases) | every `…Grid` stream | `0x6015969c` |
| Huffman symbol over little-endian u32 words read MSB first; a cell's ragged tail is moved to the high end of its last word | — | `0x6013493d`, `0x60134a40` |
| Section: `count` u16 (or byte) values from one descriptor, with 11/16-bit literals, runs, forward/backward copies, phrases, and running-sum or marker post-filters | — | `0x60134ab0`, `0x60134f10` |
| `INDX` cell index: cumulative last-cell ids, then 2 KiB pages of byte codes (sizes, empty runs, shared runs) | `GeoGemLookup`, `GeoObjLookup<lcid>`, `Find Ndx<lcid>`, … | `0x60142b9e` |
| Geometry cell: N geometries, object run codes (`object` = the cell that defines it, `sub` = its row there), parts per geometry, a type per part, vertex counts for flagged types, coordinates (interleaved or planar, second-order deltas) | `GeoGemGrid` | `0x6012e155` |
| Feature types: 400 records of 62 bytes; byte 3 is the vertex-count flag, bytes 14–61 the name ("Street", "Motorway - toll", "POI ATM") | `PDCAttribute` | `0x6017caf6` |
| Levels: 10 records `(max scale, min scale, shift)`; level k is 8 planes of 2^shift × 2^shift cells | `GeoFaceScale` | `0x60167800` |
| Projection: a cell spans (π/2)/n of longitude and latitude; vertex = corner + (x, y)/1023 of that; planes 0–3 are the longitude quadrants 0/90E, 90E/180 (mirrored), 90W/0 (mirrored), 180/90W; planes 4–7 are the southern ones | — | `0x601354f0`, `0x6012d870` |
| Named objects: K rows of u32 id, kind, u32 B (and C, D, E when B ≠ 0), and a UTF-16 name | `GeoObjGrid<lcid>` | `0x6013279c` |
| Search index: K rows of u32 id, two u16, three bytes, and NUL-terminated text (places, POIs, postcodes) | `Find Grid<lcid>` | `0x6012cb68` |

### 5.2 Verification

**Counts** (`bun scripts/atlas/mappoint/verify.ts <dir> EUR`; every one must hold or it exits 1):
- Every `INDX` page ends exactly on its declared last cell id.
- The 136,893 geometry blocks are contiguous from the codebook's end (81,601) to the stream's size (401,162,291 bytes).
- **Every one of the 136,893 geometry blocks decodes, and its bit stream ends inside its own last word.** That gives 28,031,396 parts and 363,482,529 vertices, 12,251,217 of them "Street" parts. Interleaved and planar coordinate sections and object run codes 0x100–0x107 all occur; 0x103 never does.
- For each of the five languages (0809, 0407, 040a, 040c, 0410), all 41,062 `GeoObjGrid` blocks decode exactly, each to 3,300,984 named objects. All 1,944–2,191 `Find Grid` blocks decode exactly, to 3.98–4.49 M rows each.
- **Every coordinate is cell-local (0..1023): none of the 363,482,529 is outside**, 45,678,533 of them in planar sections. This is the check that sees coordinate values; the exact-end check cannot tell interleaved from planar or a wrong delta rule, since both consume the same bits.
- **The object join holds for every part.** A geometry's `(object, sub)` is row `sub` of the object cell `object`. All 41,062 object cells the geometry references exist, and every referenced `sub` is below the cell's row count, in all five languages. In central Amsterdam that gives "Centraal Station", "Huis Met de Hoofden" and "Ouderkerk aan de Amstel".

**The same reader, unchanged, on the US** (Streets & Trips 2009, `USA01.08.23.37`, read straight off the NAS):
- 401 types, 29 tables.
- 581,060/581,060 geometry blocks decode exactly: 24.8 M parts, 307.1 M vertices.
- The blocks are contiguous to the stream's 385,853,858 bytes.
- 86,437 object blocks give 3,134,324 named objects.
- 2,101 Find blocks give 4,302,841 rows.
- No coordinate is outside 0..1023, and every referenced object row exists.

**Projection, inside the format** (`edges.ts`):
- Road parts clipped at a cell edge must meet their neighbour.
- With the engine's 1023 divisor, 86.1% of 5,455 edge endpoints around Amsterdam meet a neighbour's to 1e-9°. With 1024, 0% do. The rest are the box's own border cells and roads that really end there.
- Across the 0° seam (plane 0 against mirrored plane 2, London), 539 of 552 endpoints meet.
- **Planar cells.** The Amsterdam and London boxes hold none, so a box near Cannes (6.85–7.10 E, 43.55–43.75 N) was checked: 7 of its 12 cells are planar. There, 850 of 1,146 edge endpoints (74.2%) meet. Read as interleaved instead, only 130 of 575 do.

**Projection, against open data** (`nwb-check.ts`, NWB road sections from PDOK's WFS in EPSG:4326, so no RD conversion of ours is involved):

The WFS silently caps a large box at about 1,000 sections; `startIndex` paging returns the same set. So every box below is 0.01° × 0.005°, small enough to come back whole (254–370 sections). Distances are to the nearest segment of the other set:

| Box (E, N) | NWB sections | MapPoint → NWB: median, p90, ≤15 m | NWB → MapPoint: median, p90 | mean offset (E, N) |
|---|---|---|---|---|
| Amsterdam 4.890–4.900, 52.370–52.375 | 365 | 1.9 m, 5.3 m, 99.5% | 2.6 m, 10.0 m | −0.7 m, −0.1 m |
| Amsterdam 4.880–4.890, 52.360–52.365 | 254 | 1.6 m, 3.9 m, 96.8% | 3.0 m, 12.6 m | −0.4 m, −0.3 m |
| Amsterdam 4.910–4.920, 52.355–52.360 | 291 | 1.9 m, 5.1 m, 98.4% | 2.8 m, 7.3 m | −0.1 m, −0.8 m |
| Utrecht 5.110–5.120, 52.090–52.095 | 370 | 2.4 m, 10.3 m, 94.9% | 3.3 m, 9.6 m | 0.1 m, −0.3 m |
| Utrecht 5.120–5.130, 52.080–52.085 | 336 | 1.9 m, 4.6 m, 99.0% | 3.0 m, 11.0 m | −0.4 m, 0.1 m |

- **The mean offset is under a metre in every box, and there is no west–east trend.** So the datum is WGS84-compatible and the projection is right.
- The stored resolution at level 9 is 90°/1024/1023 ≈ 8.6e-5° (about 9.5 m of latitude), and the error is within that.
- NWB → MapPoint's p90 is higher than the other direction because NWB (2025) has paths and streets that a 2005 map does not.

### 5.3 Street names: in the street geometry's labels

Street geometry carries no names itself. In an Amsterdam box (4.6–5.2 E,
52.2–52.5 N), **every one of the 49,671 road parts points at a reserved
object** ("{RESERVED}Anonymous Road – …"), across all 21 road types.
`GeoObjGrid` names places, POIs and areas, but not roads.

The names reach the streets through `GeoTag`, the map's label stream (read
by `0x60125400`):
- **All of it decodes exactly**, with 0 failures:
  - Europe 2006: 77,252/77,252 blocks, 7,483,390 labels;
  - Streets & Trips 2005: 148,557/148,557 blocks, 7,274,123 labels.
- **A label** is its text (u16 characters; codes below 0x20 are route shields) with a list of references, grouped by a group number (`s3`).
- **A reference is a part index inside one geometry of the same cell.** That geometry is the anonymous-road object of the group's road category: in Europe, group 8 is "minor road", 5 "major road", 9 "track/trail".
- **Evidence** (`label-check.ts`): references are scored against every geometry in the cell, and a hit is an open-data road of the same name within 30 m of the referenced part.

| Cell | Group → geometry | Labels | Match | Runner-up |
|---|---|---|---|---|
| Amsterdam 1169135 (NWB) | 8 → minor road | 1,878 | 93.1% | 0.1% |
| | 5 → major road | 156 | 95.7% | 0.3% |
| | 4 → primary road | 43 | 85.4% | 0.8% |
| | 9 → track and trail | 451 | 81.0% | 0.2% |
| | 2 → major highway | 21 | 88.7% | 3.8% |
| | 10 → roundabout | 4 | 75.0% | 0.0% |
| Utrecht 1166066 (NWB) | 8 → minor road | 1,969 | 90.5% | 0.0% |
| | 5 → major road | 83 | 89.0% | 0.0% |
| Middletown CT 3141106, S&T 2005 (TIGER 2003 base names, 60 m) | 5 → street | 502 | 81.0% | 0.0% |
| | 4 → major road | 23 | 96.3% | 3.7% |

- **The order of a group's references was found by elimination**, and it is plain part order within that one geometry. Taking all street-class parts in cell order scores 6%. The difference is a single "Street – closed" part that belongs to the access-ramp geometry: index offset +1 scores 95%. Taking the group's own geometry removes that part.
- **The group → geometry table is read from the data, not fitted.** `GeoTagDirType` ends with a byte group count and one (u32 object, u16 sub) per group: the geometry whose parts that group's references index. It was found in Expedia 98's engine (`0x110206b4` reads it; `0x1102f32a` copies the 6 bytes into each group, § 5.5), and the 2004+ stream has the same tail after UTF-16 words (`readTagDirType`). The tables reproduce the fitted mapping above group for group:
  - Europe 2006 (14 groups): 1 primary road with limited access, 2 major highway without limited access, 3 secondary road with limited access, 4 primary road without limited access, 5 major road, 6 access ramp, 7 high-speed access ramp, 8 minor road, 9 track and trail, 10 roundabout, plus ferries, tramways and car trains.
  - US 2005 (12 groups): 3 primary road without limited access, 4 major road, 5 street, 7 access ramp (whose Middletown labels matched no TIGER name), plus interstates, highways, ramps, tracks, roundabouts and ferries.
  - **Every reference lands inside its group's geometry in the same cell**, on every disc: Europe 2006 12,408,501/12,408,501, Streets & Trips 2005 9,578,955/9,578,955, Expedia 98 6,403,974/6,403,974 (`verify.ts`). As a control, shifting Expedia 98's table by one group puts only 2.7% of references in range.
- The US 2005 label text holds the base name. Columns 5, 6 and 7 supply the type, prefix and suffix as one-based indexes into `GeoTagDirType` words. In cell 3141106, “Main” with (11, 7, 0) reads “S Main St” and (11, 5, 0) reads “E Main St”.

Other per-country streams, decoded exactly:
- `GeoStreetBodyGrid<geoid>` (`0x601334b5`) is a front-coded street-name dictionary: each name with the level-9 cells it occurs in, and per cell `(s7, s8)` u16 pairs. Each pair selects a geometry and consumes consecutive NP rows, as measured below.
  - Europe: 2,204,595 names across 16 countries.
  - US 2005: 1,880,120 names; Canada: 118,178.
- `GeoStreetNPGrid<geoid>` (`0x60134390`) is street pieces with house-number ranges: hundreds plus units, zigzag offsets, and odd/even rules (`0x60133da0`, `0x60133e30`).
  - Every European country decodes exactly: 945,714 pieces in the Netherlands, 4.38 M in Germany.
  - Canada 2005 decodes exactly (1,205,624).
  - **US 2005 decodes exactly in 4,875/4,875 blocks, giving 19,857,798 pieces** (§ 5.4).

**The European house-number join (#2524).** Read the name blocks in lookup order. Within each name, the body gives a level-9 cell and pairs. The first word of each pair indexes the country’s six-byte (object, sub) geometry table (offset at +4, length at +8 in GeoStCountryData). The second word counts consecutive rows of GeoStreetNPGrid. The NP cursor runs across block boundaries. Columns 1–3 of each row give the zero-based part within that geometry, the zero-based first vertex and the vertex count. Counting unnamed parts preserves this ordinal.

Across all 16 countries, the body consumes exactly 20,302,606 pieces. 20,302,490 (99.99943%) point to an existing part and an interval of at least two vertices wholly inside it. The Netherlands accounts for 945,709 of 945,714. The five exceptions include four absent parts and one too-short part. All 58,602 pieces in the cells touching the Amsterdam–Utrecht fixture fit. Reproduce with `bun scripts/atlas/mappoint/europe-address-check.ts <EUR MAD directory>`, optionally followed by a country geoid (`00b0` for the Netherlands). The check reads the source geometry without generating an edition.

In the 30-column layout, columns 7–10 give the first side’s start hundreds, units, signed change in hundreds, and end units. Column 18 changes the start hundreds for the other side. An explicit change consumes a row of 19–21. The 0xfa00 sentinel derives the opposite parity for same-parity endpoints, preserves a mixed-parity range and leaves an empty range empty. Columns 11 and 14–17 select the first side’s town and postcode dictionaries. Columns 22 and 25–28 inherit them on 0xfa00 and 0xffffffff respectively. Damrak’s final two vertices on the local carriageway carry 12 through 1 in Amsterdam, postcode district 1012.

**Handedness against NWB.** Use `nwb-address-check.ts <EUR MAD directory> <GeoJSON> west south east north` with the PDOK WFS `nwbwegen:wegvakken` layer in WGS84. For each numbered piece with the centre of its middle segment inside the box, take the closest same-label NWB segment within 30 m. Reverse the NWB sides when segment directions oppose. Compare nonzero per-side endpoints. The parity control further requires both NWB sides to have single and opposite parities.

| Box | NWB sections | Matched numbered runs | First side = left, discriminating sides | Same parity | Overlapping number ranges |
|---|---:|---:|---:|---:|---:|
| Amsterdam 4.890–4.900 E, 52.370–52.375 N | 365 | 230/231 | 154/156 | 256/258 | 258/263 |
| Utrecht 5.110–5.120 E, 52.090–52.095 N | 370 | 151/178 | 95/103 | 125/134 | 139/145 |

`Find Grid`'s framing is certain (every block exact), but its field meanings are not. Its rows look like front-coded fragments (" 8PB", "-le-Vieux", "Bank [10 Hart Street}").

### 5.4 Streets & Trips 2005 (US, data 2004)

The same reader opens it unchanged:
- **Geometry:** 370,749/370,749 blocks, 20.7 M parts, 226.7 M vertices, no coordinate out of range; every object reference resolves.
- **Objects and search:** 3,037,369 named objects; 2,011 Find blocks.
- **Labels and names:** as in § 5.3.

The group mapping is now read (§ 5.3). The vintage question is answered by
geometry: the share of its road vertices near TIGER 2003 lines (a session
script, not kept in the repo; level-9 road parts of 3×3 cells, the label-table
geometries only, distance to the nearest TIGER 2003 line):

| County | S&T 2005 → TIGER 2003, median | within 5 m | Expedia 98 → TIGER 1999, median | within 5 m |
|---|---|---|---|---|
| Travis TX (Austin) | 14.3 m | 19.0% | 2.5 m | 77.9% |
| Middlesex CT (Middletown) | 13.4 m | 21.8% | 2.4 m | 83.2% |
| Story IA (Ames, rural) | 2.1 m | 83.3% | 2.4 m | 83.6% |

The 2005 disc's metropolitan streets are not TIGER-shaped: they sit a
median 13–14 m from TIGER 2003, where Expedia 98's sit 2.4–2.5 m from
TIGER 1999. Its rural streets in Iowa follow TIGER closely. So the US data
is mixed: independently digitised (NAVTEQ, by the credits) in at least two
metropolitan counties, TIGER-derived (GDT) in the rural one. A 2004 edition
would not simply repeat TIGER 2003 in the cities. Its quantisation (one
unit is about 9.5 m at level 9) limits a vertex-to-vertex comparison, so
this rests on line distance, and three counties are a sample, not a map of
which supplier covers where.

**Address records.** The executable on the 2005 North American disc is
`MOBB110.dll`. Its routine at `0x60125e70` reads 17 descriptors for the US
grid. The 30-descriptor routine at `0x601262a0` reads Canada. In both, the
first side is built from hundreds, units and a signed change in hundreds.
The other side either carries its own values or inherits the first side
with an odd/even adjustment (`0x60125c10`, `0x60125ce0`).

Each US street-name dictionary entry lists cells. Within a cell, each
pair selects a geometry in the country table and consumes consecutive
house-number rows. The 6,162,764 pairs consume exactly 19,857,798 rows.
Each row gives the part ordinal and a vertex span. Two locality IDs select
five-byte records containing a 17-bit ZIP, a 15-bit town index and a state
byte. Locality 3918 resolves to Middletown, Connecticut, ZIP 06457. Address
types and directions come from separate country dictionaries.

Against TIGER 2003 in Middlesex County, comparing the nearest like-named
segment within 40 m, 4,621 of 5,306 runs with distinguishable TIGER side
parities put the first side on the left of the source vertex order. Numbers
rise the same way on 5,189 of 5,908 comparable matches. The Atlas adapter
uses that orientation and splits chains at the address-run boundaries.

The build uses `scripts/atlas/build-expedia-edition.mjs --streets-2004`
with the USA MAD files and the 2020 county boundary shapefile. The default
street choice uses the May 2004 data. NHPN remains the highway alternate
and supplies directions. The street disc has no routing graph.

The same topology check as § 5.10 (`expedia-topology.ts --streets-2004`)
finds 96.93% of road kilometres in Connecticut's largest connected piece
and 63.39% in Wyoming's. The minimum is 98%. Of apparent freeway
junctions, 188/214 (87.9%) in CT and 100/147 (68.0%) in WY lie near a
TIGER 1999 ramp, below the 90% minimum in both states. These checks use
the final address-split geometry. The separate NHPN map retains its own
routing eligibility.

The national ISO is 368,246,784 bytes (SHA-256
`f713edf2ea1a8b68c2bd040926bf32b507a351bc8f708a4d93ab25587b6a5766`).
It contains 8,719,160 road parts split into 17,695,471 chains in 50 states,
DC and Puerto Rico. Of these, 13,379,842 chains carry 25,936,032 side
ranges. The locality list has 23,598 entries. Both town and ZIP queries for
500 Main St return the same chain, side and coordinates in Middletown
(41.563044, −72.651144). The Connecticut fixture rebuilt byte-for-byte
with 285,451 side ranges across 233 towns. The search for
“1 Microsoft Way 98052” also resolves on the national disc. A probe for
“1600 Pennsylvania Ave NW 20500” returned no match.

### 5.5 Expedia Streets 98 (US, data 1997-06) and Automap 1996

Expedia 98's engine (`mapobj03.dll`, 1997-07-02) has its own codecs, all
now in `mad.ts` and checked by `verify.ts`:

- **Geometry** (`readTables97`, `readGeometryCell97`, `toLonLat97`): four shared Huffman tables at the head of `GeoGemGrid`, with raw symbols and no descriptors. A cell is a byte count, byte-coded object runs, then a bit stream (part counts, types, vertex counts, coordinates) rounded up to a word. Latitude first; the in-cell x is divided by ceil(1023·cos lat)/1023 (`0x11007b90`; the two constants at `0x11037240` are 1023 and 1/1023, and the function sets the FPU to round up with `_controlfp(0x200, 0x300)` before its `frndint`).
  - 180,642/180,642 blocks use exactly their bytes, contiguous to the stream's 257,817,685 bytes: 16.3 M parts, 164.8 M vertices, all x and y in 0..1023. The four copy codes (0x4ad–0x4b0) never fire in this data.
- **Flag 2 is raw deflate, per lookup block** (`inflateBlock97`). `0x11003c91` passes a block over 0x8000 bytes through as is; anything else goes to a zlib-style inflate (`0x11021503`; fixed tables built in `0x110223df`). Its stored blocks carry LEN only, no NLEN (`0x11021a00`); Automap 1996's are standard. Every block of `GeoObjGrid` and `GeoTag` on both discs, and of 1996's `GeoGemGrid`, inflates and ends exactly at its last byte; starting one byte late fails on every block.
- **Labels** (`readLabelCell97`, `0x1102f51c`): a name count and NUL-terminated names; per group a byte (the group) and a label count; per label a name index, a byte street type and a byte of prefix/suffix direction nibbles (each an index into `GeoTagDirType`'s words, joined with a space, `0x110205a4`), then its references, byte-coded as runs or skips (`0x1102f110`). 106,730/106,730 blocks exact, 5,301,821 labels.
- **The label-group table** (`readTagDirType97`): `GeoTagDirType` is "LXIF", a u16 length of NUL-terminated words, then a byte group count and one (u32 object, u16 sub) per group. Every one of the 6,403,974 references is inside its group's geometry in the same cell (§ 5.3).
- **Objects** (`readObjectCell97`, `0x11009b5b`/`0x110099cb`): a header of row count, names' byte total, ring and point counts; per row a length (or flag nibble then length), the name, a u32, then the flagged extras (a byte; a u16 and a point; rings of points). 43,602/43,602 blocks exact, 755,096 rows, every header count matching.
- **Road classes are read, not fitted.** Every road part belongs to one of 21 "{RESERVED}Anonymous Road – …" objects ("US Other – minor road", "US State Highway – major road", "US Interstates of the World", "US Turnpikes", …), so a part's class is its geometry's object name. The other 4.9 M line parts belong to 8,460 objects, the largest of them rivers, coastlines, boundaries, time zones and railways.
- **Names against TIGER 1999**, 30 m, base names, label table geometry (a session script, not kept in the repo; `verify.ts`'s reference check is the reproducible proof): streets 80.9–91.5% in Denver, Austin, Portland, Chicago, Ames and Middletown; major roads 84–97%. The same references on any other geometry of the cell score at most 1.4%. With the type and directions joined, 78–88%.
- **Coverage.** 60.4% of level-9 road parts have a label (6.1 M of 10.1 M). The rest have none in `GeoTag`, and `GeoStreetFind` does not name them either (§ 5.9).
- **Datum.** Road vertices sit a median 2.3–2.5 m from TIGER 1999 lines, with a mean offset under 0.7 m, in Portland, Denver, Austin and Middletown. NAD27 would put Portland about 90 m off, so the data is NAD83.
- **Levels.** Level 9 holds 9.5 M minor-road parts to level 8's 50 k. Level 8's road parts lie near level-9 roads (a median 13–21 m from a level-9 vertex in Middletown, Denver and Austin), so they look like a coarser display copy, but that level 9 alone is complete is not proven.
- **Seams.** Road endpoints meet their neighbour's across cell edges: north and south 97.5–100%, east and west 98.1–100% (Austin and Middletown, 5×5 cells). With round-to-nearest in place of the engine's round-up, half the east–west edges missed by exactly one unit (9.6 m); that is how the rounding mode was found.
- **`GeoStreetFind`** (the address index) is read in § 5.9. **Not read:** `Find Grid` (USSF.mad).

#### Automap Streets Plus 1997 Edition (SEUSS5, MOBB 2.0)

The CD map file is dated 8 August 1996. The installed software and readme are dated 13 December 1996. Those dates establish the compiler and product vintage only. The upstream survey dates and supplier are unconfirmed. The readme reserves rights to Microsoft and the credits refer to Microsoft and/or its suppliers. No redistribution grant for converted roads was identified. Only the reader, synthetic tests and aggregate measurements accompany the local build recipe.

MapObj01's object reader at `0x11011266` consumes a four-byte external ID when flag 1 is set and defaults the ID to zero otherwise. The 1997 reader consumes those bytes on every row. All 36,396 blocks end exactly with the 1996 rule, including 500,563 rows.

Geometry starts with the same object/subobject runs as Expedia. MapObj01 then reads byte-coded part counts, repeated draw types and vertex counts at `0x11015407`, `0x110154bc` and `0x1101558f`. A small count can share its byte with the next non-point part. Draw records are 31 bytes wide. Coordinates at `0x11015723` use absolute pairs of ten-bit values, signed nibble deltas and larger base-61 deltas. All 177,520 blocks end exactly at 16,235,012 parts and 164,259,490 vertices. All 105,875 label blocks decode. Every one of the 6,324,426 references indexes a part of the assigned geometry.

The address lookup has eight-byte geometry entries. The existing street-record reader consumes all 725,273 street chunks covering 127,920,046 bytes. Of 13,568,913 runs, two exceed their part's vertex count (138th in cell 2958921 and Beroon in cell 2959956). The builder omits those runs. Shifting each geometry index by one yields only 520,254 in-range runs.

**Independent name and position check.** Each row tests all local-street references (group 9) in the level-9 cell at the stated point. A hit requires the same normalized base name on a control segment within 30 m of the referenced part's middle vertex. The 1994 control is the local TIGER 94 geocoder edition. The 1999 control uses the county's RT1 and RT2. Substituting the best other geometry in each cell scored at most 0.1% for either control.

| City | Longitude, latitude | References | TIGER 1994 | TIGER 1999 |
|---|---|---:|---:|---:|
| Middletown | −72.65, 41.56 | 527 | 90.1% | 86.5% |
| Denver | −104.99, 39.74 | 953 | 95.9% | 83.6% |
| Portland | −122.67, 45.52 | 1,700 | 96.6% | 83.4% |
| Austin | −97.74, 30.27 | 1,429 | 92.4% | 91.9% |
| Ames | −93.62, 42.03 | 411 | 93.2% | 87.6% |
| Chicago | −87.63, 41.88 | 1,250 | 94.2% | 93.1% |

Reproduce with the two local MAD files, the unzipped county TIGER files, and the Atlas 1994 ISO:

```sh
bun scripts/atlas/mappoint/verify.ts "$mad" USS
bun scripts/atlas/mappoint/label-check.ts "$mad" USS - -72.65 41.56 tiger "$county/TGR09007"
bun scripts/atlas/mappoint/label-check.ts "$mad" USS - -72.65 41.56 tiger94 "$atlas1994"
bun scripts/atlas/build-expedia-edition.mjs --automap-1996 --mad "$mad" --counties "$countyShape" --out "$local/atlas-1996.iso"
```

The national disc retains the source coordinates and records its datum as **Unverified**. The build covers 50 states and DC. Fresh Setup disables the unpublished component. With only the 1995 highway disc installed, placing the year cursor on 1996 displays that 1995 map.

The local Middletown fixture contains 978 chains, 857 with addresses. The Atlas installer mounted it as `Atlas Sts 1996`, and the 1996 timeline selection displayed its streets. Routing is disabled. No original or converted map bytes accompany the package entry.

### 5.6 Next steps, in order

1. ~~Build the 1997 street edition from Expedia 98~~ (done, § 5.8). Streets with names and road classes from the data above, and no addresses until `GeoStreetFind` is read; routing only if a graph built from the joined seams checks out, on the DIME build's template (`build-dime-edition.mjs`, `TigerDiscBuild.addAssembled`). It needs a class scheme for the 21 road objects in `apps/atlas/tiger/classes.ts` (as DIME has), a state for each chain (from the disc's own state areas), and a catalog year that does not collide with the NHPN 1997 edition.
2. ~~Decode `GeoStreetFind`~~ (done, § 5.9; the edition has addresses, § 5.8; its roads do not route, § 5.10).
3. The US 2005 house-number grid and its name, geometry and locality joins are decoded (§ 5.4).
4. **Automap 1996:** resolve source survey vintage and redistribution rights before considering publication.

### 5.8 The 1997 street edition (atlas-1997-streets)

**Ruling (from the coordinator, 2026-11-24):** 1997's edition is the
Expedia Streets 98 street map. Street level beats highways only, and its data
dates from June 1997. The NHPN 1997 highway map stays reachable as 1997's
alternate. The catalog now holds alternates per year generically
(`ALTERNATE_EDITIONS`, `yearMaps`, `MapChoice.edition`). The Map drop-down
shows "1997 Streets (Expedia)" (the default) and "1997 Highways (NHPN)". The
package id is `atlas-1997-streets`; NHPN keeps `atlas-1997`.

The build is `scripts/atlas/build-expedia-edition.mjs` over
`scripts/atlas/mappoint/expedia.ts`:

- **Roads:** every level-9 part of the 21 "Anonymous Road" objects.
- **Classes:** `expediaRoadCode` turns the category names into draw codes. Interstates, turnpikes and any "primary road with limited access" are EXP-P; other primary roads EXP-S; major roads EXP-A; minor and local roads EXP (`apps/atlas/tiger/classes.ts` `EXPEDIA_DRAW_CODES`). Like DIME's codes, they set drawing only.
- **Chains:** each road part is split at the first and last vertex of every `GeoStreetFind` run on it (§ 5.9), so a chain carries one block's numbers.
- **Names:** from the labels through `GeoTagDirType` (§ 5.5); a chain with no label takes its run's street (with its type and directions). Other streets whose runs cover the chain are its alternate names (a route number on a named street), so Find finds the address under either. Parts with neither stay unnamed (§ 5.9).
- **Addresses:** each covering run of the chain's own street gives a range per side; side 0 is the right of the vertex order (§ 5.9). A chain cut from the middle of a longer run gets the run's numbers interpolated by distance and marked approximate. The ZIP is the run's; the place is its town (an index into the towns list). A side one below a side that starts at 0 (−1 → n) is not a range and is left out.
- **Towns:** each (state, town) the ranges name becomes a locality at the middle of its chains, so Find and the address search know the disc's towns.
- **States:** the 2020 Census county polygon that holds each part's middle vertex (`tl_2020_us_county`). Boundaries only; no other year's roads.
- **Alternates:** a year's alternates stand in for its default (in order) before an earlier year does, so a user with only NHPN 1997 installed, or with the street disc not yet published, keeps 1997's highways. Play and Compare see NHPN 1997 too.
- **Find:** the disc's towns (above), and its addresses by town or ZIP ("500 Main St, Middletown").
- **Routing:** none. The roads fail the topology measurement (§ 5.10), so the edition is non-routable, like 1980. NHPN 1997 keeps its directions.
- **Volume label:** "Atlas Sts 1997". Joliet keeps 16 characters of a volume id and the mount is named by it, so "Atlas Data 1997 Streets" mounted as "Atlas Data 1997", NHPN's mount.
- **The national disc:** `atlas-1997-streets.iso` is 361,496,576 bytes (345 MB), sha256 `3a3337b3013e35584d3f01f0a0b3e529e317b70b3302c38ffd8a64d98fad3157`.
  - It holds 10,324,997 road parts in 50 states and DC, split into 16,364,319 chains.
  - Named: 12,160,748 chains (74.3%); by road part the share is 59.3%, as before, because the named parts are the ones the address runs split. 5 chains are named by `GeoStreetFind` alone. Where a chain has a label and a run, the label's base name is a run's in 12,160,739 of 12,160,742.
  - Addresses: 9,380,225 chains carry 18,383,636 ranges; 21,532 towns.
  - By draw code: EXP-P 57,287; EXP-S 318,684; EXP-A 1,442,334; EXP 14,546,014.
  - 85 chains lie in no county (offshore, or over the border) and are left out; the six misfit runs (§ 5.9) are dropped.
  - The disc fits a CD. The initial macOS build took 15 minutes and peaked at 8.7 GB (9.2 GB resident by `time -l`). Measured 2026-12-07 in the 4,500 MiB `linux/arm64` container (`ubuntu:24.04` + Bun 1.4.2 + xorriso 1.5.6) at **`1,632 MiB` cgroup `anon` peak** (`1,682 MB` kernel peak RSS, 361,496,576 B payload verified byte-identical to `atlas-1997-streets` v2 except gzip OS byte 9) after streaming `GeoGemGrid`/`GeoTag`/`GeoObjGrid` reads, bounding `streetWriter` global `maxPending` at 100,000 chains with `setOverviewBatchRank`, and spooling the overview (#2551).
- **Fixture and pin:** Connecticut, `test-fixtures/atlas-1997-streets-ct.iso` with `test-fixtures/tiger/pins/atlas-1997-streets-ct.json`. 3.4 MB; two builds are byte-identical. It holds 73,380 road parts as 149,686 chains, 140,682 named (94%), 131,497 with 260,484 ranges, and 238 towns. `expedia-fixture.test.ts` searches "500 Main St, Middletown" and "500 Main St 06457" on it.

### 5.9 `GeoStreetFind` (1997): the address index

Read statically from `mapobj03.dll` with r2ghidra; no emulator run and no
fork change were needed. The readers are `readStreetFindLookup97`,
`forEachStreetFindSub97`, `readStreetFindRecords97` and
`readStreetFindChunk97` in `mad.ts`; `verify.ts` checks them on the whole
disc.

**`GeoStreetFindLookup`** (4,345,245 bytes, read by `fcn.1102c1a1`):
- A 0x58-byte header of u32s: `0x0deadace`; offset 0x58 and size 120 of the
  geometry table; the offsets of the street, place and state name lists; a
  0; offset and size of the street types; offset and size of the
  directions; then zeros.
- **The geometry table** (`this+0x158`): 20 rows of (u32 object, u16 sub).
  A record's geometry byte indexes it. They are 20 of the 22 geometries
  `GeoTagDirType`'s label groups name: 19 of the 21 road categories and
  the ferry routes.
- Zero padding to 0x658, then the NUL-separated street types (`""`, "Aly",
  "Anx", … 202 words) and directions (`""`, "N", "NE", … 9).
- **Three front-coded name lists** ("FLNI", `fcn.11003e10`): a 32-byte
  header (data offset, last id, block count, bytes of block-first prefixes),
  a u32 last id per block, the blocks' first-name prefixes, then 4 KiB
  blocks (`fcn.110041bf`). A block is a u32 and entries (`fcn.11003d78`): a
  byte whose high nibble is the characters kept from the previous name and
  whose low nibble is the new ones (15: the next byte), the new characters,
  and, in the street list, a varint (`fcn.11009b1d`); 0xff ends the block.
  - states: 52 (index 0 empty, then "AK" … "WY", DC included);
  - places: 29,162 town names;
  - **streets: 736,211 names in sorted order.**

**Piece 1 — the chunk byte ranges.** A street's varint is the byte length
of its chunk. `fcn.1102c2d0` adds the lengths up from each block's u32, and
the chunks are contiguous in name order: every block's u32 equals the sum
before it, and they end exactly at the stream's 129,700,789 bytes. There is
no separate 6-byte category table: the 6-byte rows are the geometry table
above.

**Piece 2 — a street id's name.** The id is the street's position in the
street list; its name is that entry (`fcn.11003eeb` walks the list by id).
`fcn.1102c961`'s search looks a typed name up in the same list.

**Piece 3 — a record's cell.** The running number a chunk's sub-chunks add
up (`fcn.1102d234`) is the **level-9 cell id**, not a street id. Record +6,
which the earlier notes took for a cell, is the **part index** inside the
record's geometry in that cell, and +8/+10 are a **vertex run** in that part
(first vertex, vertex count).

**A street's chunk** (`fcn.1102d737`) is sub-chunks of a cell delta (top
bits 01: four bytes & 0x3fffffff, else `fcn.11009b1d`), an `n15` byte length
and that many bytes of records. The record state is zeroed at each
sub-chunk (`fcn.1102ed40`). **A record** (`fcn.1102cf75`) is a flags byte,
then:
- a signed `n15` (low bit the sign) whose magnitude is the vertex count;
  when positive a signed vertex offset follows, added to the previous
  record's first + count − 1 unless flag 8 or 0x10 is set;
- flag 4: an `n15`, high byte prefix × 10 + suffix direction, low byte the
  street type;
- flag 8: a byte, the geometry (part reset to 0); flag 0x10: an `n15` added
  to the part;
- flags 0xc0: house numbers as zigzag varints (`fcn.1102d1fd`): side 0's
  from (relative to the previous side-0 midpoint, which flags 8 and 0x10
  reset) and to; 0x80 makes side 1 = side 0 + 1, 0xc0 side 0 − 1, 0x40 reads
  side 1;
- flags 3: when 1 a byte (state), then an `n15` (place) and a zigzag ZIP
  delta for side 0; flag 0x20 the same for side 1, else side 1 is side 0.

**Checks** (`verify.ts`, whole disc):
- All 5,002,695 sub-chunks and 13,510,334 records end exactly where their
  lengths say.
- Every sub-chunk's cell holds geometry, every record's geometry is in its
  cell, and **13,510,328 of 13,510,334 vertex runs lie inside their part**.
  The six that do not are named in `verify.ts`: each claims part 0 or 1 of
  geometry 0 with more vertices than the part has, and the build drops them.
- Control: the next geometry of the table fits 479,022 (3.5%).
- On the roads, runs tile their parts: of 6,128,164 parts with runs, all but
  10 are covered end to end, 912,037 with overlapping runs (a second name on
  the same road).

**Sides and numbers against TIGER 1999** (`address-check.ts`, 30 m, base
names; side 0 taken as the right of the vertex order):

| County | Runs near a named TIGER road | Same name | Side 0 = right | Numbers rise the same way | Range overlaps TIGER's side |
|---|---|---|---|---|---|
| Denver CO | 14,494 | 97.0% | 97.6% | 99.3% | 94.7% |
| Multnomah OR (Portland) | 27,674 | 96.4% | 96.4% | 98.5% | 96.1% |
| Cook IL (Chicago) | 103,897 | 93.5% | 95.6% | 97.0% | 95.2% |
| Travis TX (Austin) | 25,502 | 90.2% | 92.6% | 93.9% | 92.8% |
| Story IA (Ames) | 2,275 | 89.1% | 92.0% | 94.9% | 93.5% |
| Middlesex CT (Middletown) | 8,747 | 88.3% | 61.8% | 79.1% | 68.8% |

The numbers are the supplier's own, not TIGER's: Middletown's ranges are
often whole blocks ("2–98") where TIGER files the houses' range, so in
Connecticut the parity test is weak. The five other counties settle it.

**Names.** GeoStreetFind's names cover the same parts the labels do: of
10,331,804 road parts, 6,128,158 have a label and 6,128,164 have a run, and
6,128,165 have either. Where a chain has both, the label's base name is one
of its runs' names every time (140,682 of 140,682 in Connecticut). So
GeoStreetFind adds addresses, towns, ZIPs and second names (a route number
on a named street), not more named roads.

**The roads still unnamed.** 4,203,639 road parts have neither a label nor
a run, 4,202,445 of them "US Other – minor road" (the other 1,194: 614 major
roads, 373 minor local roads, 105 limited-access and 91 other primary
roads, 11 ferry routes). They are rural: spread across every state,
densest in the southern Appalachians, the Piedmont and the Texas hill
country, a few hundred per square degree. Against TIGER 1999 (the nearest
TIGER road within 30 m of a part's middle vertex):

| County | Unnamed parts | Near a TIGER road | That road is named |
|---|---|---|---|
| Middlesex CT | 982 | 402 | 28.9% |
| Denver CO | 820 | 306 | 31.7% |
| Travis TX | 3,847 | 1,227 | 26.5% |
| Multnomah OR | 2,841 | 987 | 24.6% |
| Cook IL | 4,231 | 2,422 | 40.4% |
| Story IA | 621 | 576 | 68.9% |
| Macon NC | 3,215 | 1,858 | 54.6% |
| Kerr TX | 3,692 | 2,346 | 15.8% |

Most unnamed parts lie on nothing TIGER files within 30 m, or on a road
TIGER 1999 leaves unnamed too; but a quarter to two thirds of those that do
meet a TIGER road meet a named one. Those names were in public data in
1999 and are not in Expedia 98. The edition draws them unnamed rather than
borrow another year's names.

### 5.10 The 1997 roads as a network: not routable

`expedia-topology.ts` measures the chains the build writes (road parts split
at every GeoStreetFind run's ends) with the NHPN editions' bars
(`scripts/atlas/nhpn/measure.ts`: 98% of km connected, 90% of freeway
junctions within 300 m of a TIGER 1999 ramp) and one more, noding: where a
chain ends on another chain, whether that is the other chain's end.

| | CT | WY | CONUS |
|---|---|---|---|
| Chains | 149,684 | 151,131 | 16,273,662 |
| Largest piece, share of km | 0.819 | 0.034 | 0.077 |
| Freeway junctions near a TIGER ramp | 147/179 (82.1%; base rate 55.2%) | 42/64 (65.6%; base 25.6%) | — |
| Freeway crossings with no node | 886 | 440 | — |
| Chain ends on another chain's end | 80.5% | 48.3% | — |
| Chain ends on another chain's inner vertex only | 4.9% | 30.2% | — |
| Chain ends on no other chain | 14.6% | 21.5% | — |

**Why it fails.** The parts are drawing lines. A part runs through
crossings without ending (30% of Wyoming's chain ends meet a road between
its ends), so the network falls apart into tens of thousands of pieces.
Splitting at the run ends helps only where a road has addresses.

**What repairs would give** (`--repair`, a what-if the build does not do):
splitting every chain at each inner vertex another chain ends on, and
joining ends within 3 µdeg across cell edges, raises the largest piece to
0.945 in CT and 0.946 in WY, still under 0.98. Freeway junctions near a ramp
fall to 80.4% and 75.6%: the new nodes include crossings that are not
interchanges. Joining ends across cell edges changes nothing (the ends that
meet no chain stay at 13%): the seams already meet exactly.

**Other fields looked for.** The parts carry a drawing type and their
vertices; the object rows a name, an external id and outline data. Neither
carries a level (overpass) or a one-way flag, so there is nothing to tell an
overpass from a crossing by.

So the 1997 street edition stays non-routable (`routable: false`), and
NHPN 1997 keeps 1997's directions.

### 5.11 Trip Planner 98 has a separate highway graph

**Decision (b) for [#2527](https://github.com/codebutler/yore/issues/2527).** Pursue an alternate 1997 highway edition. Trip Planner meets both topology bars in Connecticut and Wyoming and adds about 3,500 and 2,500 road km respectively over NHPN. Local street coverage rules out using it for general address-to-address directions on 1997 Streets. Building and route-testing the edition is tracked in [#2582](https://github.com/codebutler/yore/issues/2582).

**Source and structure.** The [catalogued TPUSA6.ISO](https://archive.org/details/microsoft-tripplanner-98-cd-rom-iso) is 576,608,256 bytes (MD5 `c283db5a38aa1293ddff9abbb4c01055`). In its `data/` directory, `mad.ts`'s `readDirectory` opens USA_CD, USA_HD and USAF as MOBB 3.0 (8, 11 and 6 streams). The routing layer has its own August 1997 files:

- `USARoute.NDX` indexes 2,102 blocks. Its node and edge counts sum to the two counts in `USARoute.DAT`: 316,227 nodes and 509,895 edge records across the disc.
- Each nine-byte DAT record supplies the opposite block (little-endian u16), opposite and local node numbers (u8), a length field (u16), a road class, another attribute and a final flag/ordinal byte. All endpoint references resolve. `USAGeom.DAT` supplies the node positions, then per-edge polylines in reverse record order within each block. Every decoded node block reproduces its four stored coordinate extrema. In CT and WY every empty shape has a corresponding shaped record with the same endpoints, class and length. The measurements count the shaped copy and retain parallel carriageways.
- The one-based classes index `USARoads.DAT` (66 entries). For the A1 test, classes 21–26 and 39–44 are the table's top two road categories. An independent check against 1999 TIGER A1 shape and end points puts 98–100% of CT endpoints of each observed class in those groups within 100 m. The dictionary (`USARoute.DCT`) includes exit and road names. The measurement does not need the variable-length attributes in `USARoute.VLF`.
- The graph distinguishes roads at the same location by node ID. Rounding to µdeg merges 18 pairs of distinct nodes in CT and four in WY. Use IDs for turns. The final DAT byte's high bit is a candidate direction flag: all 189 flagged CT records and 65 flagged WY records belong to the freeway classes. For example, WY block 241 has flagged, oppositely ordered 167→168 and 168→167 records on separate carriageway curves with different lengths. Confirm legal travel direction and turn restrictions before routing. No elevation field was established.

**Measurement.** Select each link by the midpoint of its two graph nodes in the CT or WY polygon in `apps/atlas/us.json`; this is an approximate state boundary. Keep the exact graph endpoints and the intermediate shape vertices. The shared-end, ramp and crossing rows below use the same µdeg keys, TIGER/Line 1999 A63 ramp points and sampling rules as §5.10. The native-ID row checks how many apparent freeway junctions survive when turns require a common graph node. NHPN uses its own state assignment; its reference values are in `scripts/atlas/nhpn/measurements.json`.

| Measure | Trip Planner CT | NHPN 1997 CT | Trip Planner WY | NHPN 1997 WY |
|---|---:|---:|---:|---:|
| Links | 5,036 | 1,388 | 3,272 | 848 |
| Road km | 7,697 | 4,221 | 13,237 | 10,775 |
| Largest component, share of km (bar 98%) | 99.85% | 99.95% | 99.89% | 99.61% |
| Freeway junctions within 300 m of a ramp (bar 90%) | 342/378 (90.48%) | 39/40 (97.50%) | 123/136 (90.44%) | 76/84 (90.48%) |
| Base rate at freeway shape points | 63.12% | 48.91% | 32.28% | 31.15% |
| Ramp hits using Trip Planner node IDs | 329/360 (91.39%) | — | 120/132 (90.91%) | — |
| Freeway crossings without a node | 176 | 3 | 22 | 0 |
| Ends on another end / inner vertex only / free | 9,974 / 0 / 98 | — | 6,356 / 0 / 188 | — |

**Can Streets use it?** In the committed CT Streets fixture, take the middle vertex (index ⌊point count / 2⌋) of every chain and measure to the closest Trip Planner segment, using a CT-local planar scale of 83,000 m/degree longitude and 111,100 m/degree latitude. Within 30 m are 753/771 EXP-P chains, 4,800/4,924 EXP-S and 17,756/18,622 EXP-A. Only **7,224/125,369 (5.8%)** of the local EXP chains meet that distance; even at 100 m only 19,408 (15.5%) do. Proximity at one vertex is already a generous screen for matching a whole street. The highway graph can locate many major roads on the Streets map, but it cannot supply the missing local turns.

To reproduce the graph measurements, extract the ISO's `data/` directory, then run from the repo root with the TIGER mirror containing `1999/TIGER1999/{CT,WY}`:

```sh
for state in CT WY; do
  python3 scripts/atlas/mappoint/trip-planner.py "$data_dir" "$state" > "/tmp/trip-$state.json"
  bun scripts/atlas/mappoint/trip-planner-check.ts "/tmp/trip-$state.json" "$state" "$tiger_mirror"
done
```

#### The 1997 Trip Planner highway edition (#2582)

The builder accepts the original TPUSA6 ISO and checks SHA-256 `c020c320f7e0a9f38b0ed1f12f4526e0a15ad0e0be4fbb2726a44f3bf84a9095` before extracting its six route files. The national edition selects the 50 US states and DC by the VLF region byte. The CT and WY measurement slices still use the polygons above, so their counts include some roads assigned to adjacent states on the CD.

**Names and costs.** Each VLF block has separate node and edge payload sizes. The edge entries follow the same reverse DAT order as the shapes. A single FF marks an absent entry. Otherwise a count precedes the road names, followed by a region byte, another attribute byte and either FF or two counted lists of strings. The variable-width integers point to the length byte of Windows-1252 strings at absolute offsets into DCT. All 509,895 edge records consume their blocks exactly and every referenced name starts on a dictionary boundary.

The DAT header stores two little-endian words at byte 524. The second divided by the first gives **65,535 / 5,197 metres per length unit**. Trip Planner's executable loads the ratio at 0x51aed9 and multiplies the edge length by it at 0x51b0c0. Its integer cost function at 0x519e20 computes `1 + floor((length × 2048) / (class speed × edge factor))`. The edge factor is DAT byte 7. The five category defaults in the CD’s road table are 105, 89, 72, 56 and 40. User speed preferences and the additional weighting in the cost function at 0x519e90 can change the original planner's choice of route.

**Direction and turn evidence.** At 0x51ad66 the executable files each nine-byte record in the adjacency list of its local node. At 0x51ada2 it skips insertion at the opposite node when the high bit of byte 8 is set. For cross-block links the other block supplies its own record where reverse travel is allowed. This matches the geometry of I-90 near Buffalo, Wyoming (241/165–166) and I-84 east of Hartford (525/43–48). Four opposing flagged pairs in CT and ten in WY have two shaped arcs between the same IDs. In every pair, following both records local-to-opposite traces the right-hand carriageways, as measured by the signed area of the loop.

A shared ID alone still permits illegal turns. Among the 31 CT and 12 WY native ramp-check misses, node 788/126 joins two SR-15 records and two Riversville Road records. The historical bridge carries the Merritt Parkway over Riversville Road, between the King Street and Round Hill Road interchanges. Node 581/88 joins I-80 and its south service road in Wyoming. The latter needs a site-specific check before accepting any turn there. Other misses include CT Route 9 at Washington Street in Middletown, where lack of a ramp is consistent with an at-grade intersection. The 300 m screen cannot classify all these junctions by itself. [Historic American Engineering Record](https://loc.gov/pictures/item/ct0486/) · [Connecticut DOT, Merritt Parkway landscape plan](https://portal.ct.gov/dot/-/media/dot/highway-operations-and-maintenance/ctdot-vegetation-management-guidelines-2024.pdf)

**Coverage.** The US regions contain 454,514 shaped roads on 310,685 native node IDs. They form 57 weak components with 98.7456% of the encoded road length in the largest. In the state-induced graphs Alaska has eight components (largest 69.39%), Hawaii six (44.11%). Across North America 64 empty class-zero records have zero length and distinct endpoint IDs at identical coordinates. They are excluded from the road totals. Ordinary empty reverse references resolve to shaped links. Some records in Quebec describe partial lines, beyond the extent of the US edition.

**Oracle and release decision.** As a negative control, CT and WY discs using the stock undirected NHPN-style builder passed the composite-versus-exhaustive oracle on 150 near and 150 far pairs per state. The control uses both directions even on the flagged I-90 carriageways and returned a 528.4 m shortest path from (−73.674761, 41.058142) to (−73.674202, 41.062876) over exactly two roads, SR-15 then Riversville Road. The WY run also reported 93 quickest and 65 shortest approximate over-budget legs. The display edition leaves directions disabled. Its `trip-links.tsv.gz` joins each packed street chain ID to its two GeoBlock endpoint IDs, source class, length, factor and flags. This preserves the original topology for further investigation while allowing the current street reader to draw the roads. The 1997 NHPN map continues to provide directions.

```sh
bun scripts/atlas/build-trip-planner-edition.ts TPUSA6.iso atlas-1997-trip.iso
bun scripts/atlas/mappoint/trip-disc-check.ts atlas-1997-trip.iso
python3 scripts/atlas/mappoint/trip-connectivity.py "$data_dir"
```

The national ISO is 32,309,248 bytes. Its SHA-256 is `666e30bab2d34877c868da1f25b4ad25d46f9cc8427da4582152108bc5671d7b`. Reading it through the Atlas street reader recovered all 454,514 chains, including 451,750 with names. Each state's road count matched the independent connectivity pass.

To reproduce the undirected control, run the builder on the `CT` and `WY` polygon slices in a scratch copy. Set the street builder to `junctions: "noded"` and the builder and disc metadata to `codes: "cfcc"`. Give road categories 1–2 class A1, category 3 class A2, and the rest class A3, with CFCCs A10, A20, and A30 respectively. Enable routing in the control metadata. Run `bun scripts/atlas/tiger/oracle-iso.ts <control.iso> --pairs 150` on each image. On the shipping slices the same command reports that the disc carries no routing data.

##### Directed controls and allowed turns

The TPUSA6 executable separates edge direction from changes between roads. In `automap6.exe` the adjacency iterator at 0x51a980 starts from a node ID and an index into its outgoing records. Its special recursion follows zero-length links. The search loop at 0x51de8f walks the node's adjacency, skips the entering record and records with DAT flag 0x40, and calculates the cost of a nonzero-length edge. None of the 509,895 on-disc records has 0x40 set. At 0x51df5d a change in the low six bits of byte 8 invokes an additional cost and search continues. Matching those bits would incorrectly reject real exits. This establishes what these fields do in this search path. No decoded field identifies a permitted incoming/outgoing pair at the bridge.

The VLF node section consumes all 316,227 entries in forward node order. FF is empty. Other entries have counted DCT names followed by three bytes, or five when the suffix starts FF FF. The probe retains the opaque suffix. All 2,102 block sizes match. At 788/126 the single name is **Riversville**, suffix 9B 04 5C. Another node carries the identical label and suffix. All four incident arms are unflagged, positive-length roads. The parkway arms to 788/122 and 663/135 have low bits 4, and the Riversville arms to 663/159 and 789/6 have 2. The road and bridge have distinct physical levels in the HAER record. [Riversville Road Bridge](https://loc.gov/pictures/item/ct0486/)

The August 1997 CD calls nodes 788/122, 663/135 and 663/99 SR-15 exits 27, 28 and 31. The original source also collapses genuine interchanges to shared nodes. The following positive controls use independent **1999 TIGER/Line** A63 chains. Their endpoints join the named roads or a contiguous ramp chain. Distance to a ramp alone would accept unrelated nearby crossings.

| Movement | Native junction | Independent TIGER TLID evidence |
|---|---|---|
| Merritt to Round Hill Road | 663/135 | 3255496 joins both roads in Fairfield County |
| Merritt to North Street | 663/99 | 3255622 joins the parkway to 3255620, which joins North Street |
| SR-25 to Daniels Farm Road | 660/152 | 3219460 joins Henry Mucci Highway to Daniels Farm Road |
| I-80 to CR-154 at Egbert | 707/47 | 160158477 joins I-80 to Egbert South Road |

Daniels Farm has an empty VLF node record and Egbert has a place label. Requiring an exit label would sever both transfers. At WY node 581/88 the label is I-80 Exit 136. That label alone cannot determine which movements the interchange provides. At the issue's bridge, splitting a native node by road class or low-bit value would also split the legal class-changing controls.

The directed qualification reads the scratch routable discs through the street reader, joins the native flags by packed chain ID and runs Atlas's stop-window and leg router. Local roads permit positive distance in source point order on a flagged chain. A contracted graph edge allows a direction only when every member permits it in its stored orientation. These control discs still use the stock coordinate-based node builder and Atlas class speeds. Their results qualify directional travel on the decoded geometry, not national turn legality or Trip Planner's original route costs.

| Directed control, shortest distance | CT I-84, 525/43→48 | WY I-90, 241/165→166 |
|---|---:|---:|
| Two interior stops in source order | 208.5 m | 1,241.0 m |
| Same stops swapped | 2,117.6 m | 5,324.5 m |

Both objectives also passed on the opposing carriageways. The reverse trips used the other carriageway between the two partial traversals. The production route client and module worker also read the original pair of I-84 lines as an experimental Detailed road shard in Chromium. The resulting itineraries measured 208.5 m and 2,119.4 m using that reader’s geometry lengths. These checks establish travel direction on each chain. A turnaround between carriageways at their shared end requires separate turn evidence.

The undirected controls again passed the stock 150 near and 150 far pair oracle per state. With the source flags applied, the same oracle had zero misses and zero mixed pairs in both states. CT had zero approximate legs. WY had 94 quickest and 65 shortest approximate legs, with maximum excesses of 7.05% and 8.32%. All four legal exit controls and both through roads at the bridge passed. **Every one of the eight directed transfers between the two roads at the bridge failed the prohibition, for both objectives.** The issue coordinates still produced 528.4 m in each direction. The CT qualification deliberately exits nonzero on these failures. Trip Planner remains display-only.

Run on the two scratch routable controls built above:

```sh
python3 -B scripts/atlas/mappoint/trip-node.py "$data_dir" 788/126 663/135 663/99 660/152 707/47 581/88
bun scripts/atlas/mappoint/trip-routing-check.ts CT-control.iso
bun scripts/atlas/mappoint/trip-routing-check.ts WY-control.iso
```


### 5.7 Earlier next steps (superseded by § 5.6)

1. **Decode `GeoStreetBodyGrid00b0` (Netherlands, 869 KB) and `GeoStreetNPGrid00b0` (5.5 MB)** with their readers above, and look for the key that a street part or the routing graph shares with them.
2. **If that join holds exactly,** for example every NWB `sttNaam` in the Amsterdam and Utrecht boxes matching the nearest MapPoint segment's name, build a `street`-format disc for the Netherlands. Its input would be level-9 road parts, rejoined across cell edges using the 1023-unit rule above.
3. **What the app needs before any European disc ships:** the items in § 4. A disc can be staged as a `--prerelease` release then, but not published while the app cannot show it.
4. **Streets & Trips 2009 already opens unchanged** (§ 5.2). The [European vintage audit](#microsoft-european-vintages-2528) verifies MapPoint Europe 2009 (`EU.ZE.CD.1109`). US 2005 (data 2004) fills a TIGER gap.


### Amsterdam–Utrecht source fixture (#2523)

The source window is 4.84–5.15° E and 52.07–52.40° N. The reader takes a
road part when its middle vertex is in the window, including the west and
south edges. It keeps the entire part. At a 0/1023 cell edge, two ends
join if they are the only two at that coordinate, come from different
cells and have the same category, draw type, names and index district.
Junctions with several possible continuations retain their original ends.

The fixture has 23,463 chains, 19,926 named. Its 8,807 street name and
district pairs include Damrak, represented by two ten-vertex parts. The
79 named places come from city, town and other-place point geometries
joined to the English object table. Districts are one-degree geographic
bins; a repeated name within one bin has a single Find result.

**Routing measurement.** The Amsterdam–Utrecht slice has 5,019 km in
12,819 components. The largest holds 4.62% of the kilometres (98% required).
Of 46,926 ends, 19,262 meet another end, 20,216 coincide only with an
interior vertex and 7,448 meet neither. The NHPN junction test finds
16/24 freeway junctions within 300 m of a Dutch road-register ramp
(66.7%, 90% required). The same test on every seventh freeway shape point
scores 42.9% over 536 points. These measurements rule out directions.

To repeat the ramp control, request the Rijkswaterstaat NWB-Wegen WFS
`nwbwegen:wegvakken` layer in EPSG:4326 GeoJSON from
`https://service.pdok.nl/rws/nwbwegen/wfs/v1_0`. Filter to
`bstCode IN ('AFR','OPR')` and the box 4.83–5.16° E, 52.065–52.405° N.
The 2026-11-30 query returned all 498 matching sections. The comparison
uses every vertex of these modern on- and off-ramps as an independent
control for the 2005 survey. Run
`bun scripts/atlas/mappoint/europe-topology.ts <MAD directory> <ramps.geojson>`.

### Building and checking the full Europe 2005 edition

On the owner's MapPoint Europe 2006 DVD, the English European data directory
contains `EUR_CD.mad` and `EUR_HD.mad`. The builder checks both SHA-256
digests before reading the survey. Run the verifier, builder and installed
layout reader with Bun and xorriso available.

```sh
bun scripts/atlas/mappoint/verify.ts "$mad_dir" EUR
bun scripts/atlas/build-mappoint-edition.ts "$mad_dir" atlas-europe-2005.iso
bun scripts/atlas/mappoint/europe-disc-check.ts atlas-europe-2005.iso
```

Append `--fixture` to the builder command to reproduce the Amsterdam–Utrecht
window. The checker compares the file size, hash, total chains and localities
with the build report, then opens the survey using the same street and Find
readers as Atlas. It checks which street Enter selects for Damrak and reads
both draw classes back from its home tile.

The full name file contains 4,073,959 distinct street and district pairs.
Its 170,868,619 gzip bytes expand to 736,549,128 UTF-8 bytes. Atlas streams
the JSON array through the routing worker in batches. It keeps coordinates
in numeric pages and sends the matching rows back to Find and Wren. A
headless run during the build took 36 seconds to open the name index and
0.59 seconds to find Damrak among 81 matching streets. Single-letter
`D` returned the first 50 of 1,949,297 street matches in 0.30 seconds.

All 16 street countries fit on one 470,220,800-byte CD image (448.44 MiB).
The writer produced 14,908,193 chains, 9,342,461 with names, and 272,686
locality records. SHA-256 of the edition without house-number ranges is
`b103d57279c922bb5f9cb0f03dfe88cf7277659e344650d415de6235c1c94d48`.

### Microsoft European vintages (#2528)

The year used by the local builder dates the paired CD and HD map files. The product label, map compilation date and supplier copyright can fall in three different years. Individual road survey dates are unknown. The builder selects a recipe by both SHA-256 digests. The data behind two pairs of product labels is identical.

| Product and media | MAD date | Container, tag (CD / HD streams) | Geometry blocks / parts / vertices | English objects / Find rows | GeoTag labels / resolved references |
|---|---|---|---:|---:|---:|
| MapPoint Europe 2009, NAS DVD | 2008-09-11 | 0x2711, EU.ZE.CD.1109 (134 / 49) | 359,779 / 33,805,933 / 427,224,254 | 3,911,989 / 5,114,608 | 8,888,234 / 15,348,767 |
| AutoRoute 2001, X05-38624/X05-38625 Archive ZIP | 2000-03-25 | 0x1f46, EU.ZE.0C.2403 (59 / 34) | 225,343 / 19,856,889 / 110,270,819 | 2,272,517 / 2,481,281 | 2,824,903 / 4,362,448 |
| AutoRoute 2003, two English ISOs | 2002-09-07 | 0x2329, EU.ZE.0C.0609 (140 / 45) | 86,583 / 15,945,795 / 199,731,837 | 2,692,119 / 3,196,170 | 4,436,938 / 7,064,382 |
| AutoRoute 2005, two English ISOs | 2004-05-22 | 0x2711, EU.ZE.CD.2205 (126 / 65) | 109,145 / 22,424,015 / 287,836,383 | 3,115,168 / 3,637,636 | 5,617,239 / 9,962,354 |
| AutoRoute 2006, MSDN X11-35106 and X11-35113 | 2005-07-26 | 0x2711, EU.ZE.CD.2307 (119 / 64) | 115,877 / 24,846,114 / 321,573,383 | 2,771,177 / 3,374,832 | 6,333,971 / 11,328,077 |
| AutoRoute 2007, MSDN X12-44013 | 2006-05-10 | 0x2711, EU.ZE.CD.0905 (134 / 49) | 136,893 / 28,031,396 / 363,482,529 | 3,300,984 / 3,979,511 | 7,483,390 / 12,408,501 |
| MapPoint 2001 Europe, X05-77751 | 2000-03-25 | 0x1f46, EU.ZE.0C.2403 (59 / 34) | Same pair as AutoRoute 2001 | 2,272,517 / 2,481,281 | 2,824,903 / 4,362,448 |
| MapPoint 2002 European Maps, X08-90757 and X08-90758 | 2001-04-05 | 0x2329, EU.ZE.0C.0504 (109 / 44) | 236,985 / 14,513,530 / 157,771,817 | 2,621,777 / 3,047,572 | 3,596,342 / 5,564,586 |

Every listed geometry block was contiguous and decoded, all coordinates fell within the cell grid, and every GeoTag reference resolved within the geometry identified by its GeoTagDirType group. The object joins and Find Grid framing were checked by language. English (0809) can reside entirely on the HD side. The verifier also consumes the country-specific GeoStreetBodyGrid names and GeoStreetNPGrid pieces. Counts of countries carrying those indexes are 3 (2000), 11 (2001), 15 (2002) and 16 for the later discs. This measures index availability. Atlas house-number joins have separate controls on the existing Europe 2005 pair.

The NAS `mpe2009.iso` SHA-256 is `308cfd86fe6944398750cbd7fadd641e7b661399fdb974a0e5b47f5faad60e6b`. Archive downloads matched the original-file SHA-1 values in their item metadata. Extract the two MADs into one directory as `EUR_CD.mad` and `EUR_HD.mad`; use writable scratch copies for Bun's memory mapping. For the X05-77751 and X08 images, extract 2,048 data bytes at offset 16 from each 2,448-byte MDF sector. The AutoRoute 2001 ZIP contains one GEO8EU MDF with both maps, using 2,352-byte sectors and the same offset. The AutoRoute 2006 English EXEs unpack as archives without running setup.

The catalogued `hcg-ar07.iso` matched its item SHA-1 `0362798cca0ba7e0694dcc9254d7c321e1300744`. Neither 7-Zip nor bsdtar could read a filesystem. The English MSDN DVD is the same length (1,473,855,488 bytes) with SHA-1 `2a7dfe7a5759a4e45ca60cf293368e41cdb8b741`. Its ARX_2007 UDF filesystem contains the exact CD and HD digests of MapPoint Europe 2006. That product therefore contributes the existing Europe 2005 survey. AutoRoute 2006 contributes a separate July compilation and receives a distinct local volume label. [MSDN AutoRoute 2007 item](https://archive.org/details/microsoft_autoroute_2007_from_msdn)

**Geometry controls.** In the Amsterdam window (4.890–4.900° E, 52.370–52.375° N), compare level-9 road vertices with the 365 NWB road sections returned by the Rijkswaterstaat WFS. In the larger window (4.6–5.2° E, 52.2–52.5° N), count road ends on a cell edge that meet an end from another cell within the script's nine-decimal coordinate key. The 0x1f46 row width is rounded up after cosine scaling. The 0x2329 and 0x2711 grids span 1,023 units in both axes.

| Compilation | Vertices in NWB window | Median / p90 distance to NWB | Edge ends matched / sampled | Amsterdam–Utrecht ISO chains / named / places |
|---|---:|---:|---:|---:|
| March 2000 | 300 | 1.9 / 5.7 m | 3,645 / 4,257 | 19,208 / 15,435 / 104 |
| April 2001 | 305 | 2.0 / 5.1 m | 3,591 / 4,187 | 19,685 / 15,897 / 134 |
| September 2002 | 327 | 2.0 / 5.3 m | 3,687 / 4,290 | 20,463 / 16,832 / 75 |
| May 2004 | 330 | 2.0 / 5.3 m | 3,809 / 4,449 | 22,401 / 18,775 / 55 |
| July 2005 (AutoRoute) | 368 | 1.9 / 5.3 m | 4,678 / 5,433 | 22,882 / 19,277 / 79 |
| May 2006 (existing 2005 edition) | 365 | 1.9 / 5.3 m | 4,695 / 5,455 | 43,187 / 39,651 / 119 |
| September 2008 | 380 | 1.9 / 5.3 m | 4,800 / 5,583 | 24,393 / 20,674 / 92 |

As a negative control, applying the cosine-scaled projection to the 0x2329 AutoRoute 2003 coordinates joins only 1,582 of the same 4,290 ends. Its reverse NWB median (NWB vertex to decoded road) rises from 3.1 m to 21.8 m. The March 2000 files show the opposite effect. Holding the endpoint sample fixed at the 3,013 ends where x or y equals 0 or 1023, the cosine-scaled projection joins 2,574 and the rectangular projection joins 1,511. Including the actual eastern edge of each cosine-scaled row gives the March result in the table.

Run the three existing builder and readback commands above with the chosen source directory and a distinct private output path. Add `--fixture` for the window in the table. The tile reader recovered both local and arterial segments for Damrak, the Amsterdam and Utrecht place entries, and each build's chain and place totals. The May 2006 source reproduces the checked-in addressed fixture byte for byte (SHA-256 `939ecd0c5a28e8c15d1dc8c54789b643834caef693681dc4d6d0042bce902683`). The added vintages offer street and place names. Directions and house-number lookup require separate validation.

```sh
bun scripts/atlas/mappoint/edges.ts "$mad_dir" 4.6 52.2 5.2 52.5
bun scripts/atlas/mappoint/nwb-check.ts "$mad_dir" "$nwb_geojson" 4.890 52.370 4.900 52.375
```

**Publication decision.** The following files are the agreements on the inspected products. None supplied clear permission to publish a converted street database. The local recipes contain fingerprints, code and aggregate results. The public catalogue keeps its existing editions.

| Product | On-disc terms examined | Relevant scope |
|---|---|---|
| MapPoint Europe 2009 | ME16eula.txt §3(a) | Internal, noncommercial map copying. Credits in MSM16EUR.dll include 2008 NAVTEQ and Tele Atlas and OS postcode data. |
| AutoRoute 2001 | ame8eula.txt | Single-computer licence, copyright and backup provisions. |
| AutoRoute 2003 | ar10eula.txt, permitted use of maps | Conditional printing and posting of up to 1,000 generated maps, with separate limits for POIs. |
| AutoRoute 2005 | AR12EULA.TXT, permitted use of maps | Conditional print copies and online posting of a given generated map or set of content. |
| AutoRoute 2006 | ar13eula.txt §3(a) | Internal, noncommercial map copying. |
| AutoRoute 2007 | AR14eula.txt §3(a), MSDN DVD | Internal, noncommercial map copying. The hcg image's terms could not be inspected. |
| MapPoint 2001 Europe | mpe8eula.txt, German edition | Licensed copies for application use, including specified network-storage and backup rights. |
| MapPoint 2002 European Maps | mpe9eula.txt §1 | Up to 1,000 copies of a given generated map and up to 1,000 generated maps online, with conditions. |


## CityDisc Nederland, Windows Service Release 2 (1996, #2531)

**Decision: no street-map edition.** CityDisc's finder decodes to 131,393 street entries in 348 named locality blocks. It can locate streets to roughly a city block in a historical control. An Atlas road layer needs the underlying road shapes. The validated records carry two XY pairs, often identical, and yield neither a vertex stream nor road connectivity.

**Source and date.** The Archive's `citydisc-nl/CITYDISC_NL.iso` is 687,214,592 bytes, SHA-256 `c3867226f2aa2b0eabd0e857eba7448467f7f2571df280f6db48312f53e52416`. Its SHA-1 matches the Archive manifest. The ISO 9660 volume `CITYDISC_NL` has 133 files. All ISO file dates read 12 December 1996. The application's help credits CityDisc (Tim Software BV / Triceratops BV, Den Haag), copyright 1996. The readme identifies Service Release 2. These establish the edition and publisher. Neither an upstream road survey supplier nor a road revision date was established. The four ancillary DBF update dates range from 10 May to 19 December 1996, so even the ISO timestamps cannot date every payload. [Archive manifest](https://archive.org/metadata/citydisc-nl) · [Full ISO inventory, including byte sizes and 2,048-byte sector addresses](../../../scripts/atlas/citydisc/iso-files.tsv)

**Storage and engine.** `CITYNL.EXE` is the native Win32 viewer. Its help describes zoom-dependent labelling. It imports Windows GDI polyline, polygon and bitmap functions. `FOTOS.IMG` (346,657,469 bytes) accompanies the exit-sign photo feature. `MAP.DAT` is 283,648,000 bytes. All 138,500 sectors have distinct SHA-256 hashes. Byte entropy ranges from 7.99967 to 7.99987 bits/byte in 271 consecutive chunks of up to 1 MiB. At 16 MiB intervals throughout it, all 17 one-MiB samples expanded to 1,048,902 bytes under zlib level 1. A full-file scan found zero JFIF, RIFF, PNG CR/LF or ZIP local-header signatures. Those tests leave the map codec and the vector/raster representation unresolved. No road-geometry blocks passed a decode. The InstallShield Z installer archive, four xBase tables with compound indexes and the following search blocks are distinct formats.

**Finder layout.** `INFDB.BLK` starts with a little-endian 16-bit directory count and 60-byte descriptors (50-byte name, 32-bit pool offset, 16-bit record count, 32-bit pool length in four-byte words). Each pool stores NUL-terminated strings in the viewer's substitution alphabet at executable file offset `0xd6240`, then one to four `cd` padding bytes. Each 16-byte index row has two 32-bit fields (relative string offset and type) and four 16-bit coordinate fields. The reader checks every string offset, terminator, translated character, padding span and record-table end against the next descriptor or EOF. Flipping the low bit of the final row’s string offset in a scratch copy makes the check fail in Zwolle. The 348 decoded names in the town selector match the 348 street directories in order.

| Measured across the disc | Count |
| --- | ---: |
| All blocks / all index rows | 355 / 143,812 |
| Hotels, petrol stations, roadside restaurants, exit texts | 2,208 / 795 / 153 / 1,771 |
| Postcode, general place and town-plan selection records | 3,792 / 3,352 / 348 |
| Unstarred (type 600) / starred (type 601) street entries | 113,756 / 17,637 |
| Entries with coincident XY pairs, unstarred / starred | 81,320 / 15,610 |

The help topic *Namen* explains that a star locates a street approximately when it is omitted from the drawn map. Every type 601 label ends in a star and every type 600 label lacks it. The town-block count measures finder coverage. Counting distinct cartographic sheets would require a map reader.

**Independent control.** Match the unstarred town/street pairs to Rijkswaterstaat's 1 January 1997 NWB `WPSNAAM` and `STT_NAAM` by lowercasing only. Of 113,756 unique pairs, 90,781 (79.8%) occur in the register, across 312 CityDisc localities. Spelling and locality boundaries affect exact matches. Fit CityDisc midpoints to NWB street bounding-box centres in RD New using alternating towns in alphabetical order and streets under 400 m in both NWB bounding-box dimensions. The fitted scales were +16.0002 and −15.9993 metres per unit. Using the rounded grid `E = 10000 + 16x`, `N = 620000 − 16y` on the other 155 towns gives 35,508 compact streets, median centre separation 37.3 m, 90th percentile 100.7 m. This validates search locations. The comparison has no observation of a CityDisc bend, junction or routable edge. [NWB reference date and acquisition](../../../scripts/atlas/nwb/README.md)

**Reproduce** with Python 3.10+, xorriso, and pyshp 3.1 for the independent comparison. The reader prints aggregates. A public edition would also need permission to reuse the data. The on-disc `LICENTIE.TXT`, under *Gebruiksrechten single-user versie*, expressly excludes extraction for creating or supplementing another database.

```sh
mkdir -p /tmp/citydisc-check
xorriso -osirrox on -indev CITYDISC_NL.iso \
  -extract /INFDB.BLK /tmp/citydisc-check/INFDB.BLK \
  -extract /CITYNL.EXE /tmp/citydisc-check/CITYNL.EXE
python3 scripts/atlas/citydisc/verify.py /tmp/citydisc-check --nwb /path/to/1997/Wegvakken
```
