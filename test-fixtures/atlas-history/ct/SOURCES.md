# Connecticut clips of the history disc's sources

Written by `scripts/atlas/history/fetch-ct-fixture.mjs` from the source
mirror that `scripts/atlas/history/fetch.mjs` fills. Rerunning the script on
the same mirror writes byte-identical files. Every source below was fetched
on **2026-11-20** by a plain HTTPS GET. The sha256 is that of the file as
downloaded. For NHPN it is the inflated member read by HTTP range, and the
mirror's `manifest.json` records the same values.

| Files | Source | Fetched file, bytes, sha256 | Clip |
|---|---|---|---|
| `canals.{shp,dbf,prj,cpg}` | Jeremy Atack, 19th-century canals GIS file (Vanderbilt), `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2017/03/19thC_Canals_March2017.zip` | 955,228; `5e0fef920abe3ce3e8c90e7ce0b7fe9b2c72683b67c0dca138637a1a56752bef` | whole file, byte for byte (155 rows) |
| `rail.{shp,dbf,prj,cpg}` | Jeremy Atack, railroads 1826–1911 GIS file (Vanderbilt), `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2024/09/RR1826-1911Modified103123.zip` | 16,333,253; `884c56054b798073ed71f7f7a05ddbb5af4b4336fd48dd68397df384058dff65` | `STATENAM = "Connecticut"` (309 of 76,849) |
| `steamboat.{shp,dbf,prj,cpg}` | Jeremy Atack, steamboat-navigated rivers GIS file (Vanderbilt), `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2016/02/SteamboatNavigatedRiverContigUSAprojection.zip` | 4,801,640; `a7a15651361f4d8cdb28161bc6489ae5703b7cfedab1f3b332d07a439aeddd4d` | bbox meets CT's Albers bbox, from lon/lat `[-73.73, 40.98, -71.78, 42.05]` (5 of 226) |
| `newberry.{shp,dbf,prj}` | Newberry Library, Atlas of Historical County Boundaries, Connecticut, `https://digital.newberry.org/ahcb/downloads/gis/CT_AtlasHCB.zip` (`CT_Historical_Counties`) | 2,148,825; `cbbe6d97387c624e07084c46d62cee16ee56da56921f0afd74859687d34753e5` | as-is (140 rows) |
| `gnis-hist.txt.gz` | USGS GNIS, historical features topical gazetteer (2021 archive), `https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/TopicalGazetteers/HIST_FEATURES.zip` | 5,106,950; `9b2a8409ae729b98b5fd6ba4e1713ce48c7b4e8ad24718d799ca01557109146e` | header + `STATE_ALPHA = CT` (1,196 of 168,673) |
| `gnis-desc.txt.gz` | USGS GNIS, feature description history, `https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Topical/FeatureDescriptionHistory_National_Text.zip` (changes upstream; not pinned) | 5,351,073; `93beabba583e75bef016382dd826c0d5f2c5d0e4004d7230880c8a1eb1743ed5` | header + the rows for those 1,196 ids (215 of 242,053) |
| `nhpn.{shp,dbf,prj}`, `nhpn-t01.dbf` | US DOT FHWA, National Highway Planning Network v1995, from the BTS National Transportation Library repository, `https://ntlrepository.blob.core.windows.net/lib/80000/80000/80085/NTAD_NHPN1.zip`, member `NTAD1996_SHP_Final_NHPN_1995.zip` | 30,916,351 (member); `8845f093ff0cbf0a62fab27941c8d71a8c62c074e64a9c2c9ff3d27400c41257` | `NHPN_T01.STFIPS = 9` and the matching `NHPN_1996` shapes, joined on `ID = LINKID` (852 of 107,448) |

The `.shp` clips are rewritten by `writeShp`, and their coordinates are
identical. The `.dbf` clips copy the source records byte for byte
(`clipDbf`). The text clips keep each source line verbatim. The script reads
every clip back and compares it with its source rows.

**Not here:** `pr511.csv` and `routelog.csv`. Their only known source,
`data.nber.org/transportation/HighwayData/`, has a robots.txt of
`User-agent: * / Disallow: /`. The project does not fetch from a host that
disallows automated access, and no permitted host was found. The Wayback
Machine holds byte-matching captures from 2025-05-01, but they are not used
until the owner rules on archive copies.

## Licences and credit

- **Atack (canals, rail, steamboat):** no licence file ships in the zips.
  Credit Jeremy Atack, Vanderbilt University, for the historical
  transportation GIS datasets.
- **Newberry:** each zip carries a Creative Commons Attribution-NonCommercial-
  ShareAlike 2.5 deed. The library's download page, saved in the mirror as
  `history/newberry-us/download-page-2026-11-20.html`, states that the data
  may be "reused for any lawful purpose, commercial or non-commercial, without
  licensing or permission fees to the library". It adds that some files carry
  "the original, out-of-date copyright license; these can be ignored". Credit
  the Newberry Library's Atlas of Historical County Boundaries (Dr. William
  M. Scholl Center for American History and Culture).
- **GNIS:** U.S. Geological Survey, a U.S. federal work in the public domain.
- **NHPN:** U.S. Department of Transportation, Federal Highway Administration,
  a U.S. federal work in the public domain.
