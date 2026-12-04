# Australia, New Zealand and Africa

Part of the [CD-ROM map catalogue](../2026-11-24-atlas-cdrom-map-catalogue.md); legend and method are there.

| Year | Publisher | Product (gloss) | Coverage | Detail | Data / vintage | Discs | Formats | Availability | RE / docs | Prov |
|---|---|---|---|---|---|---|---|---|---|---|
| 1990 | Jim Butterfield | Road Route 1.6 Australia | Australia highways | M R | | floppy | | IA [`Road_Route_1.6_Australia_1990_Butterfield_Jim`](https://archive.org/details/Road_Route_1.6_Australia_1990_Butterfield_Jim) (no disc image) | | IA |
| 1994 | | Australian PhoneDisc (April 1994; October 1994) | Australia | H | | 1 CD | | IA [`australian-phonedisc-april-1994`](https://archive.org/details/australian-phonedisc-april-1994) ✓ 472 MB; IA [`1994.-australian.-phonedisc`](https://archive.org/details/1994.-australian.-phonedisc) ✓ 354 MB | see phonebook doc | IA |
| 1990s | AUSLIG / Geoscience Australia | GEODATA TOPO-250K (vector topography on CD) | Australia | V M | AUSLIG | several CD | | not found | | R |
| 1990s | Universal Publishers (UBD) | UBD Street Directory on CD (early editions) | Australian capitals | S A | UBD | | | not found | | Src (second pass) |
| 2006 | UBD | UBD 2006 Sydney Street Directory for PC, version 3 | Sydney, Central Coast, Hunter, Illawarra | S | Universal Publishers, main files 2005 | 1 CD | Roadnet raster and point finder | IA [`ubdsydneycd`](https://archive.org/details/ubdsydneycd) ✓ 431 MB | | IA |
| 1990s–2000s | Gregory's | Gregory's street directory on CD | Sydney, Melbourne, Brisbane | S A | Gregory's | | | not found | | R |
| 1990s–2000s | Melway | Melway on CD / Melway Digital | Melbourne | S A | Melway | | | not found | | R |
| 2000s | Sensis / Telstra | Whereis (web and navigation data; Honda nav DVDs later) | Australia | S A R | Sensis | DVD | | IA `b-100-au-1601` is 2026 | | R |
| 1990s | Wises / KiwiMaps | NZ street map CDs | New Zealand | S | | | | not found | | R |
| 2002 | Terralink | CD-ROM mapping product ("unique CD-Rom mapping product") | New Zealand | | Terralink (LINZ-derived) | CD | | not found | | Src ([Scoop 2002](https://www.scoop.co.nz/stories/BU0212/S00084/terralink-launches-unique-cd-rom-mapping-product.htm)) |
| 1990s | MapStudio | South Africa road / street atlas CD | South Africa | S | MapStudio | | | not found | | R |

## Second pass: library catalogues, magazine full text, more archive items

| Year | Publisher | Product (gloss) | Coverage | Detail | Data / vintage | Discs | Formats | Availability | RE / docs | Prov |
|---|---|---|---|---|---|---|---|---|---|---|
| 1996 | Melway (StreetSmart Perth) | first digitally produced street directory in Western Australia | Perth | S | | (print from digital) | | | | Src ([Wikipedia Melway Perth](https://en.wikipedia.org/wiki/Melway_Perth)) |
| ~1999 | UBD (Universal Publishers) | *UBD Refidex* CD-ROM by city (Adelaide 5th ed. 2003); *UBD Australian Cities CD-ROM* (1st ed.); *Regional Cities & Towns CD-ROM* (2nd ed.); *Australian City Streets DVD* (5th ed.) | Australian cities | S A | UBD | CD / DVD | | not found | | Src ([QBD](https://qbd.com.au/ubd-adelaide-2003-refidex-cd-rom-5-ed/various/9780731914777)) |
| 2001 | UBD | Sydney 2001 Street Directory on CD-ROM | Sydney | S | Universal Press, August 2000 | 1 CD | Roadnet raster and point finder | IA [`Sydney37`](https://archive.org/details/Sydney37) ✓ 448 MB | | IA |
| 2007 | Melway | eWay (electronic Melway, Brisway, Sydway, Melway Perth) | Melbourne, Brisbane, Sydney, Perth | S | Melway | | | not found | | Src ([Wikipedia Melway](https://en.wikipedia.org/wiki/Melway)) |

## UBD Sydney disc investigation (#2534)

**2001 Sydney: no public edition build.** This is a searchable raster directory. Its street index supplies a representative location for each street/locality entry. Map shapes and lettering are baked into the map tiles. The edition also includes 16 indexed-colour BMPs of facilities and interchanges. The licence identifies Universal Press Pty Ltd as map copyright holder and MetroView Systems Pty Ltd as software copyright holder. The installer launches the VB6 Metro32 application and includes Roadnet.dll. The CD was mastered on 24 August 2000. Map files are dated 4–22 August and street index files 23 August 2000. “2001” identifies the directory edition.

**2006 Sydney v3: no public edition build.** Australian City Streets Ver 3 Sydney includes Sydney and the Blue Mountains, Central Coast, Hunter/Newcastle and Illawarra/South Coast search data. The raster pyramid and street-finder record formats continue from 2001. It also includes vector *directory grid cells*, with page and grid references. The on-disc licence credits Universal Publishers Pty Ltd for map data and Manly Multimedia Pty Ltd for software. The application is VB6 with Roadnet.dll. The disc was mastered in October 2006, with October 2005 street indexes and map payloads, and September 2006 grid files. Some facility files go back to 2003. Neither edition supplies a uniform survey date.

**What the sources support.** Both support historical map display and named location lookup. Neither yielded street polylines, address ranges, graph edges, legal travel directions or routing costs. In v3 the application advertises separate activation for UBD Direct Professional Routing. The product's routing dialog and the DLL's route functions do not establish a routing dataset on this disc. A publishable raster/finder edition would require separate permission: the 2001 `licence32.rtf` clauses (a)–(f) and the v3 Australian City Streets licence embedded in `syd2006.exe` clauses (a)–(e) limit use to personal/internal purposes and restrict reformatting, integration, reverse engineering and supplying original or derived data to third parties. Both allow limited internal printing with attribution. Neither grants public Atlas distribution. No public edition follow-up on these terms.

### Media and files

| Archive image | Bytes | SHA-256 |
|---|---:|---|
| [Sydney37/Sydney37.iso](https://archive.org/details/Sydney37) | 448,235,520 | `e91727c0c5ce3cf7bb8e838f160381e6229142b5ac06845751ffe5718378a4cc` |
| [ubdsydneycd/SYDV3.ISO](https://archive.org/details/ubdsydneycd) | 430,899,200 | `5a772a5a502d72fc9acd72fbbfaff49040552f882c1bbdb1f908306d8728b79c` |

Both SHA-1 digests match their Archive manifests. The 2001 ISO has 39 files, including the InstallShield Z archive `_SETUP.1` (128 members). At root are `DISK.ID`, `DISK1.ID`, the four paired `.cmp/.off` filesets (`key`, `map`, `map1`, `map2`), `SETUP.{EXE,INI,INS,ISS,PDF,PKG}`, `UNSTUB.EXE`, `_INST32I.EX_`, `_ISDEL.EXE` and `_SETUP.{1,DLL,LIB}`. The remaining files are `Library/list` and the 16 BMPs it names: Darling Harbour, Eastern Distributor, Homebush Bay, Macquarie University, Moore Park, Star City, Sydney Airport (1–2), University of New South Wales, University of Sydney, University of Technology, University of Western Sydney (1–4) and Western Distributor. Installer group 1 contains the finder, suburb and facility indexes, group 2 the engine, and group 3 another copy of the map files.

The 2006 ISO has eight files: `0x0409.ini`, `Australian City Streets Ver 3 Sydney.msi`, `Autorun.inf`, `Data1.cab`, `Setup.ini`, `instmsia.exe`, `instmsiw.exe` and `setup.exe`. The Microsoft cabinet has 335 members. Keep the cabinet names when reproducing the counts below. Installer-renamed files in different directories can share a basename. The two editions have 39 and 152 facility CSV files respectively, separate from the street finder.

### Block and index checks

Each OFF file is a sequence of little-endian uint32 offsets. Each zoom level starts at zero and ends with its own CMP byte length. Add that length to the base for the next level. Adjacent offsets delimit one block, and the sum of the terminal offsets equals the CMP size. Each finer level contains four times as many blocks. V3's corresponding TXT files independently give the first four OFF/CMP level sizes and the full map dimensions. Even the single-value tiles carry their own codebook.

The [tile reader](../../../../scripts/atlas/ubd/tiles.cpp) reads the MSB-first Huffman alphabet (symbol list or presence bitmap) and explicit codewords, ending on symbol 256. The resulting byte stream uses Roadnet's four `comp4` forms: short single-byte run, long single-byte run, repeated byte sequence, and literals. It checks the prefix tree, bit and literal bounds, terminator, block extent, and exactly 4,096 expanded bytes per tile. The dimension/offset relationship on v3 is consistent with 64 × 64 byte tiles at the finest level. Palette assignment, row orientation and a georeferenced raster mosaic were outside the verified output.

| Disc | CMP/OFF pairs | Zoom levels per pair | Verified tiles | Single-value tiles |
|---|---:|---|---:|---:|
| 2001 | 4 | 5 for map, 3 for each other pair | 586,008 | 410,873 |
| 2006 | 12 | 5 | 3,560,381 | 2,884,991 |

The [index reader](../../../../scripts/atlas/ubd/verify.py) checks one padded 40-byte Windows-1252 street/locality label against each little-endian float32 easting/northing pair. Suburbs have quoted text names with optional postcode and parallel float32 E/N files. In 2001 the 27,112 `Streets.st` names have matching uint16 counts (`.ls`) and uint32 starts (`.lw`); their contiguous slices cover all 42,348 labels and every label has its group's prefix. Zero-based street record 7,580 repeats its easting as its northing (286,561); the geographic comparison excludes that record. In 2006, the 28-byte grid index records each reference five consecutive integer XY pairs in `grid.dat`. All 641,241 rings close and their min/max XY agree exactly with the index. The grid includes areas outside the street-finder coverage.

### Independent geographic checks

For each edition use its own Australian Bureau of Statistics State Suburbs boundaries. Match NSW polygon names in uppercase, removing the UBD postcode. For street points use the longest complete suburb suffix in the same directory. Count an entry once if any namesake polygon covers its point. Missing names, truncated labels, and different definitions of a suburb affect the denominators. The comparison tests two coordinate interpretations against GDA94 polygons. AMG66 zone 56 (EPSG:20256) gives more hits in every row than MGA94 zone 56 (EPSG:28356). This supports AMG66 for approximate lookup; it does not establish survey precision. [2001 ASGC boundaries](https://data.gov.au/data/dataset/asgc-2001-edition-boundaries) · [2006 ABS boundary release](https://www.abs.gov.au/AUSSTATS/abs@.nsf/DetailsPage/2923.0.30.0012006)

| Directory (CAB suffix) | Street points | ABS name matched | Inside MGA94 / AMG66 | Suburb points | ABS name matched | Inside MGA94 / AMG66 |
|---|---:|---:|---:|---:|---:|---:|
| 2001 Sydney | 42,348 | 38,717 | 30,283 / 35,115 | 766 | 516 | 447 / 453 |
| 2006 Central Coast (base) | 5,709 | 5,330 | 4,115 / 4,700 | 174 | 130 | 83 / 90 |
| 2006 Hunter (1) | 9,121 | 8,045 | 6,030 / 6,993 | 285 | 206 | 153 / 156 |
| 2006 Sydney (2) | 49,333 | 47,014 | 36,653 / 42,337 | 992 | 640 | 541 / 550 |
| 2006 Illawarra (3) | 4,719 | 4,347 | 3,526 / 3,898 | 138 | 84 | 57 / 59 |

A second control compares street names and distances to Geoscience Australia's 1:250,000 road lines. Select named features intersecting 149.8–152.3° E, 35.1–32.3° S, with both feature and attribute reliability years at or before the edition year. Expand Rd/St/Av/Hwy, match the entire uppercase road name and measure in AMG66 metres. Of the UBD points with a same-name GA road in the box, the counts within 250 m are **3/69** (2001), **114/240**, **264/646**, **673/1,782**, and **82/206** (v3 in table order). Names recur across the box and GA generalizes or omits local streets. In particular the 2001 result gives little independent street-level evidence. [GEODATA TOPO 250K Series 3, product 64058](https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/a05f7892-ecbd-7506-e044-00144fdd4fa6)

### Reproduce locally

Use Bash, 7-Zip, Deark, cabextract, C++17 and Python 3.10+ with pyproj, Shapely 2.1+ and pyshp 3.1. The reference run used pyproj 3.8.0, Shapely 2.2.0 and pyshp 3.1.11. Place both ISOs in an empty scratch directory. Set `repo` to the checkout and `controls` to a directory containing `asgc2001.gpkg` (SHA-256 `c94c4f17855a367ef7ab4024d7fe03a116b8634d93fcf46f04c19b11f4e658f0`), the extracted ABS 2006 region shapefile (`2923030001ssc06aaust.zip`, SHA-256 `08172435f0edeeb4676cda21f68e9f8009a7128a3d8704498662884176be413b`), and GA's extracted `Vector_data/Transport/roads.*`. The readers print aggregates and fail on broken structural invariants.

```bash
set -eu
shasum -a 256 Sydney37.iso SYDV3.ISO
7z x -odisc01 Sydney37.iso
7z x -odisc06 SYDV3.ISO
mkdir payload01
(cd payload01 && deark -m is_z -opt filenamesfromfile=1 ../disc01/_SETUP.1)
cabextract -d payload06 disc06/Data1.cab
c++ -O2 -std=c++17 "$repo/scripts/atlas/ubd/tiles.cpp" -o tiles
for f in disc01/*.off payload06/*.off*; do
    ./tiles "$f" "${f/.off/.cmp}"
done
roads="$controls/Vector_data/Transport/roads.shp"
python3 "$repo/scripts/atlas/ubd/verify.py" 2001 payload01 "$controls/asgc2001.gpkg" "$roads"
python3 "$repo/scripts/atlas/ubd/verify.py" 2006 payload06 "$controls/SSC06aAUST_region.shp" "$roads"
```
