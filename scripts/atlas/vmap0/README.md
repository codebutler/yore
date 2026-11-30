# World c. 1980s

Download GIS-Lab’s four continental conversions of NGA Vector Map Level 0. The builder checks each archive’s SHA-256 before extraction. The transport and populated-place layers are public domain according to the [source inventory](https://gis-lab.info/qa/vmap0-eng.html). Atlas supplies its own world backdrop. The source exceptions for boundaries and the reference library are outside the disc.

```sh
mkdir -p vmap0
curl --fail --location --output 'vmap0/#1.7z' 'https://gis-lab.info/data/vmap0/{eur,noa,sas,soa}.7z'
bun scripts/atlas/build-vmap0-edition.ts vmap0 atlas-world-1985.iso
```

The build uses 7z, the repository’s tippecanoe version (2.79.0), and xorriso. The adjacent ISO report records its byte size, digest, source pins, and endpoint connectivity. Keep both files together for the staged-disc publication workflow.

The four road libraries contain 563,492 links. RTT distinguishes primary, secondary and unknown route types. Labels come from named built-up polygons and points. Atlas groups intersecting same-name label rectangles and sorts the labels by footprint. A larger footprint gets priority when labels collide. The map uses rail geometry from the separate 194,261-record railroad layer.

The 1985 timeline position represents the Soviet-name evidence. USTINOV at Izhevsk dates to 1984–87. Individual chart revisions span 1967–1998. The four library archive names, 2002 conversion dates, and source chart dates refer to different things.

## Routing decision

Using the existing NHPN shared-endpoint measurement, the largest component accounts for 84.39% of EUR road length, 94.01% of NOA, 68.95% of SAS and 55.23% of SOA. These are separate library measurements. Islands and library edges affect them.

Within NOA, select links whose middle vertex falls in the Atlas Connecticut or Wyoming polygon. Connecticut has 378 links and 99.29% of length in the largest component. Wyoming has 1,316 and 99.68%. Both exceed 98%. RTT describes route importance, MED describes the median, and ACC describes positional accuracy. None verifies access control. Without a verified freeway class the NHPN freeway-to-ramp oracle cannot establish junction quality. The edition draws roads and rail and searches places, with directions disabled.
