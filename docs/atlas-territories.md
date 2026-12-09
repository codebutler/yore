# TIGER territory coverage

**Issue:** #2539

## Source inventory

The Census release listings, checked on 2026-11-29 with the UChicago and local mirrors for nested EDGES files, gave the same county-equivalent FIPS sets for all five inhabited territories in the following Atlas sources. The counts refer to source geography. Each edition needs separate checks for coordinate reference systems, usable streets, addresses and national ISO size before publication.

| Census release | Listing checked | American Samoa (60) | Guam (66) | Northern Mariana Islands (69) | Puerto Rico (72) | U.S. Virgin Islands (78) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 1992, 1999, 2000, 2002, 2003, 2005 SE, 2006 SE | County ZIP names in each territory directory | 5 | 1 | 4 | 78 | 3 |
| 2007 FE, 2008, 2009 | EDGES ZIP within each county directory | 5 | 1 | 4 | 78 | 3 |
| 2010 through 2025 inclusive | County EDGES ZIP names in each year's EDGES listing | 5 | 1 | 4 | 78 | 3 |

The release root names are in `scripts/atlas/tiger/sources.ts` and `shp-years.ts`. The individual county codes are in `expected-counties.ts`. Select a territory explicitly with the builder's `--states` option. Use `--states all,60,66,69,72,78` for a national CD trial with all five territories. The historic `--states all` selection covers the 50 states and DC. [Census archive](https://www2.census.gov/geo/tiger/)

## Local verification

| Guam test disc | Roads | Find | Route | Address entries | ISO bytes |
| --- | ---: | --- | --- | ---: | ---: |
| 2000 | 18,913 | Hagåtña, Guam | Hagåtña to Tamuning, 22 itinerary steps | 0 | 655,360 |
| 2020 | 18,771 | Hagåtña, Guam | Hagåtña to Tamuning, 11 itinerary steps | 0 | 655,360 |

The 2000 Guam county archive has 22,903 RT1 records, all with blank primary address ranges, and no RT6 supplemental ranges. The 2020 ADDR and ADDRFEAT directories have no Guam file. Both disc measurements above are for Guam alone. [Guam 2000 archive](https://www2.census.gov/geo/tiger/tiger2k/gu/tgr66010.zip) · [2020 ADDR listing](https://www2.census.gov/geo/tiger/TIGER2020/ADDR/) · [2020 ADDRFEAT listing](https://www2.census.gov/geo/tiger/TIGER2020/ADDRFEAT/)

Guam's Bureau of Statistics and Plans (BSP) inventories an original 2000 dataset called `geo_roads_original` separately from the files adjusted in 2005. Its catalog identifies the original as incomplete. We found neither the original download with verifiable metadata nor redistribution terms for that version. [Guam Spatial Data Infrastructure, Appendix J, pp. 89–90](https://bsp.guam.gov/wp-bsp-content/uploads/2017/04/GSDI.pdf)

For 2020 there is a specific supplemental candidate. The BSP GISGCMP Streets service reports a data edit date of 2019-04-01. Of 7,882 segments, 5,408 have at least one positive left or right address endpoint. In Hagåtña, feature 260 has prefix W and odd numbers 221–239 on Chalan Santo Papa. Number 223 falls alongside 2020 TIGER chain 204539885. Feature 208 also includes 223 but has prefix E and lies more than 350 m from the post office. A 2018 OpenStreetMap point and the federal designation corroborate the postal address. These comparisons were made against the sources. The two built ISOs still have zero Guam address entries. [BSP street layer](https://services2.arcgis.com/FPJlJZYRsD8OhCWA/arcgis/rest/services/GISGCMP/FeatureServer/2) · [OSM node history](https://www.openstreetmap.org/node/4859653132/history) · [Federal designation](https://www.govinfo.gov/app/details/PLAW-117publ197)

The GISGCMP item has no published license field granting redistribution. BSP's 2013 street metadata calls the dataset a planning product, requests credit, excludes litigation use and says that geocoding awaited a house-number update. We could not establish that Atlas may redistribute the 2019 ranges on CD. Clearance for that extract and a tested, direction-aware range conversion are outstanding for 2020. [GISGCMP item](https://www.arcgis.com/home/item.html?id=31b5650b120142958fad2a9792649d95) · [BSP 2013 street metadata](https://www.oc.nps.edu/CMSP/Guam/streets.html) · [BSP GIS catalog](https://bsp.guam.gov/gis/)

Both Puerto Rico test discs found San Juan and routed to Bayamón, with 15 itinerary steps in 2000 and 35 in 2020. The address worker returned a single even-side match on the 00901 block for Barrachina, number 104. The 2000 street is filed as `Calle Fortaleza` (18.464425, −66.117250) and the 2020 street as `Cll De La Fortaleza` (18.464415, −66.117662). Find accepts either `Calle` or `Cll` with PR as the state. The respective Puerto Rico ISOs measured 3,342,336 and 4,390,912 bytes. [Barrachina](https://barrachina.com/contact/)

## Coordinate checks

The street grid is 20 microdegrees. The regional NOAA NADCON 5 interpolations agree with NCAT to within one microdegree per axis at controls on Guam, Saipan, Tutuila, Puerto Rico and St Thomas. The coordinates, target NAD83 realizations and tolerance are in `scripts/atlas/tiger/datum.test.ts`. These tests check datum conversion. Census digitizing and realignment also affect the location of an individual historical street. [NOAA NCAT](https://geodesy.noaa.gov/NCAT/) · [PROJ grid catalog](https://cdn.proj.org/)

- San Juan and the three USVI county equivalents have 12,065, 5,701, 438 and 2,241 matching road TLIDs respectively between 1992 and 2000. Applying the Puerto Rico 1940 grid to the 1992 from-node gives signed median longitude/latitude residuals of (0, 0), (+1, −1), (+1, −1) and (0, 0) microdegrees. The 2000 documentation identifies Puerto Rico and the Virgin Islands as NAD83 from 1995 onward. [Census 2000 technical documentation](https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tiger2k/tiger2k.pdf)
- For Western District (60050), Guam (66010) and Saipan (69110), the 2000 RT coordinates agree with 2007's explicitly local EDGES coordinates. On 3,124, 17,725 and 5,644 matched road TLIDs, the median distance for the farther of the two endpoint pairs was 0.00, 0.76 and 0.75 m respectively, allowing reversed chains. Their 2007 projections name American Samoa 1962 or Guam 1963. The corresponding 2020 EDGES projections all declare NAD83. [2007 technical documentation](https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2007/TGRSHP07.pdf)
- Guam's 1992, 1999, 2002, 2003, 2005 SE and 2006 SE RT1 files share 5,915 to 17,724 road TLIDs each with 2000. All six comparisons have a signed median from-node difference of zero microdegrees on both axes. The same test on 60010, 60020, 60050, 69100, 69110 and 69120 also gave zero on both axes in all 36 county–year comparisons (29 to 5,659 matching TLIDs each).
- Across the same three Pacific counties plus San Juan and St Thomas, the median **raw 2000 to 2020** endpoint differences were 559, 292, 185, 11 and 64 m. The intervening changes to road geometry make that comparison unsuitable as an independent datum control.
- Rose Island (60030), Swains Island (60040) and Northern Islands Municipality (69085) have undefined EDGES projections in 2007. Their 2000 archives have zero, one and 128 road records respectively. Record-type builds identify these omissions by county in `datumGaps` in the disc metadata and build record. A shapefile with an undefined territory projection requires investigation.

The combined territory ISOs measured 3,670,016 bytes for 2000 (88 counties) and 4,784,128 bytes for 2020 (91 counties). Both passed the city, route and San Juan address checks. The source-year table counts the three omitted historical counties as source coverage. In 2020, Puerto Rico supplied 144,252 address entries. The four other territories supplied zero.

The other three territories also passed within-island routes on both discs. Pago Pago to Tafuna took 27 steps in 2000 and 54 in 2020, Garapan to San Vicente took 16 and 9, and Cruz Bay to Coral Bay took 8 and 11.

Follow-up five-territory probe builds verified every format era (`88` counties through `2007` where `60030`, `60040`, and `69085` remain unprojected; all `91` counties in NAD83 from `2008` onward):

| Edition | Counties | Roads | San Juan match | PR address entries | ISO bytes |
| --- | ---: | ---: | --- | ---: | ---: |
| 1992 | 88 | 272,679 | `50 Calle Fortaleza` | 16,433 | 2,949,120 |
| 1999 | 88 | 383,705 | `104 Calle Fortaleza` | 36,172 | 3,670,016 |
| 2002 | 88 | 376,544 | `104 Calle Fortaleza` | 35,939 | 3,670,016 |
| 2003 | 88 | 376,549 | `104 Calle Fortaleza` | 35,935 | 3,670,016 |
| 2005 | 88 | 381,491 | `104 Calle Fortaleza` | 39,218 | 3,735,552 |
| 2006 | 88 | 443,819 | `104 Calle Fortaleza` | 39,751 | 4,063,232 |
| 2007 | 88 | 443,709 | `104 Cll Fortaleza` | 40,304 | 3,997,696 |
| 2008 | 91 | 456,122 | `104 Cll Fortaleza` | 40,472 | 4,063,232 |
| 2010 | 91 | 480,483 | `104 Cll Fortaleza` | 44,270 | 4,063,232 |
| 2015 | 91 | 446,384 | `104 Cll De La Fortaleza` | 44,252 | 4,259,840 |
| 2022 | 91 | 429,417 | `104 Cll De La Fortaleza` | 144,029 | 4,849,664 |
| 2025 | 91 | 399,631 | `104 Cll De La Fortaleza` | 155,908 | 4,587,520 |

Two source quirks found during those builds are encoded in the vintage builder and planner:
- **2010 county DBF:** `tl_2010_us_county10.zip` contains 3,221 rows (50 states, DC, and `72`) and omits `60`, `66`, `69`, and `78`. `shp-years.ts` marks `nationalCountyOmits: ["60", "66", "69", "78"]` on `2010` so `shpListPrefixes` and `shpStateCountyPath` read per-state `tl_2010_<st>_county10.zip` for those four FIPS prefixes.
- **2025 Census rate limit:** `--source census` defaults to `ATLAS_NET=1` to avoid HTTP 429 from `www2.census.gov` (`2022` added `11,737` Guam and `2,379` USVI address entries; `2025` had `13,544` Guam, `7` Northern Mariana Islands, and `3,042` USVI entries).

To repeat the city searches, five island routes, known San Juan block match and byte ceiling on any TIGER territory-only ISO (or territory checks on a national ISO across all 26 editions via `scripts/atlas/tiger/territory-checks.ts`), run `bun scripts/atlas/verify-territories.ts path/to/disc.iso`. `.github/workflows/atlas-vintage-disc.yml` runs this check before the Census oracle and R2 upload.
