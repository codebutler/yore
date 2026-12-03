# Atlas CShapes disc

Mount the locally built ISO in Filer. Atlas reads the mounted volume on By year maps. Each snapshot selects 1 January using the inclusive Gleditsch–Ward start and end year/month/day fields. The timestamp strings in the GeoJSON have a timezone offset. Germany, for example, changes on 3 October 1990 and the unified state first appears on the 1991 annual map.

Input: https://icr.ethz.ch/data/cshapes/CShapes-2.0.geojson (26,344,671 bytes, SHA-256 384b1ea90b9419f30a858d7ec237c85a22c60d1b35b5f85f215a1204f9989d42). Build with `bun scripts/atlas/build-cshapes-disc.ts CShapes-2.0.geojson /tmp/cshapes.iso`.

The global release covers 1886–2019. The separate Europe release starts in 1816. Coverage follows the source's state system and omits some territories and microstates. Capital names and coordinates follow each source record, including its historical naming limitations. Atlas generalizes polygon rings with a 1 km tolerance, keeps small rings and encodes annual outlines and capital points. Roads, terrain and routing come from the underlying Atlas map.

CShapes 2.0 by Guy Schvitz, Seraina Rüegger, Luc Girardin, Lars-Erik Cederman, Nils Weidmann and Kristian Skrede Gleditsch. “Mapping the International System, 1886–2017: The CShapes 2.0 Dataset.” Journal of Conflict Resolution 66(1), 2022, 144–161.
Source and attribution: https://icr.ethz.ch/data/cshapes/
Data and derived disc: Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International, https://creativecommons.org/licenses/by-nc-sa/4.0/ . Keep the derived disc and its captures local pending public-use classification.

## Qualification against the pinned input

The 710 records comprise 357 Polygons and 353 MultiPolygons. Global slices contain 159 active records on 1 January 1985 and 177 on 1 January 1995. These are counts in the Gleditsch–Ward file, including its treatment of dependencies.

| Area | 1 January 1985 | 1 January 1995 |
| --- | --- | --- |
| Germany | Codes 260 and 265, Bonn and East Berlin | Code 260, Berlin |
| Former Soviet Union | Code 365, Moscow | 359, 365–373, 701–705 (15); Moscow continues for 365 |
| Former Yugoslavia | Code 345, Belgrade | 343, 344, 345, 346 and 349 (5); Belgrade continues for 345 |

The consecutive German records meet on 2/3 October 1990. The code 365 geometry changes six times between 25 August and 21 December 1991. Code 345 changes on 20 November 1991 and 27 April 1992. Tracking the country-name field alone misses these geometry changes.
