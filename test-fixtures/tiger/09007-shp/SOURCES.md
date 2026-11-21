# Haddam, Connecticut clips of the TIGER/Line Shapefile years

Written by `scripts/atlas/tiger/fetch-shp-fixture.mjs --year <y> --mirror <root>`
from the source mirror `mirror.mjs` fills. Every zip below was fetched on
**2026-11-20** from the UChicago Data Mirror's copy of the Census Bureau's
archive (`https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/TIGER<y>/<path>`,
checked against `https://www2.census.gov/geo/tiger/TIGER<y>/<path>` by the
mirror's sampled sha256 oracle). The script checks each zip's sha256 against the
mirror's manifest before reading it. Rerunning it on the same mirror writes
byte-identical files (gzip -9, header fixed).

Credit: U.S. Census Bureau, TIGER/Line Shapefiles, 2010 and 2020 (public domain).

**The clip** is the town of Haddam (COUSUB 35230) in Middlesex County (09007):
every EDGES record whose TFIDL or TFIDR face has that cousub, record bytes
copied unchanged (`clipShp`, `clipDbf`). FACES keeps the faces those edges
reference. FEATNAMES and ADDR keep the rows whose TLID is clipped. The
state's PLACE and COUSUB tables are kept whole, and COUNTY is clipped to
STATEFP 09. 2010 has no `.cpg` (Latin-1); 2020's are `UTF-8`.

| Year | edges | road edges (ROADFLG Y) | featnames | addr | faces | place | cousub | county |
|---|---|---|---|---|---|---|---|---|
| 2010 | 1,805 | 1,173 | 1,640 | 1,388 | 610 | 142 | 173 | 8 |
| 2020 | 1,606 | 1,109 | 1,577 | 1,088 | 512 | 215 | 173 | 8 |

Gzipped totals: 2010 394,156 bytes, 2020 371,023 bytes.

| Year | Source zip | Bytes | sha256 |
|---|---|---|---|
| 2010 | `ADDR/tl_2010_09007_addr.zip` | 287,242 | `9f4c4bdfc1ef96f68de777ad0ac4838b535cdb5697b60431950c7b385558b8c1` |
| 2010 | `COUNTY/2010/tl_2010_us_county10.zip` | 74,447,856 | `467463b260ef4b5f6a00e0fb59fb6537c5533ff58fa3bb3e9780ba538c09f04b` |
| 2010 | `COUSUB/2010/tl_2010_09_cousub10.zip` | 804,726 | `3ac1723d4cd36e90a039c6c94cba422bcc907c20f260a31c0df75c1cfacfd5d0` |
| 2010 | `EDGES/tl_2010_09007_edges.zip` | 4,011,755 | `765ec239e303a7a8e58b19277564e77ee74e3b610ecedf42bcbc94f548b61432` |
| 2010 | `FACES/tl_2010_09007_faces.zip` | 4,013,076 | `80ccba165ec0f46320b93a7c7eb2666e2fdb840e29b6602901340dd58870c6ae` |
| 2010 | `FEATNAMES/tl_2010_09007_featnames.zip` | 502,170 | `339a2979776de5cf6928666c429525db213e1d722d0b2cbe47feb32dbf439813` |
| 2010 | `PLACE/2010/tl_2010_09_place10.zip` | 653,871 | `1d586350eb7c39262863d7c182ab2f562a3e1c9b1d5752e326f67924c3336b9e` |
| 2020 | `ADDR/tl_2020_09007_addr.zip` | 247,143 | `b0e16e4d34ff9e3c9689cc5e86c63e65ec34ffc43bd422bc950bc43ff57ddc13` |
| 2020 | `COUNTY/tl_2020_us_county.zip` | 80,644,766 | `a490d33145b8cd308b0b53113d4bb31575b84a2b4cf6ec28fa5855be37559d8d` |
| 2020 | `COUSUB/tl_2020_09_cousub.zip` | 839,634 | `fc565cb199529fb9f5c28a4ca495bc419d42a9e26a510a3e5e6a896670e30318` |
| 2020 | `EDGES/tl_2020_09007_edges.zip` | 3,617,344 | `2da1c907085a3e9802daf370b85860a2e4e89b25fe9c165375313b1d2f7cfdb7` |
| 2020 | `FACES/tl_2020_09007_faces.zip` | 3,084,563 | `a052146087d645caa384bfb38490b8e4cb1e05c1325e0ba3442ecf8e5f6932bb` |
| 2020 | `FEATNAMES/tl_2020_09007_featnames.zip` | 427,497 | `5919b13643066f38640dd28d49eea53cbe287f27f7c82421357cfc1b0452bc36` |
| 2020 | `PLACE/tl_2020_09_place.zip` | 867,378 | `f9b6012ea093c46c8e2af60c591eb9acadc571509e806182eefcd3d7752f72c9` |
