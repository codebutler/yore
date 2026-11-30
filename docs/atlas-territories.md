# TIGER territory coverage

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

The 2000 Guam county archive has 22,903 RT1 records, all with blank primary address ranges, and no RT6 supplemental ranges. The 2020 ADDR directory has no Guam file. Both disc measurements above are for Guam alone. [Guam 2000 archive](https://www2.census.gov/geo/tiger/tiger2k/gu/tgr66010.zip) · [2020 ADDR listing](https://www2.census.gov/geo/tiger/TIGER2020/ADDR/)

Guam's historical road metadata records that geocoding awaited a house-number update. The Bureau of Statistics and Plans now lists addresses among its GIS layers. An address source with a documented 2000 or 2020 vintage and redistribution terms is still needed for the Guam block-match criterion. [Historic road metadata](https://www.oc.nps.edu/CMSP/Guam/streets.html) · [BSP GIS catalog](https://bsp.guam.gov/gis/)

Both Puerto Rico test discs found San Juan and routed to Bayamón, with 15 itinerary steps in 2000 and 35 in 2020. The address worker returned a single even-side match on the 00901 block for Barrachina, number 104. The 2000 street is filed as `Calle Fortaleza` (18.464425, −66.117250) and the 2020 street as `Cll De La Fortaleza` (18.464415, −66.117662). Find accepts either `Calle` or `Cll` with PR as the state. The respective Puerto Rico ISOs measured 3,342,336 and 4,390,912 bytes. [Barrachina](https://barrachina.com/contact/)

## Coordinate checks

The street grid is 20 microdegrees. The regional NOAA NADCON 5 interpolations agree with NCAT to within one microdegree per axis at controls on Guam, Saipan, Tutuila, Puerto Rico and St Thomas. The coordinates, target NAD83 realizations and tolerance are in `scripts/atlas/tiger/datum.test.ts`. These tests check datum conversion. Census digitizing and realignment also affect the location of an individual historical street. [NOAA NCAT](https://geodesy.noaa.gov/NCAT/) · [PROJ grid catalog](https://cdn.proj.org/)

- San Juan and the three USVI county equivalents have 12,065, 5,701, 438 and 2,241 matching road TLIDs respectively between 1992 and 2000. Applying the Puerto Rico 1940 grid to the 1992 from-node gives signed median longitude/latitude residuals of (0, 0), (+1, −1), (+1, −1) and (0, 0) microdegrees. The 2000 documentation identifies Puerto Rico and the Virgin Islands as NAD83 from 1995 onward. [Census 2000 technical documentation](https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tiger2k/tiger2k.pdf)
- For Western District (60050), Guam (66010) and Saipan (69110), the 2000 RT coordinates agree with 2007's explicitly local EDGES coordinates. On 3,124, 17,725 and 5,644 matched road TLIDs, the median distance for the farther of the two endpoint pairs was 0.00, 0.76 and 0.75 m respectively, allowing reversed chains. Their 2007 projections name American Samoa 1962 or Guam 1963. The corresponding 2020 EDGES projections all declare NAD83. [2007 technical documentation](https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2007/TGRSHP07.pdf)
- Guam's 1992, 1999, 2002, 2003, 2005 SE and 2006 SE RT1 files share 5,915 to 17,724 road TLIDs each with 2000. All six comparisons have a signed median from-node difference of zero microdegrees on both axes.
- Across the same three Pacific counties plus San Juan and St Thomas, the median **raw 2000 to 2020** endpoint differences were 559, 292, 185, 11 and 64 m. The intervening changes to road geometry make that comparison unsuitable as an independent datum control.
- Rose Island (60030), Swains Island (60040) and Northern Islands Municipality (69085) have undefined EDGES projections in 2007. Their 2000 archives have zero, one and 128 road records respectively. Record-type builds identify these omissions by county in `datumGaps` in the disc metadata and build record. A shapefile with an undefined territory projection requires investigation.

The combined territory ISOs measured 3,670,016 bytes for 2000 (88 counties) and 4,784,128 bytes for 2020 (91 counties). Both passed the city, route and San Juan address checks. The source-year table counts the three omitted historical counties as source coverage. In 2020, Puerto Rico supplied 144,252 address entries. The four other territories supplied zero.

To repeat the two city searches, island routes, known San Juan block match and byte ceiling on any combined 2000 or 2020 ISO, run `bun scripts/atlas/verify-territories.ts path/to/disc.iso`. The byte check applies to that exact ISO.
