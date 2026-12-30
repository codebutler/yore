# INEGI street sheets

From the repository root, with Python 3.11+, pyshp, pyproj, Bun and xorriso:

```sh
python3 scripts/atlas/inegi/products.py list topo.json
python3 scripts/atlas/inegi/products.py select topo.json 2004 --sheet F13D65 --sheet F13D66 --fetch cache > selected.json
(cd cache && shasum -a 256 -c ../scripts/atlas/inegi/guadalajara.sha256)
bun scripts/atlas/build-mexico-edition.ts 2004 topo.json cache atlas-mexico-2004.iso F13D65 F13D66
```

The API uses zero-based pages. The inventory preserves the publisher's full product and format records. Select chooses the latest catalog edition through the target year for each requested series II sheet with a SHP download. Omit the sheet flags to select all eligible sheets. Same-year duplicates resolve to the lowest UPC. The archive fetcher normalizes INEGI's path separators, uses GET and validates ZIP contents before atomically populating the cache. The three qualified inputs have pinned SHA-256 hashes. Build scratch uses the system temporary directory (`TMPDIR`).

## Qualified coverage

The Guadalajara 2004 package covers Guadalajara Oeste and Este (F13D65 and F13D66). Both are INEGI 1995 editions. The western sheet records 1993 photography, August 1994 field classification and a June 1995 digital revision. The eastern sheet records 1971 photogrammetry and 1977 classification, then November 1993 update photography and a January 1995 digital revision. These are source observation and revision dates. The catalog supplies no precise release date.

The source compilation sheets describe NAD27. The distributed line layers have ITRF92 UTM zone 13N PRJs. For the western sheet, inverse-projecting the street vertices yields longitudes −103.666663 to −103.333327 and latitudes 20.499998 to 20.750015, consistent with the independently published sheet frame to about two metres. Treating those coordinates as NAD27 moves the northern edge about 200 m north. [INEGI F13D65 frame](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=702825270544)

Atlas draws 1:50,000 street, highway and track lines and includes locality points. In 2004 and later, the Jalisco supplement uses named street parts contained within the selected road extents. Its own metadata specifies Lambert conformal conic and ITRF92 (EPSG:6362). Its October 2003 field classification and May 2004 revision support the 2004 names. These are names on generalized lines. The published pilot does not use census text labels, address ranges, turn restrictions or a routing graph. The separate Mexico timeline adds the national supplements described below.

Fuente: INEGI, Conjunto de datos vectoriales de información topográfica, Guadalajara Oeste, Guadalajara Este and Jalisco. Atlas selects, reprojects and classifies the data. The ISO retains the original accompanying source metadata under `/sources`. [INEGI terms of use](https://www.inegi.org.mx/inegi/terminos.html)

The pilot is available through the [Guadalajara package channel](https://pc-previews.eric-c6b.workers.dev/packages/atlas-mexico-2004/latest.json). Its first release is 851,968 bytes with SHA-256 `742c233b56429b11e9fb40110efead9e29753cc6590b05b2260ddb41849f0f91`.

The 2 December 2026 topographic catalog, a second query for “serie II” and independent queries for each edition year give the same 2,315 eligible product records. F13D74 and F13D75 each have two 1994 UPCs, leaving 2,313 distinct sheet keys. Six of those keys name two map frames. Five of the component frames also occur under single-frame keys, giving 2,314 distinct printed frame IDs. Counts on the edition cards use complete catalog sheet keys. The broader search contains 4,544 series II products at this scale through 2007. The 2,229 print or raster records name 2,175 distinct printed frames. Twenty-two of those frame IDs have no corresponding eligible vector product. Examples include Isla Clarión (E11B77), Puerto Cortés (G12C77) and Bachíniva (H13C53). The earlier survey reported 2,328 without a UPC list. The survey’s 13-record difference cannot be assigned to individual products from its published count. The 22 print-only frames are measured separately. Eligibility increases from 110 distinct sheets in 1995 to 2,313 in 2007.

The [release ledger and full frame set](https://github.com/codebutler/yore/issues/2522#issuecomment-7350762725) track public-media verification separately from catalog deployment. To reproduce the print/vector comparison:

```sh
python3 scripts/atlas/inegi/products.py list --query 'serie II' series-search.json
python3 scripts/atlas/inegi/products.py compare-frames series-search.json 2007
```

## Mexico timeline

Use Python 3.11+, pyshp, pyproj, Poppler (`pdftotext`), tippecanoe, Bun and xorriso. Give each annual run its own output path. Keep the catalog, source cache and derived geographic layers together. Builds use `TMPDIR` for scratch. To build every target year in order:

```sh
mkdir -p "$work/cache" "$work/builds" "$work/scratch"
python3 scripts/atlas/inegi/products.py list "$work/topography.json"
for year in 1995 1996 1997 1998 1999 2000 2001 2002 2003 2004 2005 2006 2007; do
  python3 scripts/atlas/inegi/products.py select "$work/topography.json" "$year" \
    --fetch "$work/cache" > "$work/selected-$year.json" || break
  TMPDIR="$work/scratch" bun scripts/atlas/build-mexico-edition.ts "$year" \
    "$work/topography.json" "$work/cache" "$work/builds/atlas-mexico-national-$year.iso" || break
done
```

Set `work` to an absolute working-directory path. The fetcher saves a SHA-256 receipt for each archive and checks it on reuse. The default allows three concurrent downloads. Original sheet metadata and the UPC-to-sheet ledger travel with the disc under `/sources`. The ledger distinguishes road parts from the `calle50` street layer. A topographic sheet can legitimately lack one or both. The edition year is the upper bound on catalog edition years. Individual field, photography and revision dates are in the sheet metadata.

From 2004, 32 state releases add generalized avenue and highway lines, railways and settlement points. Atlas keeps the names on the surveyed state lines. Original state metadata reserves INEGI’s rights and describes paid distribution through its sales centers. The public website supplies the downloadable state SHPs under its free-use terms. The ISO credits INEGI, describes the transformations and retains the accompanying source metadata. The published 2005–2007 editions omit urban census text. The 2005 product’s original `Leeme.txt` and `Usuario.lee` carry a ©2006 notice prohibiting reproduction for profit. The present INEGI website permits adaptation and publication, including use as an input to commercial derivatives. The Aguascalientes and Guadalajara product records both leave the product restriction and SHP open-data fields empty. No product-specific clarification resolving the archived notices was found. [Aguascalientes product record](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=889463058588) [INEGI product record for Guadalajara](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=889463065098) · [INEGI terms](https://www.inegi.org.mx/inegi/terminos.html)

For local source study, pass `--urban-labels` to both the source fetch and national build for 2005 or later. The public build uses the default inputs. Run `python3 scripts/atlas/inegi/urban.py urban-2005.json cache` to count mapped localities and localities with usable placed text directly from the source archives. The audit counts nonempty text separately from mapped localities. The Oaxaca text tables for 204400001 and 204460001 contain only feature IDs. Several other Oaxaca members use the suffix `_utm_itrf92`. The Paraíso archive repeats six Nacajuca localities, the Cuauhtémoc archive includes a copy of El Plateado, and the Halachó ZIP repeats the same SHP and DBF for 310330002. The study counts each locality once. The linked ledger records the measured totals. The optional variant adds independently positioned map text. The locality key in the accompanying `CatalogoL.pdf` determines the ITRF92 UTM zone for each text layer. INEGI describes these coordinates as approximate and recommends graphic consultation or printing. The display overlay contributes no addresses, street search records or routing. Each target takes the latest municipal Marco Geoestadístico available by that year (1995, 2000, 2005 or 2007). Atlas draws polygon boundaries and records the original CRS and UPC.

### The 2005 municipal projection

The municipal member of Marco 2005 v1 has no PRJ. The same UPC includes an explicit ITRF92 Lambert PRJ for its urban AGEB polygons. Comparing actual projected vertices rounded to 0.01 m in 80 km square windows gave 2 shared vertices near Tijuana, 2,066 near Monterrey, 4 near Guadalajara, 4,721 near Mexico City, 2,684 near Oaxaca and 525 near Mérida. A Chihuahua window yielded none. A separate comparison with the documented 2000 municipal layer also found a shared vertex near Tijuana at (1074620.29, 2330137.31) metres.

Reading those six regional controls as NAD27 with the same Lambert parameters moves them 123–129 m from the AGEB positions. The WGS84 and ITRF2008 Lambert candidates yield effectively the same displayed positions as ITRF92 at these controls. The frame identification comes from the sibling PRJ. The shared vertices establish that its projected coordinates apply to the municipal geometry. The builder checks the original PRJ digest and a shared vertex in each of the six regions, and carries that evidence in `/sources/boundary-source.json`. [INEGI Marco 2005 v1](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=702825292850)

The 2007 Marco municipal archive contains its own ITRF92 Lambert projection file and an ArcGIS processing history. The XML records a projection definition on 12 October 2010 and a municipal key calculation on 20 December 2010. It gives no later survey date. The 2007 ISO retains both original files in `/sources`. [INEGI Marco 2007](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=702825292867)

Guadalajara retains the `mexico` region key and `atlas-mexico-2004` package used by existing trips and installs. The Mexico timeline uses `mexico-national` and `atlas-mexico-national-YYYY`. Its 2004 disc can coexist with the Guadalajara pilot.
