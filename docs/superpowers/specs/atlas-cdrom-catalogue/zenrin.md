# Zenrin street maps of Japan

[Issue #2533](https://github.com/codebutler/yore/issues/2533) follows the Fujitsu OEM and six PSP releases in the [Japan catalogue](japan.md). **No public Atlas edition for any of the seven releases.** We can read named points, walk tile directories and decompress map archives. A street edition still needs validated road shapes, street names attached to the correct shapes, and redistribution permission. The earlier GSI Japan 2000 edition supplies an independent control for the OEM discs.

## Releases and build decisions

| Release | What the media establish | Edition decision |
| --- | --- | --- |
| Zenrin 電子地図帳 Z II for Fujitsu, spring 2000 bundle | Three CDs. The system cabinet carries base maps and nationwide search data. East and West carry fine town-map tiles. Seven tile extents fail the reader on the archived masters. | **No build.** Named city halls and tile bounds decode. Street feature semantics remain open. |
| みんなの地図, April 2006 | ULJS-00051. Multiscale display records, address and station dictionaries. Sony documents municipal mergers through August 2005. | **No build.** Independent station control passes at point-layer scale. Street classes and names remain unresolved. |
| みんなの地図 2, April 2007 | ULJS-00104. Nationwide display data plus a separate pedestrian network. | **No build.** Display records and compressed network blocks parse. Edge connectivity and street-name associations remain unresolved. |
| みんなの地図 2 地域版 東日本編, August 2007 | ULJS-00116. Eastern detail, network and station search. | **No build.** More detail than the national release in the chosen region. A national station lookup does not establish local road coverage. |
| みんなの地図 2 地域版 中日本編, August 2007 | ULJS-00117. Central detail. This image has its own map and network counts. | **No build.** Same structural reader and separate media verification. Road geometry and attribution remain open. |
| みんなの地図 3, April 2008 | ULJS-00139 runs the map and includes station search. ULJS-00140 installs additional display data, including whole-file LPZ compression and extended directory entries. | **No build.** Both discs contribute map data. Neither the decoded station layer nor the install directory establishes a publishable street layer. |
| みんなのナビ, November 2009 | ULJS-00211 and ULJS-00212. Sony nav-u engine, walking network, CRI archives and KWI members. Tokyo municipal search points decode. | **No build.** Address points have an independent control. Road classes, linework and routable topology remain unqualified. |

Zenrin and Sony identify the map supplier and software partnership. Sony dates Chizu 1's municipal information, describes the different geographic detail of the regional versions, and identifies the two Chizu 3 discs. Its joint Navi announcement dates that release to **2009**, beyond the catalogue's tentative 2006–08 span. Sony also announced a western Chizu 2 regional release. The linked catalogue supplies images for the eastern and central ones. [Chizu 1](https://www.sony.jp/store/press/060201.html) · [Chizu 2 and regional editions](https://www.sony.jp/store/press/070604.html) · [Chizu 3](https://www.sony.jp/store/press/080204.html) · [Navi and nav-u](https://www.sony.com/ja/SonyInfo/News/Press/200908/09-0828/)

## Media identity

[Media manifest](zenrin/media.tsv) records the exact Internet Archive item and image name, byte length, archive SHA-1, locally computed SHA-256, primary-volume creation date, file count and inventory filename. Each compressed TSV expands to one row per regular file in the primary ISO directory with its path, start sector and byte length. The writer sorts by path. The archive SHA-1 and byte length were checked before qualification. The scope is all eleven map images, excluding the four unrelated Fujitsu recovery/application ISOs. The disc IDs and Japanese titles come from PSP_GAME/PARAM.SFO. Image dates record mastering. Component ages vary within the same image. The Chizu 2 and 3 maps have no verified common survey date. The N02 years below date the comparison data.

## Fujitsu OEM

The root Shift-JIS README on the system CD identifies 電子地図帳ＺⅡ. Fujitsu dates ME3/505P to its January 2000 range. The volume timestamps for EMZ2_V11 and V12 are 5 August 1999, and EMZ2_FJT is 19 August 1999. Town-map file timestamps include 1 June 1999. These constrain the data vintage to the time of mastering. They do not establish a common survey date. [Fujitsu release list](https://www.fmworld.net/product/former/deskpower/d_m.html)

Unshield 1.6.2 lists 13,900 files in the system disc's InstallShield data1 cabinet. The [cabinet inventory](zenrin/emz2-fjt-cabinet.tsv.gz) gives the component path and expanded size for each file. Its inventory includes emZmain.exe, emapZ.exe, Z help, 47 prefectural address indices, 523 POI files, and MAPDAT families GEOGRA, TOPOGR and HL. The 5,022 cabinet MAPs include resources beyond those MAPDAT directories. The two regional CDs add a spatially indexed TOWNMP layer with little-endian bounds and variable-length, typed feature records. The system help describes scale-dependent map labels and the README describes UTM handling inside the application. A projection used for display does not determine the units of the on-disc bounding boxes.

| Town-map check | East | West |
| --- | ---: | ---: |
| Regular files on ISO | 20,938 | 24,170 |
| Valid TOWNMP tiles | 20,929 | 24,160 |
| Blocks, 16 per valid tile | 334,864 | 386,560 |
| Typed records consumed | 2,621,893 | 3,101,231 |
| Unreadable tile extents | 2 | 5 |

A valid tile starts with FA 00 FF FF, followed by west, east, north and south. The 16 offset/length pairs at byte 52 account for the payload. Every block has six layer slots. Empty slots use the absent-offset sentinel. The reader walks the nested group directories, checks that adjacent sections meet exactly, and consumes every record's four-byte header and declared byte length. Seven named extents fail the signature. The reader accepts each exception only at its recorded path with its measured SHA-256, reports it as unreadable and excludes it from successful counts. The defect's origin is unknown. The archive checksum alone cannot validate internal tiles. No generic image codec was needed to parse these records. The record grammar and searchable points support structured vector content. The class-to-road mapping and vertex encoding remain open.

The city-hall table in M001002.DAT has 693 spatial entries. Each 12-byte entry links to a distinct 21-byte named record that points back to the original entry. We interpreted positions as tenths of arcseconds on the Tokyo datum and tested eight city halls from Sapporo to Naha against the year-2000 GSI settlement file, using an explicit Japanese/romanized crosswalk and the nearest same-name settlement. All eight matched. Separation from the settlement representative was 904 m at the median and 3,564 m at the maximum. Applying the same units to the TOWNMP bounds placed 134 of 3,284 GSI settlements inside an East tile and 158 inside a West tile. These are tests of the **detail layer**. The system cabinet supplies wider-area maps. The comparison measures neither road accuracy nor national street coverage. [GSI control provenance and pinned inputs](../../../../scripts/atlas/global-map/README.md#japan-10)

## PSP display and search

| Chizu disc | Display files | Display blocks | Display records | Network blocks |
| --- | ---: | ---: | ---: | ---: |
| Chizu | 1,021 | 151,168 | 7,198,841 | 0 |
| Chizu 2 | 1,030 | 151,248 | 9,263,436 | 590,343 |
| Higashi | 1,999 | 278,650 | 17,349,692 | 309,734 |
| Naka | 1,609 | 236,357 | 14,189,957 | 159,911 |
| Chizu 3 system | 1,026 | 151,230 | 9,221,436 | 594,204 |
| Chizu 3 install | 3,406 | 450,119 | 30,995,176 | 0 |

Chizu 1 through 3 share an on-disc display grammar. The software's internal engine name remains unknown. The Chizu application stores mapdata separately from sound, fonts, UI images and station search. Display files have a count and a directory of unique spatial keys and byte lengths. The 8-byte directory entries become 16 bytes on the Chizu 3 install disc. DATs can hold the directory directly. The 1,927 DAPs on the install disc wrap it in LPZ. Every install entry contains the modulo-2³² sum of complete little-endian 32-bit words in its expanded block. All 450,119 block checksums match. A second check uses header_checksum.inf on the system UMD. Its 3,406 basenames identify every install file, and its separately stored checksums match the sum over each expanded file's block directory including its count. On the measured display blocks a 4-by-4 subtile directory gives word lengths. The reader checks each subtile's record count and walks the low ten length bits of each typed record, consuming its entire subtile. Empty blocks can carry the absent-offset marker. These scale-dependent feature records are evidence of a vector display format. No per-street attribution follows from the numeric feature type alone.

Chizu 2 and later have separate keyed pedestrian-network files. Every measured compressed block has an LPZ header with packed and expanded lengths. LPZ reads a one-bit literal flag, then either eight literal bits or an eleven-bit ring index and four-bit length plus two. It starts writing at 2031 in a 2,048-byte ring with its preceding bytes filled with spaces. Initializing that prefix to zero produced plausible output lengths but damaged directory sizes in Chizu 3. The nested lengths exposed the error. The reader checks exact output length, input consumption and terminal padding.

Chizu 1's station file uses LZS with byte flags, a 4,096-byte ring and a different match layout. In both codecs the expanded station dictionary contains five sections: line index, line names, 19-byte station records, readings and display names. The reader verifies table sizes, counts, string boundaries and Japanese coordinate ranges. Station positions are little-endian thousandths of an arcsecond.

### Independent station controls

Each source station was compared with the nearest MLIT station line of exactly the same Japanese name. The reference point is the mean of that line's vertices. Counts include duplicate station names on different lines. The median is over exact-name matches. The last column uses the Tokyo-to-JGD2000 regional three-translation approximation. We fitted no translation to the survey.

| Release | MLIT year | Records | Exact name | Within 250 m after transform | Median raw → transformed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chizu | 2005 | 9,388 | 9,317 | 9,310 | 441.5 → 11.5 m |
| Chizu 2 | 2007 | 9,331 | 9,194 | 9,182 | 439.9 → 23.6 m |
| Higashi | 2007 | 9,299 | 9,219 | 9,211 | 439.8 → 24.2 m |
| Naka | 2007 | 9,299 | 9,219 | 9,211 | 439.8 → 24.2 m |
| Chizu 3 | 2008 | 9,750 | 9,466 | 9,417 | 439.6 → 24.3 m |

A name can match more than one station. Points and line centroids can differ even within a station. Survey revision and spelling differences can affect the unmatched records. These measurements support the station name offsets, coordinate units and datum choice. They offer no independent test of routable edges or line classes. [MLIT N02 railway data](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-v3_0.html) · [2005 survey lineage](https://nlftp.mlit.go.jp/ksj/jpgis/meta/N02/N02-05/KS-META-N02-05.htm)

## Navi

On the 2009 system UMD, Navigation.prx, MapManaging.prx, PlaceEngine and WalkNavi accompany eight CPK archives in share/MapData. The first UMD contains 38,223 CPK members, including 27,379 compressed members, plus 595,628 LPZ walking-network blocks outside the CPKs. The second UMD supplies seven more archives with 22,709 members, including 18,923 compressed members. It supplies further KWI, map parcel and search data. The compressed members have CRILAYLA headers. The reader parses the big-endian @UTF metadata, enumerates the named TOC or the low/high ID tables of the ITOC, checks the count, member extents and expanded sizes, and walks the reverse bitstream for every compressed member. The named archive includes ALLDATA, FREEWAY, PCLMNG, UNITMNG and other KWI members alongside picture, sound and UI resources. ALLDATA_0.KWI identifies Sony and Zenrin in its own header. The SMF descriptor dates the nationwide map to spring 2009 and lists all 47 prefecture codes. The walking network uses Chizu-family LPZ blocks. These findings distinguish Sony's nav-u application, the CRI archive/codec and the inner map records. A KWI filename alone cannot establish conformance with a particular navigation standard.

The first address archive's own manifest identifies Ex_ADR13.DAT as member 14. The Tokyo municipal directory stores CP932 names and big-endian coordinates in units of 1/2048 arcsecond. We consumed both record variants through the declared end. All 62 names matched the ministry's 20 March 2009 administrative boundaries. With the coordinates interpreted directly against the ministry polygons, 61 points lay inside their same-name municipality. This checks representative positions at municipality scale. It cannot distinguish nearby geodetic datums or validate street geometry. [MLIT N03 boundary series](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-v2_2.html)

## Rights and reproduction

Zenrin maps were sold as commercial software. No item manifest supplies an Atlas redistribution license. The OEM readme describes installation and use, and Sony's period releases describe consumer use on a PSP, including installation to Memory Stick. Zenrin's published reproduction guidance directs users seeking to reuse its maps to obtain permission. The guidance supplies context for the rights decision. It is not a recovered historical contract for these discs. No grant covering extraction and public distribution of these maps, street records or names was established for any release. Keep images, extracted files, geometry and renders local. A future build would need both permission covering the proposed output and a road-layer qualification. [Zenrin reproduction guidance](https://www.zenrin.co.jp/product/fukusei/) · [Zenrin electronic-map support](https://www.zenrin.co.jp/product/support/software/zi21/index.html)

The [reader and controls](../../../../scripts/atlas/zenrin/) run offline on locally held images. From the repository root, set `media` to the directory containing the ISOs and control archives. Python 3.11+, a C compiler, and pyproj, pyshp and Shapely for the independent controls were used. Only structural metadata and aggregate measurements are written.

```sh
reader="$PWD/scripts/atlas/zenrin"
export ZENRIN_LPZ="$media/zenrin-codecs.so"
cc -O2 -shared -fPIC "$reader/lpz.c" -o "$ZENRIN_LPZ"
for image in "$media"/*.iso; do
  python3 "$reader/verify.py" "$image" --inventory "$image.tsv"
done
python3 "$reader/verify.py" "$media/Minna no Chizu 3 (Japan) (Disc 1).iso" --installer "$media/Minna no Chizu 3 (Japan) (Disc 2).iso"
python3 "$reader/control.py" "$media/Minna no Chizu (Japan).iso" "$media/N02-05_GML.zip"
python3 "$reader/municipalities.py" "$media/Minna no Navi (Japan) (Disc 1).iso" "$media/N03-090320_13_GML.zip"
```

Repeat the station control with the system disc and corresponding N02 vintage from the table. For the OEM control, extract EmapZ_IS/data1.cab and its adjacent data1.hdr from the system ISO, then use `unshield -d oem x data1.cab M001002.DAT`. Run `footprints.py popp.zip /path/to/M001002.DAT "ZENRIN Digtal Map Japan East Map.iso" "ZENRIN Digtal Map Japan West Map.iso"`. The control scripts pin the public source hashes. The two named GSI manual-download directories on the NAS were empty when checked.
