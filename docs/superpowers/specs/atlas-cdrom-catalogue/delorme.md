# DeLorme Street Atlas USA readback (#2535)

**Decision. Keep the 1991, 1993 and 2001 US street editions unbuilt.** Deluxe supplies a readable named road graph and a January 2001 supplier release. Its license restricts reuse in another mapping database. The earlier discs yield named place coordinates and indexed street tiles. Their street-object payloads and source releases remain unresolved. None of the three provides a verified redistribution grant for an Atlas edition.

## Media and chronology

SHA-256 covers each entire download, including 151,152,640 bytes after the 1.0 ISO filesystem. The four byte lengths and independently calculated SHA-1 digests also match the Archive file manifests. The inventories list every regular file in the ISO namespace.

| Release and source | Image bytes | SHA-256 | File inventory |
|---|---:|---|---|
| [Street Atlas USA ED 1.0, Windows/XMap](https://archive.org/details/DeLORME_Street_Atlas_USA_DeLorme_Publishing_1991) | 625606656 | `1ba2fdefe6efaa11a7c97e5cf95c91fc213cd697241ce41e9ac9cf690795ceff` | [163 files](delorme/v1.txt) |
| [Street Atlas USA 2.0 for Windows](https://archive.org/details/DeLorme_Street_Atlas_USA_v2.0_Win31_1993_Eng) | 642504704 | `76d135cf64a25a6b064905ad2145124c3476686825552dd3f41cf3d9ab6a4a45` | [76 files](delorme/v2.txt) |
| [Deluxe setup, 1_SADLXSETUP.iso](https://archive.org/details/street-atlas-deluxe-usa-2001) | 456214528 | `32474adda407b7bd9935a94a727f7f46998a177504b078a646b3637e57e969fc` | [100 files](delorme/deluxe-setup.txt) |
| [Deluxe data, 1_SADLX1.iso](https://archive.org/details/street-atlas-deluxe-usa-2001) | 589230080 | `86ed74a19658fed9e0906b691d91609b6947d56b11297c922adb1168ef005024` | [8 files](delorme/deluxe-data.txt) |

- **1.0.** The photographed disc says ED 1.0 and carries DeLorme Publishing's 1991 copyright. The ATLASUSA_1N volume was mastered February 14, 1992. The four vector files date from August through October 1991. The publisher's `ATLAS/XMAPVIEW.HLP` identifies the Census Bureau's TIGER database as a source of street names and describes DeLorme's revisions. The help does not date that extract. The 1990 Census is a contemporary control. The reviewed material establishes no permission to distribute the compiled maps.
- **2.0.** The label identifies the Windows edition and restricts use to licensees. The two street datasets date to August 27, 1993 and the volume to August 30. The map engine exports TIGER feature-code routines and supplies a feature table. No dated supplier extract was identified. The single-user terms in `NOTES/LICENSE.TXT` identify a proprietary compilation and prohibit external cartographic publication and reuse to create another database.
- **Deluxe.** The setup disc was mastered December 6, 2001. The data disc was mastered September 21 and its display vectors were built September 16. The setup cabinet's `SADLX1.reg` sets the print credit to DeLorme and **GDT, Inc., Rel. 01/2001**. This identifies the credited release without dating individual street surveys. The data disc's `cd.txt` gives the internal build as `db 1.9; v 1.1`. The setup cabinet's `Help_Files/license.txt` and User Guide identify proprietary compilations and limit electronic use and database integration. The paper-map permissions do not cover an Atlas street database.

The Macintosh releases, versions 3–8 and the 2003 edition listed in the catalogue were outside this readback.

## XMap street tiles and gazetteers (1.0 and 2.0)

Both discs describe their vector layers and Peano indexes in `DATASET.DAT`. The Windows viewers are `MAPS1.EXE` and `ST2.EXE`. Version 2's `ST.DLL` exports `READ_STREET_TILE`, `GET_GEOBJ_BITS` and `GET_GEONAME_BITS` and contains a street-name fragment dictionary. Each IND row contains a 12-byte member name, two little-endian u32 offsets delimiting the DAT span and a zero u16. Sorting by start allows the reader to test every range for bounds and overlap. The two 2.0 directories cover every byte of their DAT files. The earlier directories leave some bytes unindexed.

| Disc | Layer | Indexed spans | Unindexed bytes |
|---|---|---:|---:|
| 1.0 | M1 (overview BTA) | 4 | 0 |
| 1.0 | WEST | 295000 | 22281674 |
| 1.0 | 3_9J | 6247 | 1200 |
| 1.0 | 22103 | 101 | 0 |
| 2.0 | ST21113B | 246033 | 0 |
| 2.0 | ST2M1T9B | 6468 | 0 |

Each understood ST0 tile starts with six bytes. Bytes 2–5 count directory entries in four groups. Each entry has two little-endian words, a payload length and a count. The directory, all payload lengths and the additional table must account for the exact indexed length. The additional table occupies byte 1 times one byte for versions 1 and 3, or six bytes for version 7. This balances all 252,501 street tiles on 2.0 and 301,340 on 1.0. Eight consecutive named WEST entries, KMD86EF0 through KMD86F28, start one byte before a plausible version 1 header. The computed end is also one byte beyond each indexed end. The reader reports these spans and leaves the disputed byte unassigned. The four M1 overview blocks use another layout. Street-object bit packing, vertex origin and the link from an object to its name remain open.

**Named point control.** Each 1.0 state GAZ record begins with the preceding and current record sizes, followed by its name and two little-endian u32 coordinates. Every backward length agrees with the previous forward length. Version 2 compresses place names by retaining a byte-counted prefix of the previous name and appending a byte-counted suffix. Read the state, two coordinates and three trailing bytes. Both national files parse to EOF and match their IDX record counts. For both editions latitude is `256 − y / 2²³` and longitude is `x / 2²³ − 256`.

The comparison joins by state and uppercase name after removing one Census legal-place suffix. Only unique in-range DeLorme candidates count. Census internal points and named map locations can differ within a place. Distances use a local equirectangular approximation. The 1990 archive SHA-256 is `e3f58dea268d5017f8608e2825891c6f1bf60cc4aa415747320c0de3fcac9335`. [Census geography and vintage](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.1990.html) · [Comparison archive](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/places.zip)

| Layer | Records | Outside world bounds | Census rows matched | Within 5 km | Median separation |
|---|---:|---:|---:|---:|---:|
| 1.0, 51 state/DC files | 88497 | 5 | 21341 | 20325 | 393 m |
| 2.0, PLACE | 175695 | 0 | 20087 | 19583 | 381 m |
| 2.0, PLACE2 | 175695 | 0 | 20087 | 19583 | 381 m |

## Deluxe display and routing

The data CD's `Data/Vec.cov` describes six EarthaQuadVector1 magnifications. `VEC.VI` starts with the group count, then a four-byte field. Each group has two magnification bytes, a u16 count and that many 20-byte rectangle/offset entries. The 212 rectangle entries address offset tables in VI. Bounds are ordered and adjacent tables agree on their shared VEC.V endpoint. Across 159,496 slots, 9,409 have zero length and 150,087 start with bytes 06 0B or 06 0C. The final offset equals the 587,794,769-byte VEC.V length. These are container checks. The display primitive codec remains unresolved.

The **setup** CD supplies a separate routing representation inside its InstallShield cabinets, under `Binary_no_reg/Route`. This layer stores uncompressed fixed-size graph records and tile-local, length-prefixed names and shapes.

| File | Layout and invariant |
|---|---|
| Nodes.ind | 1,033 little-endian 18-byte rows (`HHIHIHH`). Tile X/Y, first node, node count, NameShap byte offset, name bytes, shape bytes. Node spans cover Nodes.dat in order. Name and shape spans, sorted by file offset, cover NameShap.dat exactly. |
| Nodes.dat | 849,087 twelve-byte rows. Unsigned X and Y reproduce both degree-tile identifiers via a 23-bit right shift. The third word packs the first edge index into 28 bits and degree into four. |
| Edges.dat | 1,727,673 eleven-byte directed rows (`IHHHB`). Every destination node resolves. All adjacency spans together visit each physical edge exactly once. Of these, 1,700,422 reference names. The second word and trailing attribute byte are left uninterpreted. |
| NameShap.dat | 12,004,412 bytes. Each name starts with its byte length and can contain pipe-separated aliases. Each shape starts with its vertex count followed by u32 XY pairs. Every tile section ends on its declared byte boundary. Every edge's two offsets resolve to record starts within its source tile, or equal 0xFFFF for absence. The shape sections contain 851,741 stored intermediate vertices. |

**Independent road control.** Take all named intermediate route vertices in the Orange County interior rectangle 117.95–117.85° W, 33.65–33.80° N. For each vertex, measure the nearest segment on a Census road whose full primary name matches any GDT alias, ignoring case. Use both RT1 endpoints and all RT2 bends. Count both directions where present. The county file carries version 0301 (March 2001) and the archive SHA-256 is `f8864be7d8c2c45b22cabe8a14837986fdd418e1cd7b2fa8ed9699c68f132b7b`. Of 80 named vertex observations, 67 match a Census name. Of those, 65 fall within 100 m. Median and 90th-percentile separation are 18.7 and 66.8 m. This checks names and interior bends together. Local street completeness, address ranges and turn semantics remain unverified. [Census county control](https://www2.census.gov/geo/tiger/tiger2k/ca/tgr06059.zip)

## Reproduction

Extract each ISO with `7z x` to its own directory. Run `unshield -d setup-files x data1.cab` with the setup cabinets together. The readers take extracted input and print aggregate measurements. No media or map payload is needed for the app's runtime.

```sh
python3 -B scripts/atlas/delorme/discs.py v1 v2 deluxe-data places.zip
python3 scripts/atlas/delorme/route.py setup-files/Binary_no_reg/Route tgr06059.zip
```
