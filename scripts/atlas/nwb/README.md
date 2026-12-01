# Rijkswaterstaat NWB-Wegen

Atlas samples the national 1 January reference dates in 1997, 2006, 2016 and 2026. The 1997 and 2006 exports were requested on 24 August 2020, the 2016 export on 14 February 2023 and the 2026 export on 4 January 2026. The source is Rijkswaterstaat's CC0 road register. The historical coverage and early floor dates are described in the [world sources survey](../../../docs/superpowers/specs/2026-11-24-atlas-world-sources.md).

For each year, download the four files from the official Wegvakken folder. Run the build from the repository root with Bun and xorriso installed.

```sh
year=1997
dir="/tmp/nwb-$year"
mkdir -p "$dir"
base="https://downloads.rijkswaterstaatdata.nl/nwb-wegen/geogegevens/shapefile/Nederland_totaal/01-01-$year/Wegvakken"
for file in Definitie.txt Wegvakken.shp Wegvakken.dbf Wegvakken.prj; do
  curl --fail --location "$base/$file" -o "$dir/$file" || exit 1
done
bun scripts/atlas/build-nwb-edition.ts "$year" "$dir" "$dir/atlas-netherlands-$year.iso"
bun scripts/atlas/nwb/check.ts "$dir/atlas-netherlands-$year.iso"
```

The build checks the reference date, projection, and SHP/DBF alignment. WEGBEHSRT supplies a display hierarchy by road authority. STT_NAAM and WPSNAAM identify a street in its locality. E_HNR and L_HNR carry the first and last numbers for each side. HNRSTR distinguishes sides that include both parities.

The street pass joins common endpoints. At microdegree precision, any endpoint assigned to multiple junction IDs disqualifies its sections from routing. Directions use bidirectional sections and omit identified cycle, pedestrian and bus paths. The source's direction and access coding varies by reference date. Use the resulting routes for historical map exploration.

The road subtypes follow the [register’s carriageway definitions](https://www.nationaalwegenbestand.nl/actueel/nieuws/2023/10/31/aankomende-aanpassingen-baansubsoorten), including the unclassified carriageways of older files.

The readback checks Damrak in the name index and rendered tile's geometry/name store, house number 40 in its block in Amsterdam, and a 32–100 km road itinerary from central Amsterdam to central Utrecht. The 2026 register has no house numbers on its 20 Amsterdam Damrak sections, so its numbered control is 2 Alexiastraat in Harlingen. Its measured graph failed the central-city route. The release disc omits that graph. Append `--measure-routing` to both commands to build and exercise a candidate graph. The projection test compares vertices in Harlingen, Amsterdam and Maastricht from independent PDOK WFS responses requested in EPSG:28992 and EPSG:4326.

## National image readback

| 1 January | Source sections | Conflicting endpoint positions | Numbered address verified | Central Amsterdam–Utrecht |
| --- | ---: | ---: | --- | --- |
| 1997 | 683,063 | 12 | 40 Damrak, Amsterdam | 57.09 km, 31 steps |
| 2006 | 891,290 | 16 | 40 Damrak, Amsterdam | 43.41 km, 28 steps |
| 2016 | 997,188 | 0 | 40 Damrak, Amsterdam | 44.22 km, 32 steps |
| 2026 | 1,602,160 | 1 | 2 Alexiastraat, Harlingen | Unroutable on candidate graph. Release is display and search only. |
