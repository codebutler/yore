# Haddam, Connecticut clips of the TIGER/Line Shapefile years

Written by `scripts/atlas/tiger/fetch-shp-fixture.mjs --year <y> --mirror <root>`
from the source mirror `mirror.mjs` fills. Every zip below was fetched on
**2026-11-20** from the UChicago Data Mirror's copy of the Census Bureau's
archive (`https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/TIGER<y>/<path>`,
checked against `https://www2.census.gov/geo/tiger/TIGER<y>/<path>` by the
mirror's sampled sha256 oracle). The script checks each zip's sha256 against the
mirror's manifest before reading it. Rerunning it on the same mirror writes
byte-identical files (gzip -9, header fixed).

2025 is not on the UChicago mirror: its zips were fetched from Census itself
(`https://www2.census.gov/geo/tiger/TIGER2025/<path>`) on 2026-11-20.

Credit: U.S. Census Bureau, TIGER/Line Shapefiles, 2007, 2009, 2010, 2020 and
2025 (public domain).

**The clip** is the town of Haddam (COUSUB 35230) in Middlesex County (09007;
from 2022 the Lower Connecticut River Valley planning region, 09130, the
year row's `haddam`; the directory keeps its name):
every EDGES record whose TFIDL or TFIDR face has that cousub, record bytes
copied unchanged (`clipShp`, `clipDbf`). FACES keeps the faces those edges
reference. FEATNAMES and ADDR keep the rows whose TLID is clipped. The
state's PLACE and COUSUB tables are kept whole, and COUNTY is clipped to
STATEFP 09 (2007 has no national COUNTY file, so its state's own is the
source; nor a state COUSUB file, so the county's). 2007, 2009 and 2010 have
no `.cpg` (Latin-1); 2020's and 2025's are `UTF-8`.

| Year | edges | road edges (ROADFLG Y) | featnames | addr | faces | place | cousub | county |
|---|---|---|---|---|---|---|---|---|
| 2007 | 1,139 | 744 | 1,108 | 1,230 | 423 | 122 | 16 | 8 |
| 2009 | 1,725 | 1,172 | 1,624 | 1,457 | 576 | 122 | 173 | 8 |
| 2010 | 1,805 | 1,173 | 1,640 | 1,388 | 610 | 142 | 173 | 8 |
| 2020 | 1,606 | 1,109 | 1,577 | 1,088 | 512 | 215 | 173 | 8 |
| 2025 | 1,577 | 1,092 | 1,559 | 1,080 | 509 | 215 | 174 | 9 |

Gzipped totals: 2007 168,302 bytes, 2009 365,136, 2010 394,156, 2020 371,023, 2025 367,491.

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
| 2007 | `09_CONNECTICUT/09007_Middlesex/fe_2007_09007_addr.zip` | 245,830 | `9ff5088d872699914959093a4383b3e1b4dbc5602d8bcb86128e4ae3d393febf` |
| 2007 | `09_CONNECTICUT/09007_Middlesex/fe_2007_09007_cousub.zip` | 34,761 | `fc07f040bf6799b1064b8e842a35544686937b496a409639c69ca04388ab9e16` |
| 2007 | `09_CONNECTICUT/09007_Middlesex/fe_2007_09007_edges.zip` | 1,721,214 | `bae9fdb886af399530647ff4f3e765159c06293eb1356ee5b53e3a81498dbf55` |
| 2007 | `09_CONNECTICUT/09007_Middlesex/fe_2007_09007_faces.zip` | 43,509 | `df8575a382f86109c19b406f26f894ac9d9f8a63034a978e06916a008513d0e3` |
| 2007 | `09_CONNECTICUT/09007_Middlesex/fe_2007_09007_featnames.zip` | 372,895 | `73abf2b020dab9a852f5c4740faf07a075856a84178ec607883e92c1ff34f90c` |
| 2007 | `09_CONNECTICUT/fe_2007_09_county.zip` | 72,294 | `78caec1e01d241a7a9a3a48338d7cd033f0cfef19f48b30b24fdf070fc314971` |
| 2007 | `09_CONNECTICUT/fe_2007_09_place.zip` | 188,577 | `ba4ee2bc722dfa22a4f6ad6a8afef7501c64dddb17e0a6b07d85776d7f6df55f` |
| 2009 | `09_CONNECTICUT/09007_Middlesex_County/tl_2009_09007_addr.zip` | 284,846 | `f436177353e1dc466aa54d1a5b89127c2b1e672529e73d351787a0f01115a6e3` |
| 2009 | `09_CONNECTICUT/09007_Middlesex_County/tl_2009_09007_edges.zip` | 3,784,170 | `4b09c1a6cb6b12b9a5ddab57f3c61c13e9ac4ef34a247a75dd1d71baad3290db` |
| 2009 | `09_CONNECTICUT/09007_Middlesex_County/tl_2009_09007_faces.zip` | 3,834,863 | `5fde2183385272afa99be325d10866e28d7c9179598b4b6e5b57127566b418af` |
| 2009 | `09_CONNECTICUT/09007_Middlesex_County/tl_2009_09007_featnames.zip` | 482,740 | `6850ffac1ebec61d81715abcadcfa7bfbd74fbcaffdfaf90589c91a6afc6eccd` |
| 2009 | `09_CONNECTICUT/tl_2009_09_cousub.zip` | 805,653 | `cae5e6dcf25d2f8e7d90dd7b58df3795b67216664444aacdfa4ee5c7711ee9af` |
| 2009 | `09_CONNECTICUT/tl_2009_09_place.zip` | 571,104 | `99cb8cfbe346cb106696cff783a35618363e4a1f51fed56e98230e157322732a` |
| 2009 | `tl_2009_us_county.zip` | 75,224,494 | `5d6a09f8a0f986269add1d5f614ec6dc2fc84e6d9f0a768e1109f73f495ba922` |
| 2025 | `ADDR/tl_2025_09130_addr.zip` | 280,739 | `90de51bbf097d843e9eab30768f296f62c2b01418b207384e2c4d9f8e2d08d5e` |
| 2025 | `COUNTY/tl_2025_us_county.zip` | 83,989,800 | `9c6e9d9076abce2670d1de255de3710c35ecca00a7005d88e012dec52d95f763` |
| 2025 | `COUSUB/tl_2025_09_cousub.zip` | 871,098 | `2a30bc276de4d69ae94d92c87881ff85905f5a16680af485c0e15a253c5d6ed1` |
| 2025 | `EDGES/tl_2025_09130_edges.zip` | 4,005,837 | `335525424d1bedde0e194b3cc6e809419d1e9bca98ab3ed4947499edf9c13c2e` |
| 2025 | `FACES/tl_2025_09130_faces.zip` | 3,827,100 | `166545429d6127978bca26cf0d327fe98b29cb9ec9cf543cb1d0333b4c7c94d3` |
| 2025 | `FEATNAMES/tl_2025_09130_featnames.zip` | 468,537 | `2fdd30083290ba349900c74a7cd74529e7306c849ca5f8f1c72bebf0890d44b6` |
| 2025 | `PLACE/tl_2025_09_place.zip` | 886,904 | `5766992fb77774fd47a2b7868747b6007a5cbbdeaa04e793506aee3faa13d52e` |
