# Atlas: commercial street-atlas CD-ROMs, surveyed and ranked

Status: survey (Phase A) done 2026-11-24. The Phase B decode attempt is in
§ 5. This document records what each disc holds, how that was established,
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

"Data present" means the item's original files include the disc image(s).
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

Against that sits decoding cost. The Microsoft family dominates for a
reason beyond any single disc. One decoder for the `GeoGemGrid` geometry
stream, which is shared from 1996 to 2009, would reach every Microsoft row
above: two Europe vintages on the NAS, MapPoint/AutoRoute Europe 2000–2006
on the Archive, and US 1995, 1996, 1997 and 2004.

| Rank | Source | Coverage | Data vintage | Supplier | Why |
|---|---|---|---|---|---|
| 1 | MapPoint Europe 2006 (NAS) | 16 countries, all streets | `EU.ZE.CD.0905`, data 2005 (file 2006-05) | NAVTEQ 2005; OS for GB | First non-US street map. On the NAS, and the oldest Europe disc held there. Engine `Mobb200.dll` is a modern 32-bit DLL that decompiles cleanly. |
| 2 | Automap Streets Plus 1997 Ed. (NAS `SEUSS5`) | USA streets | file 1996-08 | not stated | Fills the 1996 US gap. Oldest container variant (MOBB 2.0). |
| 3 | Expedia Streets 98 (NAS) | USA streets | file 1997-06 | not stated | Fills 1997. MOBB 3.0. |
| 4 | Streets & Trips 2005 (NAS) | USA, Canada streets | `NA.US.CD.2505`, 2004-05 | GDT 2003 + NAVTEQ 2004 | Fills 2004, a TIGER gap. Same 0x2711 container as rank 1. |
| 5 | Automap Streets 1995 (Archive) | USA streets | 1995 | not stated | Fills 1995. Container version unknown until opened. |
| 6 | MapPoint Europe 2009 (NAS) | 16 countries | `EU.ZE.CD.1109`, 2008 | NAVTEQ + Tele Atlas 2008 | Second Europe year; same container as rank 1. |
| 7 | MapPoint 2001 / 2002 Europe (Archive) | Europe | 2000, 2001 | not checked | Earlier Europe years, same family. |
| 8 | DeLorme Street Atlas USA 2.0–6.0 (Archive) | USA streets | 1993, 1995–98 | DeLorme (TIGER-derived) | Fills 1993–98 too, but a different format and engine. A second decode project. |
| 9 | CityDisc NL 1996 / ROUTE 66 Streets Benelux 1997 (Archive) | Netherlands / Benelux streets | 1996–97 | not checked | A pre-2000 Dutch street map, checkable against NWB. A third format. |
| 10 | Rand McNally StreetFinder 1996/97 (Archive) | USA streets | 1995–96 | not checked (Rand McNally/Etak era) | Fills 1995–96 as an independent source. Another format. |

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

See § 5 below (written as the work proceeds).
