# Four TravelPilot navigation CDs

Issue [#2537](https://github.com/codebutler/yore/issues/2537) follows catalogue ranks 3, 11 and 14. All four images contain a readable, multiscale vector display map. A separate navigation database occupies much of each image. **Keep all four editions local.** The measured display and traffic layers do not establish named street coverage, house ranges or a routable graph.

## Media and dates

Each original below matched the length and SHA-1 in its Internet Archive file record. SHA-256 covers the original sector representation. The Benelux BIN and MDF in the catalogue item are alternative captures of one disc. This investigation used the BIN. The 2004/2005 MDF has 2,448-byte sectors, including subchannel bytes. Both raw captures expose a Mode 1 data track with 2,048 user bytes starting at byte 16. The other images already contain 2,048-byte sectors.

| Product and source | Image bytes | SHA-256 | Primary ISO directory |
| --- | ---: | --- | --- |
| [Deutschland Plus 1998](https://archive.org/details/deu-plus-1998) | 555745280 | 76499d84cf58a5f9b11174698b46198fafdf8a12107993a593a46bb75127351b | [631 entries](blaupunkt/p1092w571v1.tsv) |
| [Benelux 2001 DX K1](https://archive.org/details/cd-1-1151-v-2) | 589204224 | d9b5b7e31b228ada0ab58432e14cce1b4ff3a60178a75951889e34fa53afffb5 | [531 entries](blaupunkt/cd1-1151-v2.tsv) |
| [Deutschland Süd 2004](https://archive.org/details/deu-sued-2004) | 576716800 | 3547cd0ef0cc0d4935de94d565c95dc2a660a693370c2751b2568adb41d0fdf9 | [627 entries](blaupunkt/cd1-1586-v3.tsv) |
| [Deutschland 2004/2005 DX](https://archive.org/details/Blaupunkt_TeleAtlas_NavigationCD_Deutschland_2004_2005) | 731584800 | de921f3b778034991d6e5dd07e2618a96977d5f7fe21d256604722b4d2a67796 | [938 entries](blaupunkt/cd1-1800-v4.tsv) |

Inventory columns are ISO name, starting logical sector, directory length, available bytes and SHA-256 of the available bytes. Two downloads reproduce incomplete source images exactly. On Plus, CDF01504.DAT lacks its last 249,024 bytes and all 818 bytes of INFO.TXT are missing. On Süd, QUADIDX.DAT lacks 358,256 bytes, INFO.TXT lacks 725 and THE_END.TXT lacks 16,384. Both MAP00001.MAP files are complete. All DX file extents fit.

| Edition | Display compiler and navigation data | Data provenance and dates |
| --- | --- | --- |
| Plus | Bosch map_tools 1.68, 505 numbered CDF files. The map header specifies WGS84, 24 regions, generalized lines and polygons, and a 25 m minimum level-3 point spacing. | Bosch copyright 1997. QUADIDX credits Bosch data dated 22 Aug 1997. Tele Atlas appears in interface strings, which cannot establish the base-map supplier. Mastered 12 Nov 1997. |
| Benelux | Bosch MM3 1.1, NM3_2000.1 1.3, 474 numbered NAV files. INFO identifies map1-1056 v1 and nav1-1057 v3. | NAV declares Tele Atlas as data origin. The disc credits Tele Atlas and Robert Bosch. QUADIDX date 22 Dec 2000, navigation build 7 Feb 2001, mastered 9 Mar 2001. |
| Süd | Bosch MG2_2002.3 1.4, NG2_2002.1_p1 1.1, 483 numbered NAV files. The embedded project calls this the southern 2003/2004 P4 product. | NAV declares Tele Atlas as data origin. QUADIDX date 1 Mar 2003, map configuration 11 Mar 2003, mastered 14 May 2003. |
| 2004/2005 | Bosch MG3_2002.3 1.5, NG3_2003.2 1.2, 864 numbered NAV files. INFO identifies map1-1863 v2 and nav1-1800 v2. | NAV declares Tele Atlas as data origin. QUADIDX date 23 Feb 2004, mastered 25 Feb 2004. |

The QUADIDX dates identify one component of each disc. Compiler release names, copyright, mastering and retail year give no exact survey cutoff for every road. The two later German map headers identify a GDF 3.0 input conversion. The display coordinates and object tables are directly readable from the compiled files. The observed size reductions include quantized tile-relative coordinates, scale-dependent generalization and shared DX tile extents. Navigation payload compression and record semantics remain undetermined.

## Reproducing the measurements

Run the [Python verifier](../../../../scripts/atlas/blaupunkt/verify.py) on an original local image. It requires only the standard library. The optional 2003 control is [Eurostat's NUTS 3 label-point GeoJSON](https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_LB_2003_4326_LEVL_3.geojson), SHA-256 `357d7628adb1867ce2223d1e7e5f429592235746df877b8b76aef5088f1d202d`.

```sh
python3 scripts/atlas/blaupunkt/verify.py "$image" --nuts "$geojson" --inventory > "$local_report"
```

The final line is the aggregate JSON report. Preceding lines reproduce the linked TSV byte for byte. The verifier checks the image pin, directory endian copies, known short extents, level counts, index continuity, every block's internal length, object-array bounds, vertex spans and complete coverage of the map file by distinct blocks. Non-DX stores six-byte tile references. DX uses eight. Children subdivide each parent west to east and south to north. Non-DX also stores an absolute tile centre. Across every level it agrees with the computed grid to within 0.000001 degree. Local signed 16-bit coordinate pairs scale by the level's shift and 360/2³² degrees. DX omits the stored centre.

| Edition | Tile references at levels 0 / 1 / 2 / 3 | Distinct tile extents | Finest areas / lines / point symbols | Finest line vertices |
| --- | --- | ---: | --- | ---: |
| Plus | 1 / 24 / 1176 / 117600 | 118801 | 104261 / 111987 / 99552 | 737083 |
| Benelux | 1 / 9 / 900 / 90000 | 33835 | 197806 / 21087 / 32817 | 79863 |
| Süd | 1 / 12 / 1200 / 120000 | 121213 | 379636 / 26097 / 93638 | 149409 |
| 2004/2005 | 1 / 12 / 1200 / 120000 | 82898 | 912076 / 52525 / 172438 | 193089 |

Counts describe displayed objects across tile references. A line can cross a tile boundary and appear in pieces. The reader checks the observed ring convention on every level. All three newer maps repeat the first vertex at the end of each area. None of the Plus areas repeats it.

### Independent geographic checks

The 1992 Digital Chart of the World EURNASIA disc was available on the owner's GIS mirror. Join GAZETTE/GAZETTE.PFT to GAZETTE/END by record ID and select “Built up area”. Their SHA-256s are `a907bb1ccb6b8b79abff1d11eb107d919ed2f5aead558cd04577922be927b8f9` and `a1e7ba00a15c819a99a7dc178cd338d18a7a3899d9ec061b30bdc1209b10fc60`. The reader carries the independent coordinates of eight German and six Benelux cities. For each it measures the nearest finest-level point with an exact name or slash-separated alias in its first F1 attribute. The 1992 control predates these products by 6–12 retail years. Built-up-area positions and city symbols can differ within a city.

| Edition | Exact names recovered | Distance range to reference city |
| --- | ---: | --- |
| Plus | 8/8 | 0.09–5.80 km |
| Benelux | 6/6 | 0.24–1.06 km |
| Süd | 5/8 | 0.36–2.29 km. Berlin, Hamburg and Dresden absent from this point sample. |
| 2004/2005 | 8/8 | 0.36–5.74 km |

Road alignment gives a different result. The [nine Rijkswaterstaat NWB carriageway start vertices](mapsource.md#freeway-geometry) date to 1 Jan 2001. Against decoded Benelux level-3 line segments in nearby tiles, RW1 distances were 1198, 3253 and 1981 m. RW2 gave 770, 1175 and 1264 m. RW4 gave 3284, 4690 and 1137 m. Only 1/9 fell within 1 km, even allowing every line class to match. This cannot identify the corresponding carriageways. A street build needs the NAV data or another verified source of street geometry and names.

### Traffic locations

NTL stores a sorted index of location IDs. The verifier resolves each reference, checks the ID at its target, and requires the groups to cover the full data section without gaps or overlaps. DX offsets and lengths count 16-bit words, while Süd uses bytes. The German files have 241 block IDs and 3,053 member IDs apiece. Of the member coordinate pairs, 2,801 fall in the regional test window (0–20° E, 45–56° N), 202 are zero and 50 are outside it. Several outside pairs appear reversed. The reader excludes them without correction. The four additional 156-byte DX NTL files are empty tables. Benelux has one Dutch table with 348 block IDs and 3,710 members, including 610 regional pairs and 3,100 zero pairs.

For the 2003 Eurostat check, match the case-folded NUTS 3 name before its first comma to the traffic block label, then measure from the statistical label point to the nearest valid member. Both German tables matched 85 regions, 80 within 20 km, median 5.05 km. Benelux matched one region at 3.82 km. This tests regional placement. The areas of NUTS units and the placement of their labels differ from traffic reporting areas.

## Edition decisions and rights

- **Plus 1998 — no build.** The complete vector display map supports place symbols. Named road geometry and the CDF network remain unverified. A complete redump is needed for CDF01504 and the missing product information. The Bosch notice and surviving image provide no public edition grant.
- **Benelux 2001 DX — no build.** The Dutch agreement on the [package insert](https://archive.org/download/cd-1-1151-v-2/3.jpg) covers both software and digital maps, limits use to one vehicle navigation system and restricts copying, combination, disassembly and derivatives. The disc face also restricts reproduction. Public conversion would require separate permission from the rights holders. The measured road comparison independently fails to establish street coverage.
- **Süd 2004 — no build.** The readable display and traffic files support a local comparison. The nationwide footprint of the traffic table exaggerates the extent of southern display detail. Obtain complete media, the edition's accompanying agreement and authorization before considering distribution.
- **Deutschland 2004/2005 DX — no build.** Complete file extents and readable geometry establish technical feasibility for a display layer. The image identifies a protected Tele Atlas/Bosch product. No redistribution grant was found in the supplied material. Obtain edition-specific authorization and validate the navigation layer before an edition build.

No German package agreement accompanied these three archive images. The Benelux terms are evidence for that product only. No map payload, extracted feature collection, derived image or build ticket accompanies these findings.
