# NAVTECH North America 2002-1 and DaimlerChrysler Navigation 2003

Rank 15 groups the DVDs by supplier and vintage. Each has a different physical database and a separate edition decision. Both Internet Archive originals were read locally. The inventory gives every ISO file path, start sector (2,048 bytes), byte length and SHA-256. The UDF file listings from 7-Zip agree with the ISO directories on all 60 case-folded paths and byte lengths. [File inventory](navtech-inventory.tsv) · [Investigation #2538](https://github.com/codebutler/yore/issues/2538)

| Original image | Volume | Bytes | Local SHA-256 |
| --- | --- | ---: | --- |
| SDAL 11.15.02.iso | SDAL_11_15_02 | 4,894,930,944 | 649a44450eefd32077e405b44327cba88df8485f6841fdabe9b3ce65d65eb5d2 |
| V03-12-NT22-AR0211-CS09-REWORK.iso | V03_12_NT22 | 7,174,160,384 | ceb8e921356531516acd7ad9494e2018973cf409050e315d1757ac0f2797c091 |

The local SHA-1 digests agree with the uploader's Archive file manifests, respectively `6bef3a0efa2780881f36b65fcb6b8b6cb9ebead1` and `10ec5157760d3e3ce4ee7ad57961d6f8f76f0729`. [2002-1 metadata](https://archive.org/metadata/navtech-navmapsdvd-2002-1) · [2003 metadata](https://archive.org/metadata/daimler-chrysler-navigation-dvd-2003)

## North America 2002-1

**Edition decision — no build.** The DVD contains a partially readable vector routing database. A publishable street edition would require segment geometry, its join to verified street names and house-number ranges, and permission to redistribute the resulting map. The Archive item attributes the product to NAVTECH. Its metadata supplies no map-data licence. The physical-format reference has its own adopter terms for implementation. Neither source supplies a grant to distribute a map edition. [Archive item](https://archive.org/details/navtech-navmapsdvd-2002-1) · [NAVTECH PSF reference, title and rights pages](https://z90.pl/saab/icm3/SDAL_spec.pdf?download=1)

**Vintage.** The volume label contains 11.15.02. The five pairs of regional files have June 11, 2002 modification dates. The UDF volume creation date is January 22, 2003. Those dates identify distinct events. The regional headers' GDF version field contains strings beginning with `03.50`. The street survey cutoff is unknown.

**Which specification applies.** The comparison reference is NAVTECH's *PSF Specification for SDAL Format Version 1.7*, document revision 0.4, October 1999, SHA-256 `efe88340cb02623b1d8165b96d657cafb5a93f1bf81bc00a594d68c23d275c12`. Sections 1.2.4, 1.4, 1.7, 2.4 and 3.2 describe parcels, coordinate units, compression, regional headers and routing nodes. Several fields agree with the DVD. The example CD layout uses 0.SDL and 1.SDL. The DVD has an MTOC and named regional pairs, and its parcel lengths can use more than six bits of the identifier's high byte. Use the lengths and offsets verified on this release. The edition label and the GDF version do not establish a PSF revision. [NAVTECH specification](https://z90.pl/saab/icm3/SDAL_spec.pdf?download=1)

**Media checks.** The ISO has 34 files. MTOC has 28 named entries whose ordinals and filenames resolve against the directory. REGION and REGIONS are byte-identical. Their 36 translated labels cover eight language bits for each of five region identifiers. The catalogue points to both members of each pair, and the map member repeats its database name. CARTOTOP, KDTREE, INIT and language-specific voice files have distinct roles. The root index in the second sector of each map file identifies a chain of big-endian parcels. A parcel repeats its address in the low 24 bits in units of 256 bytes. Its stored extent in these files is (high byte + 8) × 256 bytes. The verifier checks the self-address, extent and compressed bit span before reading a routing rectangle.

The reference describes LZ back-references with Huffman coding and separately compressed name records. Compressed route headers on this DVD identify both a compression type and a bit count with an in-bounds payload offset. The reader handles base-layer node and segment block tables in uncompressed routing parcels. It checks the record count against the block count and follows each block's length table to the next block boundary. It decodes node coordinate deltas in units of 0.00001 degree and checks containment in the parcel rectangle. A type 9 navigable-feature parcel in D3561621 has an offset table at 0x3c and individually encoded records starting at 0x90c. Treating every type 9 index slot as a direct 15-bit record pointer fails on the western file at parcel unit 2,909,250, slot 956 (zero). The type 9 name decoder and joins to segments and ranges remain unresolved.

| Region | Consecutive parcels | Type 0 route rectangles | Uncompressed base parcels | Nodes | Segments | Sector padding bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Western USA | 85,234 | 11,828 | 160 | 19,639 | 26,824 | 1,792 |
| North Central USA | 118,445 | 13,945 | 233 | 57,041 | 74,377 | 768 |
| Southern USA | 124,886 | 15,424 | 269 | 49,220 | 64,813 | 0 |
| North Eastern USA | 84,891 | 9,011 | 153 | 35,241 | 45,613 | 256 |
| Canada | 12,200 | 1,251 | 72 | 7,511 | 10,483 | 256 |

Across all five chains, 425,656 parcel headers resolve. 363,401 carry a nonzero compression code ending in 0x02. The node and segment columns count only the readable uncompressed base parcels.

**Independent geometry control.** Hamilton County was selected because its Chattanooga area contains a concentration of readable base-layer nodes. The 2002 RT1 file supplies 21,922 named road chains and 17,774 distinct endpoints at SDAL precision. Inside the bounding rectangle of those endpoints, 1,917 of 2,725 distinct north-central-file nodes and 68 of 239 southern-file nodes have a Census endpoint within 0.00030 degree on both axes. Translating the same samples 0.05 degree east gives 282 and 2 matches. For a separate name check, type 254 basename B-tree parcels yield bounded ten-byte keys. Taking only NUL-terminated ASCII letters, 122 of 476 distinct north-central keys occur as basenames in Hamilton County. The western file also shares 101 of 426. This is a vocabulary check across a region and a county, too coarse to attach a particular name to a nearby node. Regional files can overlap. These samples test node position, without establishing line connectivity, street names or positional accuracy across the entire DVD.

## DaimlerChrysler Navigation 2003

**Edition decision — no build.** The disc face gives MOPAR 05064033AA and credits DaimlerChrysler, Navigation Technologies and Alpine Electronics, each dated 2003, with rights reserved. The ISO's ZH100 readme identifies the Chrysler RB1 application, dated August 19, 2003. The map files have August 2003 modification dates and the UDF volume dates to September 15. A field-survey date and a map redistribution grant remain unverified. The Alpine name indexes are readable. Building an edition also requires a verified link to street geometry and address ranges. [Disc photograph](https://archive.org/download/daimler-chrysler-navigation-dvd-2003/0_V03-12-NT22-AR0211-CS09-REWORK.jpg)

**Engine and storage.** The ISO has 26 files. BAS, ROA, CIT and SIG start with APNHALDB and identify HAL00 US version 0.3. BAS also contains ALPINE01, ALPINE03 and ALPINE04 structures. Voice data bears Alpine's copyright. The BMP is an auxiliary image. The road, city and sign indexes hold spatially grouped records with readable text. The base map's geometry encoding and compression remain unverified. Three linked AR containers have their own directory. For all 21, 180 and 96 members respectively the reader checks the outer file size, next-container reference, directory length, member bounds and auxiliary spans. Regional member names include a range-related candidate, rng, whose field semantics remain unverified. Applying the SDAL CD specification to these Alpine files would yield incorrect offsets.

| Alpine index | Spatial groups | Indexed records |
| --- | ---: | ---: |
| ROA | 1,012 | 4,290,932 |
| CIT | 1,014 | 40,253 |
| SIG | 721 | 102,439 |

Each 12-byte group entry carries a key, count and two offsets. Exactly six bytes per record fill the secondary index. Every record starts where its predecessor ends, and their lengths sum to the next group's payload offset or EOF. Counts refer to records and can include repeated names. For the Florida Keys comparison the reader uses the simple one-name form and checks the base-name and suffix lengths against the record length.

**Independent name and grid control.** In BAS the six little-endian ALPINE03 grid words scale by 9,216,000 to a latitude/longitude origin of 20, −130, spacing of one degree in each direction and spans of 35 by 64 degrees. Reading the high and low key bytes as row and column puts group 0x0430 in 24–25° N, 82–81° W. Its city records include Florida Keys localities. Of 8,489 named road chains in the 2003 Monroe County control, the subset with both endpoints in that cell supplies 1,271 distinct uppercased base-name-plus-type strings. Exactly 800 of those match the 1,086 distinct simple road names read from the Alpine group. Directions and aliases are excluded from the comparison. The test establishes coarse geographic placement and name agreement. Individual street polylines and routable connectivity remain unverified.

## Reproduction

In private copy-on-write mappings, flipping one bit of the western SDAL root self-address caused a region-root check failure. Flipping one bit of the first Alpine road group’s secondary-index offset caused a directory-extent failure.

Use Python 3.10+ and xorriso with local original images. The verifier emits aggregate measurements. Only the media inventory and measurements belong in the repository.

```sh
python3 scripts/atlas/navtech/verify.py 2002 "$SDAL_ISO" "$TIGER_2002_HAMILTON_ZIP"
python3 scripts/atlas/navtech/verify.py 2003 "$RB1_ISO" "$TIGER_2003_MONROE_ZIP"
xorriso -indev "$SDAL_ISO" -find / -type f -exec report_lba --
```

The controls come from Census TIGER/Line RT1. Both runs select named road chains with an A-class CFCC. The 2002 Hamilton County, Tennessee archive (47065) has SHA-256 `ee19dea238ab6bbf0b053737dd9b47721f0dfb1570c6d8303caa75adeec876be`. The 2003 Monroe County, Florida archive (12087) has SHA-256 `18a9a3dab1ba83dc312a7494fba420e191cb3252599dbd9a159698ead6763775`. These comparisons test geographic agreement at the stated resolution. They cannot establish the supplier's survey lineage.
