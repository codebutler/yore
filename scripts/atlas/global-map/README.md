# Global Map national road editions

Georgia 1.0 was released on 18 January 2008. The [archive metadata](https://github.com/globalmaps/metadata/blob/master/metadata.csv) gives no survey date. Georgia 2.1, released on 15 February 2013, describes inputs from 2008. The 2008 Atlas edition uses only the six pinned v1 files.

Global Map of Georgia © ISCGM/National Agency for Public Registry (NAPR) under the Ministry of Justice. The [Georgia v1 notice and contact](https://github.com/globalmaps/gmge10/tree/abd8c8b43d0a3d9e6a591606251c3b618f6a3994) require attribution for non-commercial use and attribution plus reporting for commercial use. The accompanying LICENSE defers to the national terms.

Build with Bun and xorriso from the repository root:

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmge10/abd8c8b43d0a3d9e6a591606251c3b618f6a3994
for layer in roadl builtupp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmge10 "$dir" "$dir/atlas-georgia-2008.iso"
```

The reader takes XY from WGS84 PolyLineZ and PointZ. The national road table contains 1,918 records with RTT 14 (primary), 15 (secondary) or 999 (other). The point layer supplies 72 settlements. Atlas draws unnamed roads without addresses or directions. Railways, built-up polygons, hydrography and administrative boundaries remain available in the original release.

## Azerbaijan 1.0

The [archive metadata](https://github.com/globalmaps/metadata/blob/master/metadata.csv) dates gmaz10 to 20 October 2008 and gives no survey date. The [project release inventory, Table 3-1-1](https://www.gsi.go.jp/common/000186728.pdf) lists the four vector themes (transport, population centres, drainage and boundaries) as v1 in 2008 and v2 in 2012. The 1:600,000 map image made in 2009 belongs to the 5 October 2012 release.

GlobalMap of The Republic of Azerbaijan © ISCGM State Committee Land and Cartography. The [national notice and contact](https://github.com/globalmaps/gmaz10/tree/3424d268f91e24eb41365ff145b8a407c67dd5f6) require attribution for non-commercial use and attribution plus a report to the State Committee Land and Cartography for commercial use. The archive supplies contact email addresses but gives no form or deadline.

Follow the same six-file download loop above with a fresh directory and the Azerbaijan base URL:

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmaz10/3424d268f91e24eb41365ff145b8a407c67dd5f6
for layer in roadl builtupp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmaz10 "$dir" "$dir/atlas-azerbaijan-2008.iso"
```

The 3,829 WGS84 road records include 529 primary routes, five limited-access routes (drawn with the primary roads), 1,378 secondary routes and 1,917 other roads. The 76 settlement points supply names. The separate built-up polygon table contains BAKU, GANJA and SUMGAYIT. The edition reads only roads and settlement points. Atlas supplies the base geography and city labels, including Baku.

## Latvia 1.0

[The pinned national release](https://github.com/globalmaps/gmlv10/tree/58246ff9f99c3802da53bf81a1f05b2441c937ef) is dated 22 August 2006. The [archive metadata](https://github.com/globalmaps/metadata/blob/master/metadata.csv) gives accuracy equivalent to 1:500,000 and describes generalisation from a 1:200,000 digital map based on 1993 SPOT imagery and 1994–1999 aerial photographs. The later 22 November 2012 release describes a transport layer updated to January 2012. The 2006 reader uses only the pinned v1 roads.

The WGS84 PolyLineZ road layer has 4,845 operational AP030 records: 436 primary, 58 limited access (also drawn primary), 1,399 secondary and 2,952 other roads. The archive includes railways, water, airports and boundaries, but has no built-up settlement point layer. The regional disc therefore supplies no settlement names.

Global Map of Latvia ©ISCGM / Latvian Geospatial Information Agency. The national notice requires attribution for non-commercial use and directs commercial users to inquire with LGIA (archived contact: info@lgia.gov.lv). The agency’s [current open-data catalogue](https://www.lgia.gov.lv/en/atvertie-dati) identifies datasets offered under CC BY 4.0; we found no listing for this historical release. Public distribution of the ISO awaits classification of the intended use and, for commercial use, the agency’s terms.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmlv10/58246ff9f99c3802da53bf81a1f05b2441c937ef
for ext in shp dbf prj; do
  curl -fL "$base/roadl.$ext" -o "$dir/roadl.$ext" || exit 1
done
bun scripts/atlas/build-global-map-edition.ts gmlv10 "$dir" "$dir/atlas-latvia-2006.iso"
```

## Moldova 1.0

The [ISCGM catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) records a 3 June 2008 release for gmmd10 and gives no source or survey dates. The [national archive](https://github.com/globalmaps/gmmd10/tree/6f460b7a0df2d4d9b372cbb5471a59c9eebee20d) contains 316 WGS84 PolyLineZ road records: 68 primary, 244 secondary and four other roads. All are operational AP030 records and the table has no road names.

The edition includes all 1,040 named PointZ settlements. Five names use bytes 0xBA and/or 0xE3 for Romanian ş and ă. The archive has no CPG file. For these pinned tables ISO-8859-2 and Windows-1250 give identical text; the reader uses ISO-8859-2. Chisinau, Balti, Ribnita, Tiraspol and Tighina(Bender) are recorded separately as built-up polygons. The archive also contains airports, railways, watercourses, political boundaries and tile references.

Global Map of Moldova ©ISCGM/ Agency for Land Relations and Cadastre, Moldova. The [historic notice](https://github.com/globalmaps/gmmd10/blob/6f460b7a0df2d4d9b372cbb5471a59c9eebee20d/README.md) requires attribution for non-commercial use and directs commercial users to inquire with the Agency for Land Relations and Cadastre. It names the agency without giving a contact address or procedure.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmmd10/6f460b7a0df2d4d9b372cbb5471a59c9eebee20d
for layer in roadl builtupp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmmd10 "$dir" "$dir/atlas-moldova-2008.iso"
```

## Romania 1.0

The [release catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) dates gmro10 to 18 February 2008 and describes a national 1:500,000 DWG source. It gives no survey date. The larger-scale transport updates and expanded village coverage belong to gmro20, released 9 February 2013.

The [pinned v1 archive](https://github.com/globalmaps/gmro10/tree/647503448eab6e303e326d5cb0b33edc1ddadc5b) has 5,658 WGS84 PolyLineZ AP030 road records without street names: 2,464 primary, 3,150 secondary and 44 limited access. The disc retains all 44 limited-access records in the primary draw class, including 13 marked under construction. The other 5,645 road records are marked operational. Each of the 243 PointZ settlements has a distinct ASCII name; the reader preserves the original spelling and case. The separate polygon layer contains 41 named built-up areas, including BUCHAREST. Other layers cover railways, transport structures, airports, coastlines, canals, inland water, watercourses, political boundaries and tile references.

Global Map of Romania ©ISCGM/ NACLR. The [historic notice](https://github.com/globalmaps/gmro10/blob/647503448eab6e303e326d5cb0b33edc1ddadc5b/README.md) requires attribution for non-commercial use and directs commercial users to inquire with the National Agency for Cadastre and Land Registration (NACLR). Its [archived contact](https://github.com/globalmaps/gmro10/blob/647503448eab6e303e326d5cb0b33edc1ddadc5b/email.png) is office@ancpi.ro. Public distribution of the ISO awaits classification of the intended use and, for commercial use, terms from NACLR.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmro10/647503448eab6e303e326d5cb0b33edc1ddadc5b
for layer in roadl builtupp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmro10 "$dir" "$dir/atlas-romania-2008.iso"
```

## Bulgaria 1.0

The [release catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) dates gmbg10 to 25 December 2009. Its vectors were generalized from 1:50,000 topographic maps. The catalogue gives no survey date and lists gmbg20 separately on 16 June 2010.

The [pinned national archive](https://github.com/globalmaps/gmbg10/tree/f5775d377108e3e74e220cbb63b0ae6fb017044d) has 246 operational WGS84 PolyLineZ road records. Of these, 127 are primary, 100 secondary and 19 limited access. Their 505 separate parts become 289 primary-drawn and 216 secondary road chains. The road table has no street names.

The disc includes both PointZ population layers: 247 built-up area points (AL020, builtupp) and 4,395 other populated places (AL105, mispopp). All 4,642 name fields contain ASCII text. Repeated names at distinct coordinates retain their own records. Nine named built-up polygons, including Sofia, are separate from the point layers. The archive also contains coastlines, railways, political boundaries and tile references.

Global Map of Bulgaria ©ISCGM/ The Agency by Geodesy, cartography and cadastre, Bulgaria. The [historical notice](https://github.com/globalmaps/gmbg10/blob/f5775d377108e3e74e220cbb63b0ae6fb017044d/README.md) requires attribution for non-commercial use and directs commercial users to inquire with the agency. The [archived contact](https://github.com/globalmaps/gmbg10/blob/f5775d377108e3e74e220cbb63b0ae6fb017044d/email.png) is acad@cadastre.bg, to the attention of Gloria Djadjeva. Public distribution awaits classification of the intended use and, for commercial use, the agency’s terms.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmbg10/f5775d377108e3e74e220cbb63b0ae6fb017044d
for layer in roadl builtupp mispopp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmbg10 "$dir" "$dir/atlas-bulgaria-2009.iso"
```

## Kazakhstan 1.0

The [ISCGM catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) records a 12 July 2003 release for gmkz10. It gives no source description or survey date. The [national archive](https://github.com/globalmaps/gmkz10/tree/7ff35b2f111f03d50fde14fa6e410881d3e1fb88) preserves earlier place names, including KRASNOARMEISK in the point layer and TSELINOGRAD and ALMA-ATA in the built-up polygons.

The road table contains 4,272 operational WGS84 PolyLineZ AP030 records, all single-part: 1,990 primary, 2,246 secondary and 36 other roads. It has no street names. Of 243 PointZ settlements, 234 carry ASCII names and nine are marked UNK (“No entry present”). The disc includes the 234 named points and preserves spelling, case and repeated names. The archive separately contains 61 built-up polygons, airports, railways, transport structures, miscellaneous lines, inland water, watercourses, political boundaries, tile references and elevation, land cover, land use and vegetation rasters.

Global Map of Kazakhstan ©ISCGM/Scientific Technical Enterprise of Digital Cartography and GIS, The Committee for Management of Land Resources, Ministry of Agriculture STE Kartinform, Kazakhstan. The [historical notice](https://github.com/globalmaps/gmkz10/blob/7ff35b2f111f03d50fde14fa6e410881d3e1fb88/README.md) requires attribution for non-commercial use and prohibits commercial use. The archive names STE Kartinform as the contact. The public channel stays unpublished while the intended use is unclassified.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmkz10/7ff35b2f111f03d50fde14fa6e410881d3e1fb88
for layer in roadl builtupp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmkz10 "$dir" "$dir/atlas-kazakhstan-2003.iso"
```

## Kyrgyzstan 1.0

The [ISCGM catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) dates Global Map Kyrgyz 1.0 to 12 July 2003. The mapping agency used national paper topographic maps supplemented by VMap0. The catalogue gives no survey date. Version 2.0 was released separately on 8 February 2016.

The [v1 archive](https://github.com/globalmaps/gmkg10/tree/ef204276e11b7270635441aa7e6814fa66b2da57) contains 1,731 single-part WGS84 PolyLineZ roads (AP030). Every record carries existence code 2, “Doubtful”. Atlas draws all 313 primary and six limited-access roads in the primary class, and all 1,412 secondary roads in the secondary class. The two PointZ layers contain 133 built-up places and 303 miscellaneous settlements. Atlas preserves their ASCII spellings and repeated names. The source also contains 111 built-up polygons, railroads, transport structures, inland water, watercourses, political boundaries, tile references and elevation, land cover, land use and vegetation rasters.

Global Map Kyrgyz ©ISCGM/State Service of Cartography and Geodesy of Kyrgyz Republic. The [national notice](https://github.com/globalmaps/gmkg10/blob/ef204276e11b7270635441aa7e6814fa66b2da57/README.md) requires attribution for non-commercial use and prohibits commercial use. The archived contact is geodes@elcat.kg. The public channel stays unpublished pending classification of the intended use.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmkg10/ef204276e11b7270635441aa7e6814fa66b2da57
for layer in roadl builtupp mispopp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmkg10 "$dir" "$dir/atlas-kyrgyzstan-2003.iso"
```

## North Macedonia 1.0

The [ISCGM catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) dates Global Map Macedonia 1.0 to 8 March 2006. SAGW adapted its DGN CAD data to Global Map standards. The catalogue gives no survey date. The cadastral plans and digitized 1:200,000 maps described in the 1 November 2011 entry belong to version 2.0.

The [v1 archive](https://github.com/globalmaps/gmmk10/tree/ec67a454099b7954bb9de695365ff8fb8b81f666) contains 644 single-part AP030 WGS84 roads. Atlas draws 201 primary and 28 limited-access roads in the primary class, 334 secondary roads and 81 other roads. The source labels 643 roads operational. Record 627 has RTT 999 (other) and EXS 29 with an empty description. Atlas retains its geometry in the other class. The two PointZ layers supply 34 built-up places and 257 miscellaneous settlements with ASCII names. Skopje is the sole built-up polygon. The archive also contains two airports, railways, miscellaneous points, inland water, watercourses, political boundaries, a tile index and elevation, land cover, land use and vegetation rasters.

Global Map of Macedonia ©ISCGM/ Republic of Macedonia, Agency for Real Estate Cadastre. The [historical national notice](https://github.com/globalmaps/gmmk10/blob/ec67a454099b7954bb9de695365ff8fb8b81f666/README.md) requires attribution for non-commercial use and prohibits commercial use. The public channel stays unpublished pending classification of the intended use.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmmk10/ec67a454099b7954bb9de695365ff8fb8b81f666
for layer in roadl builtupp mispopp; do
  for ext in shp dbf prj; do
    curl -fL "$base/$layer.$ext" -o "$dir/$layer.$ext" || exit 1
  done
done
bun scripts/atlas/build-global-map-edition.ts gmmk10 "$dir" "$dir/atlas-north-macedonia-2006.iso"
```

## Remaining Eastern Bloc sources

Each additional edition needs its own release pin, credit, layer checks and installed readback. Serbia, Kosovo and Albania have only later v2 catalogue entries. See the [country inventory](../../../docs/superpowers/specs/2026-11-24-atlas-world-sources.md#1-global-map-in-the-former-eastern-bloc) for releases elsewhere.

## New Zealand 1.0

The [ISCGM catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) dates v1 to 14 June 2007 and gives no source or survey date. The Topo500 road source from 2011 belongs to the separate July 2014 v2 release.

The [national v1 archive](https://github.com/globalmaps/gmnz10/tree/0f16bb0c9a273ccfac62add78dc6c55016694c88) contains 24,161 single-part WGS84 PolyLineZ roads (AP030). All are marked operational (EXS 28), with unknown route type (RTT 0). Atlas draws each in the Other roads class. There are 124 built-up polygons and no settlement point file. The archive also contains railways, a trail, transport structures, coasts, inland water, watercourses, boundaries, tile references and elevation and land-use rasters.

Global Map of New Zealand © ISCGM / Land Information New Zealand, New Zealand Crown Copyright Reserved. The [original download table](https://web.archive.org/web/20160114050815/https://www.iscgm.org/gmd/) lists the v1.0 transport download in the New Zealand row. A single attribution icon spans both the commercial and non-commercial policy columns. The legend requires credit on products. The [pinned national notice](https://github.com/globalmaps/gmnz10/blob/0f16bb0c9a273ccfac62add78dc6c55016694c88/README.md) supplies the wording. The [ISCGM policy legend](https://globalmaps.github.io/newsletters/newsletter080.pdf#page=3) explains the distinction between attribution, reporting and permission.

```sh
dir=$(mktemp -d)
base=https://raw.githubusercontent.com/globalmaps/gmnz10/0f16bb0c9a273ccfac62add78dc6c55016694c88
for ext in shp dbf prj; do
  curl -fL "$base/roadl.$ext" -o "$dir/roadl.$ext" || exit 1
done
bun scripts/atlas/build-global-map-edition.ts gmnz10 "$dir" "$dir/atlas-new-zealand-2007.iso"
```

## Japan 1.0

GSI and ISCGM released Global Map Japan 1.0 on 28 November 2000. GSI completed it in June. The current download page retains the v1 rasters. GSI's archived March 2003 table lists the original ArcView transportation lines and settlement points alongside their ArcInfo exports. Both ZIPs contain October 2001 conversion timestamps and match the sizes in the 2003 table. The v1.1 update revised the roads through December 2005. [Release catalogue](https://github.com/globalmaps/metadata/blob/99390277f897b31a9549510f9f66a63063403d83/metadata.csv) · [GSI account of the two releases](https://www.gsi.go.jp/common/000045516.pdf#page=6) · [2003 download table](https://web.archive.org/web/20030319143352/http://www1.gsi.go.jp/geowww/globalmap-gsi/download/index.html)

The 2D transportation file contains 78,591 single-part lines. Atlas selects the 55,004 AP030 roads, all marked operational. The 44,591 primary and 5,186 limited-access roads draw as primary, and the 5,227 secondary roads draw as secondary. The source also has 22,113 railroad and 1,474 tunnel records. The point table supplies 3,284 AL020 settlements with ASCII names. The shapefiles lack projection sidecars. Both corresponding ArcInfo exports declare geographic WGS84, decimal degrees and zero shifts. Atlas uses that declaration only for the four hash-pinned Japanese input files. [Transport ArcInfo export](https://web.archive.org/web/20060304082822id_/http://www1.gsi.go.jp/geowww/globalmap-gsi/download/transnet.zip) · [Population ArcInfo export](https://web.archive.org/web/20060304083157id_/http://www1.gsi.go.jp/geowww/globalmap-gsi/download/poppnt.zip)

Global Map of Japan ©ISCGM/GSI, Japan. Atlas selected and converted the roads and settlement points. GSI's technical-materials register identifies *Global Map Japan (version 1.0)*, D1 no. 459, under use rule 2. The register lists it in fiscal 2006. Rule 2 permits commercial use under the GSI content terms. The shipped metadata and Help identify GSI, the source URL and Atlas's edits. The archived ISCGM national row gives the credit and marks both use columns for attribution. [Register](https://www.gsi.go.jp/REPORT/TECHNICAL/gsigijutsu5.htm) · [Rule 2](https://www.gsi.go.jp/REPORT/TECHNICAL/technical.html) · [GSI terms](https://www.gsi.go.jp/ENGLISH/page_e30286.html) · [ISCGM national notice](https://web.archive.org/web/20160114050815/https://www.iscgm.org/gmd/)

Build from GSI's archived shapefiles:

```sh
dir=$(mktemp -d)
base=http://www1.gsi.go.jp/geowww/globalmap-gsi/download
curl -fL "https://web.archive.org/web/20060304083213id_/$base/transl.zip" -o "$dir/transl.zip"
curl -fL "https://web.archive.org/web/20060304083113id_/$base/popp.zip" -o "$dir/popp.zip"
unzip -q "$dir/transl.zip" -d "$dir"
unzip -q "$dir/popp.zip" -d "$dir"
bun scripts/atlas/build-global-map-edition.ts gmjp10 "$dir" "$dir/atlas-japan-2000.iso"
```
