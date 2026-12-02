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

The sole catalog entry covers Guadalajara Oeste and Este (F13D65 and F13D66). Both are INEGI 1995 editions. The western sheet records 1993 photography, August 1994 field classification and a June 1995 digital revision. The eastern sheet records 1971 photogrammetry and 1977 classification, then November 1993 update photography and a January 1995 digital revision. These are source observation and revision dates. The catalog supplies no precise release date.

The source compilation sheets describe NAD27. The distributed line layers have ITRF92 UTM zone 13N PRJs. For the western sheet, inverse-projecting the street vertices yields longitudes −103.666663 to −103.333327 and latitudes 20.499998 to 20.750015, consistent with the independently published sheet frame to about two metres. Treating those coordinates as NAD27 moves the northern edge about 200 m north. [INEGI F13D65 frame](https://www.inegi.org.mx/app/biblioteca/ficha.html?upc=702825270544)

Atlas draws 1:50,000 street, highway and track lines and includes locality points. In 2004 and later, the Jalisco supplement uses named street parts contained within the selected road extents. Its own metadata specifies Lambert conformal conic and ITRF92 (EPSG:6362). Its October 2003 field classification and May 2004 revision support the 2004 names. These are names on generalized lines. The published pilot does not use census text labels, address ranges, turn restrictions or a routing graph. The urban label, Marco boundary, rail and national assembly work is tracked in [#2522](https://github.com/codebutler/pc/issues/2522).

Fuente: INEGI, Conjunto de datos vectoriales de información topográfica, Guadalajara Oeste, Guadalajara Este and Jalisco. Atlas selects, reprojects and classifies the data. The ISO retains the original accompanying source metadata under `/sources`. [INEGI terms of use](https://www.inegi.org.mx/inegi/terminos.html)

The pilot is available through the [Guadalajara package channel](https://pc-previews.eric-c6b.workers.dev/packages/atlas-mexico-2004/latest.json). Its first release is 851,968 bytes with SHA-256 `742c233b56429b11e9fb40110efead9e29753cc6590b05b2260ddb41849f0f91`.

The 2 December 2026 topographic catalog, a second query for “serie II” and independent queries for each edition year give the same 2,315 eligible product records. F13D74 and F13D75 each have two 1994 UPCs, leaving 2,313 distinct sheet keys. The earlier survey reported 2,328 without a UPC list. Its remaining 13-record difference cannot be assigned to individual sheets from the published count. Eligibility increases from 110 distinct sheets in 1995 to 2,313 in 2007.
