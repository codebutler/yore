# IGN France editions

The six pairs in [sources.json](sources.json) are from IGN's metropolitan-France archive. Each pair combines the ROUTE 500 release with GEOFLA communes from the same year. The pins are SHA-256 digests of the entire downloads, checked after comparing each archive with the MD5 in its IGN Atom entry. IGN distributes both products under the Licence Ouverte. [Road archive](https://data.geopf.fr/telechargement/resource/ROUTE500) · [Commune archive](https://data.geopf.fr/telechargement/resource/GEOFLA) · [IGN licensing](https://geoservices.ign.fr/cgu-licences)

Download both pinned archives for the selected year. The build host needs Bun, Python 3.11+ with pyproj and pyshp, 7z, tippecanoe and xorriso. The decoder was exercised with pyproj 3.8 and pyshp 3.1.10.

```sh
bun scripts/atlas/build-france-edition.ts 1999 ROUTE500.7z GEOFLA.7z atlas-france-1999.iso
bun scripts/atlas/france/verify.ts atlas-france-1999.iso
```

Road geometries use Lambert-93. The 2001 GEOFLA polygons use Lambert II étendu (EPSG 27572). The 2003 polygons use Lambert-93 (EPSG 2154). Both archives omit the projection file. The commune's administrative seat is recorded in hectometres in the DBF. These attributes are in Lambert II étendu in 1999, 2000, 2001 and 2007 and in Lambert-93 in 2003 and 2006. The 1999 data lists Paris by arrondissement.

The build groups road segments by IGN's vocation, joins coincident endpoints and indexes the French and European road numbers. It excludes segments marked under construction. Atlas estimates times by class and treats links as bidirectional. The source's direction, toll, seasonal-access and restricted-turn fields are outside the routing model. Boundaries retain their INSEE code in a separate ranged PMTiles file. The verifier opens the finished disc with Atlas's readers and checks an edition-specific commune name, the Paris boundaries, and a Paris–Marseille itinerary using the A6 and A7.
