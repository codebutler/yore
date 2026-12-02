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

## Remaining Eastern Bloc sources

Each v1 README below requires attribution for non-commercial use. The commercial terms differ.

| Commercial terms in national notice | Remaining v1 sources |
| --- | --- |
| Attribution and report | [Azerbaijan, 2008](https://github.com/globalmaps/gmaz10) |
| Inquire with the national agency | [Latvia, 2006](https://github.com/globalmaps/gmlv10), [Moldova, 2008](https://github.com/globalmaps/gmmd10), [Romania, 2008](https://github.com/globalmaps/gmro10), [Bulgaria, 2009](https://github.com/globalmaps/gmbg10) |
| Commercial use prohibited | [Kazakhstan, 2003](https://github.com/globalmaps/gmkz10), [Kyrgyzstan, 2003](https://github.com/globalmaps/gmkg10), [North Macedonia, 2006](https://github.com/globalmaps/gmmk10) |

Each additional edition needs its own release pin, credit, layer checks and installed readback. Serbia, Kosovo and Albania have only later v2 catalogue entries. See the [country inventory](../../../docs/superpowers/specs/2026-11-24-atlas-world-sources.md#1-global-map-in-the-former-eastern-bloc) for releases elsewhere.
