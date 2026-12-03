# Garmin MapSource City Select readback (#2530)

**Leave all three Atlas street editions unbuilt.** Each two-disc set contains a readable vector overview, a search index and individually catalogued street-detail IMG tiles. The TDB catalogues identify the supplier and tile contents. The overviews support named city and generalized line geometry checks. The product lock applies to detail tiles, and the cartographic licenses restrict republication. No edition build ticket follows from the overview decode.

## Source media

The byte count and SHA-1 of each whole image matched its Internet Archive file manifest. SHA-256 below is independently computed over the same bytes. The [inventory](mapsource-inventory.tsv) gives the image, byte length and path of every regular file in the ISO directory trees.

| Image and source | Bytes | SHA-256 | Files |
|---|---:|---|---:|
| [EURO_CS1.ISO](https://archive.org/details/euro-cs) | 682,348,544 | `2928c82f255546478dd689fa9674b773a8c2ae3abc02da047e9eff2a71b7a4f8` | 17 |
| [EURO_CS2.ISO](https://archive.org/details/euro-cs) | 94,337,024 | `e39f514c9a07f82102793d79dd459d33766ab51a5d66be60c207e5778df4cbf2` | 1 |
| [NA_CS_401_1.iso](https://archive.org/details/Garmin_MapSource_City_Select_North_America_v4.01) | 681,975,808 | `82a935693475d7260d584f79b225d13f8fb422dccdc986461d711cf655250edc` | 16 |
| [NA_CS_401_2.iso](https://archive.org/details/Garmin_MapSource_City_Select_North_America_v4.01) | 471,336,960 | `127b81e14e5095567aa4f885be996de09e2bcb05251ee02fad64bee022a47380` | 1 |
| [NA_CS1.iso](https://archive.org/details/na_cs) | 681,973,760 | `5bc7fa6bcfb6fb9e68e5d38421c551f8c70a7932db1565d491716ca085f716a7` | 27 |
| [NA_CS2.iso](https://archive.org/details/na_cs) | 636,964,864 | `3cf124ff941e4f7aad14cd7d1d72d3e1ff56dcfa4c7db75cdf224c6c428367e6` | 2 |

**Two stored files are short on North America v4.01.** The directory on disc 1 puts UnitCode/UPDATER.EXE at sector 332,788. Its declared 520,192 bytes extend 94,208 bytes beyond EOF. On disc 2, data3.cab begins at sector 44. Only 471,246,848 of its declared 471,336,304 bytes are present. The sector size is 2,048 bytes. Unshield reports one failed member, 00022536.img (3,018,752 bytes). The TDB identifies it as Mississauga, Ontario, internal member ID I043264E. Its detail flag and geometry remain unknown. The inventory uses declared sizes. The hashes pin these exact incomplete dumps.

## Product, supplier and dates

| Product as identified on disc | Evidence of cartographic origin | Map and media dates | Atlas decision |
|---|---|---|---|
| European City Select v4.00 | TDB credits Navigation Technologies B.V. and AND Data Ireland. Country credits include Ordnance Survey, IGN France (Géoroute and BD Carto), the Swedish National Land Survey, Swiss federal mapping, Spain's CNIG and the Norwegian Mapping Authority. The product has six unlock regions. | Detail TRE headers October 12–16, 2001. Overview October 16, 2001. Both discs mastered October 17. The NavTech credit spans 1993–2001. | No build. Locked detail, personal or internal-use map terms. |
| North American City Select v4.01 | Navigation Technologies, Inc., © 2002. The TDB credits Canadian federal and Ontario sources. Seven unlock regions. | Detail TRE headers May 10–16, 2002 (697 recovered tiles). Overview May 13, 2002. Both volumes have May 21 UTC creation times. | No build. Locked detail, personal or internal-use map terms. |
| City Select North America v6 | NAVTEQ © 2004, Canadian federal and Ontario credits. Seven unlock regions, including Alaska/Hawaii and Canada. | Detail TRE headers May 19–June 4, 2004. Overview May 19. Installer assembled August 26. Both volumes mastered October 22. | No build. Locked detail, personal non-commercial use only. |

The header dates describe compiled files. The reviewed credits give no uniform street-survey or supplier extract date. The US media establish a commercial supplier independent of the Census Bureau. Individual street lineage remains unknown. The terms in each cabinet's English `license.txt` cover the cartographic database. None grants permission to distribute its geometry as an Atlas database.

## Structure and checks

The earlier discs carry InstallShield 6 cabinets (version word 0x0100600c, chunked DEFLATE). The v6 MSI uses three MSZIP cabinets, including the continuation Data11.cab on disc 2. Many v6 cabinet entries have installer-generated names. Matching the internal IMG member names and lengths against the TDB avoids depending on filenames. Inside the installer, MapSource uses the Garmin IMG block filesystem, with TRE for spatial subdivisions, RGN for vector records, LBL for labels, NET and NOD for road network data. RGN line geometry uses bit-packed coordinate deltas relative to subdivision coordinates. The MDR/MDX search index is separate. See the [IMG subfile reference](https://ge0mlib.com/papers/File_Formats/rvrs/Garmin_IMG_Subfiles.pdf) and [mkgmap](https://www.mkgmap.org.uk/).

The [catalogue reader](../../../../scripts/atlas/mapsource/verify.py) consumes every length-framed TDB record, verifies its terminal CRC-32, checks ordered tile bounds and compares each recovered detail tile’s member names and byte lengths with its TDB record. The reader checks each member’s allocated block count against its length. It also checks that block references are in range, distinct within the image and recorded in consecutive directory parts. The common TRE header supplies the compilation date and lock flag. All three overview flags are zero. As negative controls, changing one product-name byte in a copy of the v6 TDB failed the CRC check, and duplicating an allocation entry in a copy of the v6 overview failed the overlap check.

| Release | Detail records matched to IMG | Allocated detail blocks checked | Detail TRE flag |
|---|---:|---:|---|
| Europe v4.00 | 614 | 882,516 | 0x80 on all 614 |
| North America v4.01 | 697 of 698 | 1,069,139 | 0x80 on all 697 recovered |
| North America v6 | 1,073 | 1,336,260 | 0x80 on all 1,073 |

The [overview reader](../../../../scripts/atlas/mapsource/Overview.java) uses mkgmap r4924. For every subdivision at every zoom, the decoded point, line and polygon categories must exactly match the TRE presence bits. It checks every decoded point and path vertex for legal longitude and latitude. The table counts level 2 (17-bit precision), the finest overview level. The subdivision column includes all zooms. Coarser zooms repeat some features.

| Release | Subdivisions checked | Points | Polylines | Polygons | Lines with road type 0x01–0x0c |
|---|---:|---:|---:|---:|---:|
| Europe v4.00 | 6,899 | 91,011 | 125,132 | 16,429 | 110,101 |
| North America v4.01 | 15,412 | 95,191 | 77,680 | 32,869 | 75,847 |
| North America v6 | 2,820 | 105,016 | 66,378 | 34,875 | 65,380 |

mkgmap returned zero nonblank direct labels on those road lines in all three products. Street-level alignment, address ranges and routability remain unverified.

## Independent geographic controls

At level 2 the check selects the closest decoded point with the same case-insensitive name and requires a distance under 15 km. Municipal internal points, statistical label positions and cartographic city symbols can differ within a city. These are small, explicitly selected samples.

- **Europe (7/7).** Against Eurostat's 2001 Urban Audit city label points (WGS84), the distances in km were Berlin 2.54, Dublin 0.50, Lisboa 0.07, Madrid 2.76, Roma 2.75, Paris 1.09 and Stockholm 2.44. [GISCO 2001 source](https://gisco-services.ec.europa.eu/distribution/v2/urau/geojson/URAU_CITY_LB_2001_4326.geojson).
- **North America (6/6 on each release).** The 2000 Census Gazetteer's place internal points gave San Diego 7.42, Denver 2.67, Miami 6.59, Boston 4.83 and Seattle 2.53 km. The Canadian capital point in CShapes 2.0 for the period containing 2002 and 2004 gave Ottawa 0.25 km. Both overviews returned the same distances to two decimals. CShapes is a retrospective historical control. [Census places2k](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/places2k.zip) and [ETH CShapes](https://icr.ethz.ch/data/cshapes/CShapes-2.0.geojson).

### Freeway geometry

The road check measures the distance from each independent start vertex to the nearest decoded level-2 type 0x01 segment. It counts samples under 1 km. This tests absolute line placement. Parallel carriageways or a different freeway can supply the nearest segment. The TSVs preserve the source feature IDs.

| Register | Road | Distances, metres |
|---|---|---|
| Dutch NWB, January 1, 2001 | RW1 | 69, 74, 19 |
| | RW2 | 39, 89, 18 |
| | RW4 | **4,225**, 153, 56 |
| King County TIGER/Line, 2002 (same result for both North America releases) | I-5 | 29, 30, 27 |
| | I-90 | 57, 41, 33 |
| | I-405 | 241, 57, 34 |

Europe had 8/9 samples within 1 km, including one 4.23 km miss on RW4 (WVK_ID 155187033). Each North America release had 9/9 within 241 m. The miss alone does not distinguish generalization, road classification or source differences.

The Dutch selection uses the first SHP vertex for main carriageways (WEGBEHSRT R, BST_CODE HR, WEGNR_AW RW1/RW2/RW4). Sort each group's (RD northing, easting, WVK_ID) tuples and select zero-based indices floor(n/4), floor(n/2), floor(3n/4). The groups contain 260, 412 and 237 sections. Convert RD New with the repo's [projection](../../../../scripts/atlas/nwb/projection.ts). The 819,272 SHP and DBF rows correspond by record number. Their SHA-256 values are 984d17386ae0e2543882a5e808b38fdf882f76a27fe9d938eed338bdb336dd82 and a1406abd392a3f12c037326dd5856e494a302c69be05ec3e03782931a46fdbb6. [Rijkswaterstaat Wegvakken](https://downloads.rijkswaterstaatdata.nl/nwb-wegen/geogegevens/shapefile/Nederland_totaal/01-01-2001/Wegvakken/).

For King County, filter TGR53033.RT1 to A1-series CFCC and the three exact FENAME values in the table. Apply the same quartile indices sorted by (start latitude, start longitude, TLID). There were 322, 314 and 198 records. The source ZIP has SHA-256 ec2f2b53a340f2151d9e54583fdc092d74b82d150435104c26e0883128fb91f3. [2002 TIGER/Line county archive](https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/TIGER2002/53_WA/tgr53033.zip).

## Reproduction

1. Fetch the two ISO files from each linked item. Compare whole-file lengths and SHA-1 to the item's /metadata response, then run `shasum -a 256` and `7z l -slt` on each ISO. Inventory rows use the Size and Path fields where Folder is minus.
2. Use `7z x` on both discs of one release into the same temporary directory. For the two v4 products run `unshield -d files x DATA1.CAB` (lowercase `data1.cab` for North America). On a case-sensitive filesystem use lowercase names (data1.cab, data1.hdr, data2.cab, data3.cab) and pass data1.cab to unshield. For v6 run `cabextract -d files Data1.cab Data2.cab` with Data11.cab alongside. For v4.01, 7z reports unexpected EOF on both discs. Keep the partial data3.cab extracted by 7z. Unshield reports the one failed member described above. These checks used [unshield 1.6.2](https://github.com/twogood/unshield/releases/tag/1.6.2).
3. From the repository root run `python3 scripts/atlas/mapsource/verify.py TDB files` with the extracted product TDB path. For v4 it lives under Tdb_Files. For v6 it is files/CSNA6.tdb. For the v4.01 dump append `--missing I043264E` to require exactly the documented missing member. The default requires every member.
4. Unzip [mkgmap r4924](https://www.mkgmap.org.uk/download/mkgmap-r4924.zip) (SHA-256 b2170799b61a95d4fc258e8e4fb4e21396809e0390789178f94c77109f8e0d84). Run the command below with Java 17+ from the repo, substituting the jar location, overview and control file. Use the matching Basemaps/CitySelectEurope.img, Basemaps/cityselectv401.img or CSNA6.img. The control TSVs contain independent source labels, latitudes and longitudes.

```sh
java -cp '/tmp/mkgmap-r4924/mkgmap.jar:/tmp/mkgmap-r4924/lib/*' \
  scripts/atlas/mapsource/Overview.java "$overview" scripts/atlas/mapsource/eu.tsv scripts/atlas/mapsource/nwb-2001.tsv
# For North America use na.tsv and king-2002.tsv from the same directory.
```
