# Canadian Road Network Files

Each edition uses the supplied national English ArcGIS ZIP. Decode it with the 2006 Census Road Network and Geographic Attribute File as a companion. Python 3.11+, Bun, the repository dependencies, and xorriso suffice. Use a separate scratch directory per year.

```sh
year=2005
gis=/Volumes/mediaz/Data/GIS/manual
work=/tmp/atlas-canada-$year
python3 scripts/atlas/rnf/decode.py "$year" \
  "$gis/statcan-rnf/$year/grnf000r${year#20}a_e.zip" \
  "$gis/statcan-rngaf/2006/grgf000r06a_e.zip" "$work"
python3 scripts/atlas/rnf/crossings.py "$work"
bun scripts/atlas/build-rnf-edition.ts "$year" "$work" "$work/atlas-canada-$year.iso"
bun scripts/atlas/rnf/verify.ts "$work/atlas-canada-$year.iso"
```

The decoder checks each ZIP's SHA-256 before reading it. The pinned ZIP names and sizes match the manual-download checklist. The bundled RNF guides date the networks to June 2005, 1 January 2006 and July 2007. The files themselves establish publisher and edition. The local copies do not identify whether the download passed through the Internet Archive.

The official catalogue identifies the exact English ArcGIS resource and **Open Government Licence – Canada** on each record. This applies to the companion file too, whose 2006 guide describes its original fee-based licence. The ISOs carry the supplied metadata PDFs, edition-specific Geography Division credit, permission and non-endorsement notices, adaptation credit and links to the catalogue records and terms. [2005 RNF](https://open.canada.ca/data/en/dataset/0bf53138-3336-4e8d-b9d9-ff87c4b40888) · [2006 RNF](https://open.canada.ca/data/en/dataset/a5f6a2ec-7135-4205-a367-d31184472b2b) · [2007 RNF](https://open.canada.ca/data/en/dataset/1633df33-b293-4dcf-a7af-b095e4d01291) · [2006 geographic attributes](https://open.canada.ca/data/en/dataset/d14af522-9f66-41ae-9a48-81a23b818f94).

| Reference | Road arcs | Named arcs | Matched geographic attributes | Left ranges | Right ranges | Sides with a municipality |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| June 2005 | 1,864,299 | 1,449,466 | 1,491,189 | 970,100 | 968,423 | 1,615,720 |
| January 2006 | 1,869,564 | 1,462,249 | 1,466,567 | 986,319 | 984,691 | 1,604,180 |
| July 2007 | 1,873,682 | 1,475,326 | 1,184,249 | 1,013,388 | 1,012,131 | 1,341,641 |

The RNFs supply national NAD83 geographic coordinates, names, type, street direction and four civic range endpoints. Atlas uses those longitude/latitude values directly at its display precision. Zero means missing. Each counted range has a street name and two positive numeric endpoints. The files include imputed ranges without an arc-level imputation flag. The search interpolates along the block.

The companion supplies a census subdivision for each side and a four-level display rank. All vertices must agree to the microdegree in the original order. Conflicting duplicate matches are discarded. This preserves left and right even where a road separates municipalities. Unmatched arcs retain their own geometry, names and ranges. City-qualified Find covers only the matched sides. The editions have indexed addresses in all ten provinces and three territories. City search anchors are surveyed endpoints near each subdivision's mean road endpoint. Street directions such as W are part of the name.

## Why Directions is disabled

In all three vintages Highway 401 and the surface street share a routable endpoint at each known grade separation below. No RNF table supplies level-specific junction identifiers or permitted turns. Only 2005 has a road class. It positively identifies connector 409644 meeting two Highway 401 sections at (−79.391862, 43.762223). The presence of a real ramp elsewhere cannot distinguish the false transfers.

| Surface street | Shared longitude | Shared latitude |
| --- | ---: | ---: |
| Bathurst Street | −79.433656 | 43.736037 |
| Avenue Road | −79.423029 | 43.742498 |
| Yonge Street | −79.408326 | 43.753504 |

To reproduce the rejected 2005 candidate, build to a **separate** path with `--measure-routing` and verify with the same flag. Atlas planned 431.571 km between the two municipal anchors. Its instructions went directly from Yonge Street to Highway 401. Release images omit the graph. Qualifying directions needs a vintage junction or permitted-movement source that can distinguish overpasses and preserve interchange ramps.
