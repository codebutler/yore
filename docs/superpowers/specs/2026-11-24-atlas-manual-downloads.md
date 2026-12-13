# Atlas manual downloads

Generated from `docs/superpowers/specs/atlas-manual-downloads.json` by `bun scripts/atlas/manual-downloads-check.ts --write-md`. Edit the JSON, not this file.

**Check what is in place:** `bun scripts/atlas/manual-downloads-check.ts`

- Root: `/Volumes/mediaz/Data/GIS/manual/`
- One folder per source and edition: `<root>/<source-id>/<edition>/`. Each entry gives its exact folder.
- Keep the original file names. Do not unzip anything.
- Login-gated downloads go in the same structure.
- Done check: dropping a file in place is all there is to do. The script reports present, missing and wrong-size files; it compares sizes only where the size is exact, allows ±15% where it is approximate, and only looks for the file where it is unknown. `--mkdirs` creates every folder.
- 41 single files, 3.28 GB where the size is known (4 unknown), plus 170 folders of many files (12,794 tiles counted).
- URLs, sizes and robots rules checked 2026-11-25. Atlas code never fetches any of these URLs.

## Robots-forbidden or challenged, no account needed

These hosts forbid automated clients (robots.txt) or answer them with a Cloudflare challenge. A person in a browser can download them. Atlas code never fetches these URLs.

Highest value first.

### Statistics Canada Road Network File 2005 (Canada, English, ArcGIS)

- What it adds: The oldest free national Canadian street file: every street with names, types, directions and address ranges per side (TIGER class). Atlas's first Canadian street edition.
- Page: https://open.canada.ca/data/en/dataset/0bf53138-3336-4e8d-b9d9-ff87c4b40888
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: www12.statcan.gc.ca answers scripts with a Cloudflare challenge (403, cf-mitigated). A 2017 Wayback copy exists with the same size: https://web.archive.org/web/20170720015130id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r05a_e.zip (whether to use it is the owner's call).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2005/`
- Obtained: 2026-11-25

- [x] `grnf000r05a_e.zip` (242.5 MB, 254,323,291 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r05a_e.zip

### Statistics Canada Road Network File, 2006 Census (Canada, English, ArcGIS)

- What it adds: The 2006 street edition: names, types, directions, address ranges.
- Page: https://open.canada.ca/data/en/dataset/a5f6a2ec-7135-4205-a367-d31184472b2b
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2006-09-28): https://web.archive.org/web/20170719134314id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r06a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2006/`
- Obtained: 2026-11-25

- [x] `grnf000r06a_e.zip` (209.1 MB, 219,260,850 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r06a_e.zip

### Statistics Canada Road Network File 2007 (Canada, English, ArcGIS)

- What it adds: The 2007 street edition, the last before OpenStreetMap coverage.
- Page: https://open.canada.ca/data/en/dataset/1633df33-b293-4dcf-a7af-b095e4d01291
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2007-11-21): https://web.archive.org/web/20170719233218id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r07a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2007/`
- Obtained: 2026-11-25

- [x] `grnf000r07a_e.zip` (204.3 MB, 214,246,348 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r07a_e.zip

### Statistics Canada Road Network and Geographic Attribute File, 2006 Census (English, ArcGIS)

- What it adds: The 2006 streets with each side's census geography (CSD, CMA, tract) attached: names and boundaries in one file.
- Page: https://open.canada.ca/data/en/dataset/d14af522-9f66-41ae-9a48-81a23b818f94
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2012-06-29): https://web.archive.org/web/20170719094447id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grgf000r06a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rngaf/2006/`
- Obtained: 2026-11-25

- [x] `grgf000r06a_e.zip` (218.7 MB, 229,275,119 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grgf000r06a_e.zip

### Statistics Canada 2001 Census Road Network File

- What it adds: Streets for 2001, four years before the first free file. Its content was not inspected (no copy is archived).
- Page: https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/index-2011-eng.cfm?year=01
- Steps: On the page, under "Road network files", pick "2001 Census Road Network File", choose ArcInfo (.e00) and English, then Continue.
- Gotchas: The page is behind the Cloudflare challenge. The file name is not known (no capture exists); drop whatever the page serves into the folder. The 2001 files are ArcInfo .e00 or MapInfo, not shapefiles.
- Licence: Open Government Licence – Canada (assumed, as for later years)
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2001/`

- [ ] the whole folder: files matching `*` (1 files)

### Statistics Canada 2001 Census Skeletal Road Network File

- What it adds: Selected 2001 streets with names (no address ranges), ranked in four levels: a small-scale 2001 road map.
- Page: https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/index-2011-eng.cfm?year=01
- Steps: Same page as the 2001 Road Network File; pick "2001 Census Skeletal Road Network File", ArcInfo (.e00), English.
- Gotchas: Behind the Cloudflare challenge; file name not known.
- Licence: Open Government Licence – Canada (assumed)
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-srnf/2001/`

- [ ] the whole folder: files matching `*` (1 files)

### Historical Canadian Railroads (University of Toronto / GEORIA)

- What it adds: Canadian railway lines with dates of activity, places where construction dates change, and ownership transactions: a dated rail overlay for every Canadian year.
- Page: https://borealisdata.ca/dataset.xhtml?persistentId=doi:10.5683/SP2/UCCFVQ
- Steps: Open the dataset page and download each file under Files (or Access Dataset → Download ZIP, then keep the zip as is).
- Gotchas: borealisdata.ca's robots.txt disallows everything except dataset pages, so no script may fetch the files. Licence is non-commercial.
- Licence: CC BY-NC-SA 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/borealis-historical-canadian-railroads/v1/`
- Obtained: 2026-11-25

- [x] `HR_rails_new.zip` (815 kB, 834,050 B)
- [x] `hr_places_all-1.zip` (74 kB, 75,693 B)
- [x] `transactions.zip` (80 kB, 82,227 B)
- [x] `hr_codes.dbf.zip` (12 kB, 12,177 B)
- [x] `Historical Railways Distribution Info.doc` (41 kB, 41,984 B)

### NRCan National Topographic Data Base 1:250,000 (shapefile, English)

- What it adds: Canada's 1:250k topographic vectors (roads by class, rail, built-up areas, names), each tile dated by its own edition, 1980s–2000s.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/250k_shp_en/
- Steps: 1,243 tile zips in <block>/<letter>/ folders (e.g. 031/g/). Keep that folder layout under the destination.
- Gotchas: robots.txt disallows /pub on ftp.maps.canada.ca and ftp.geogratis.gc.ca. Clicking 1,243 links is impractical; whether to run a download manager yourself is your call. Tile count from the archived index KML (archive_BNDT_250k_index.kml); size not known. NAS snapshot (2026-11-25) has 970 of 1,243 tile zips across 90 NTS blocks (partial).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-ntdb/250k/`

- [ ] the whole folder: files matching `*.zip` (1,243 files)

### NRCan National Topographic Data Base 1:50,000 (shapefile, English)

- What it adds: Canada's 1:50k topographic vectors: roads with classes (some names), rail, buildings, per-tile editions. The nearest thing to a pre-2005 Canadian street layer outside cities.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/50k_shp_en/
- Steps: 11,525 tile zips in <block>/<letter>/ folders. Keep that layout.
- Gotchas: Same robots rule as the 1:250k set. Tile count from archive_BNDT_index_50k.kml; size not known. NAS snapshot (2026-11-25) has 11,501 of 11,525 tile zips across 86 NTS blocks (partial).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-ntdb/50k/`

- [ ] the whole folder: files matching `*.zip` (11,525 files)

### CanVec 1:50,000 archive, 1944–2013 (shapefile)

- What it adds: The NTDB's successor frozen in May 2013; each tile keeps its source date, so older tiles still describe 1944–2007 Canada. A cross-check for the NTDB.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/canvec/archive/canvec_archive_20130515/50k_shp/
- Steps: Download the 50k_shp tree (and the index/ KML for tile dates). Keep the layout.
- Gotchas: robots.txt disallows /pub. File count and size not known.
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-canvec-archive/2013-05-15/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*.zip` (file count unknown)

### Geoscience Australia GEODATA TOPO 250K Series 3 (shapefile)

- What it adds: Australia's national roads with names and classes, rail and places as of 2006 (GDA94).
- Page: https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/a05f7892-ecbd-7506-e044-00144fdd4fa6
- Steps: Click the zip link.
- Gotchas: The CloudFront host's robots.txt disallows /.
- Licence: CC BY 4.0 (GA default; not confirmed for this record)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ga-geodata-topo250k/series3/`
- Obtained: 2026-11-25

- [x] `64058.zip` (1.02 GB, 1,094,062,052 B) — https://d28rz98at9flks.cloudfront.net/64058/64058.zip

### VMap Level 1 libraries (NRCan copy, shapefile)

- What it adds: 1:250k military vector map (roads, rail, places) over Canada and beyond, 1990s content; fills gaps the NTDB leaves.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/vmap1/shp/
- Steps: Download every vmap1_lib_NNN_shp.zip on the page.
- Gotchas: robots.txt disallows /pub. 24 libraries of 32–184 MB each (world survey, 2026-11-24).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-vmap1/shp/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `vmap1_lib_*_shp.zip` (24 files)

### GeoNames dump: places, alternate names with from/to dates, hierarchy

- What it adds: Dated place renames (Leningrad → Saint Petersburg), alongside the Wikidata dump.
- Page: https://download.geonames.org/export/dump/
- Steps: Click each file name on the listing.
- Gotchas: robots.txt on download.geonames.org disallows everything. The files are rebuilt daily, so sizes are approximate (from a Wayback capture of the listing, 2026-11-17).
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/geonames/2026-11/`
- Obtained: 2026-11-25

- [x] `allCountries.zip` (≈ 403.0 MB) — https://download.geonames.org/export/dump/allCountries.zip
- [x] `alternateNamesV2.zip` (≈ 196.0 MB) — https://download.geonames.org/export/dump/alternateNamesV2.zip
- [x] `hierarchy.zip` (≈ 2.0 MB) — https://download.geonames.org/export/dump/hierarchy.zip

### Itiner-e: roads of the Roman Empire, static version 2024 (Zenodo 17122148)

- What it adds: 299,171 km of dated Roman roads (c. 300 BCE–300 CE): an antiquity overlay.
- Page: https://zenodo.org/records/17122148
- Steps: On the record page, download the GeoPackage and the field description.
- Gotchas: zenodo.org's robots.txt disallows /api; record pages are fine for a person. Sizes as the record page shows them.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/zenodo-itinere/2024-v1.3/`
- Obtained: 2026-11-25

- [x] `itinere_roads.gpkg` (≈ 32.0 MB) — https://zenodo.org/records/17122148/files/itinere_roads.gpkg?download=1
- [x] `Data field description.docx` (≈ 18 kB) — https://zenodo.org/records/17122148/files/Data%20field%20description.docx?download=1

### Atlas of Canada 1:1,000,000 roads, railways and place names (shapefile)

- What it adds: A clean national roads/rail/places layer. Published 2014 (2017 metadata), so it is not a period source; use only as a generalised base.
- Page: https://open.canada.ca/data/en/dataset/a53b65d8-f12e-52ba-b890-af12dfa6075a
- Steps: Click each zip from the dataset page (Roads, Railways, Place Names).
- Gotchas: robots.txt disallows /pub. Sizes are approximate (Wayback CDX record lengths, 2017).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-atlas-1m/2014/`
- Obtained: 2026-11-25

- [x] `AC_1M_Roads.shp.zip` (≈ 7.4 MB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/transportation/AC_1M_Roads.shp.zip
- [x] `AC_1M_Railways.shp.zip` (≈ 968 kB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/transportation/AC_1M_Railways.shp.zip
- [x] `AC_1M_PlaceNames.shp.zip` (≈ 846 kB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/place_names/AC_1M_PlaceNames.shp.zip

### Digital Atlas of Roman and Medieval Civilizations (Harvard)

- What it adds: Roman and medieval roads and settlements; overlaps Itiner-e.
- Page: https://darmc.harvard.edu/
- Steps: From the site's data page (or Harvard CGA ArcGIS Online public items), download the Roman and medieval road and settlement layers.
- Gotchas: darmc.harvard.edu returned Akamai 403; official Harvard CGA (sap514_Harvard_CGA) public ArcGIS Online items downloaded via www.arcgis.com (robots.txt allows all): Roads.zip (6,890 Roman road segments in Web Mercator), DARMC_Roman_World.sd (7z FGDB with 27 layers incl. Cities and Settlements, Provinces AD117/303-324/500, Route and Station, Bridges, Forts), and DARMC_Medieval_World.sd (7z FGDB with 62 layers incl. Major Towns/Kingdoms AD814-1450, Bishoprics, Islamic/Crusader cities and routes).
- Licence: per the site
- Destination: `/Volumes/mediaz/Data/GIS/manual/darmc/web/`
- Obtained: 2026-12-13

- [x] `Roads.zip` (1.1 MB, 1,128,941 B) — https://www.arcgis.com/sharing/rest/content/items/b517933a359c4fca95e11e28892bc702/data
- [x] `DARMC_Roman_World.sd` (2.7 MB, 2,798,814 B) — https://www.arcgis.com/sharing/rest/content/items/b5ca4f9f028e426884a9f6730e7a6371/data
- [x] `DARMC_Medieval_World.sd` (16.1 MB, 16,929,370 B) — https://www.arcgis.com/sharing/rest/content/items/114dfe34c3a74acd910c72863f5af545/data

### Africa road network, 1980s (Michelin 1:4,000,000 maps, digitised) (Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more)

- What it adds: World census: roads data, 1985-1986, for Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more. Continental layer traced from three Michelin sheets (Africa North and West 1985, North-East 1985, Central and South/Madagascar 1986), scale 1:4,000,000; attributes road category, surface, obstacles; georeferenced against 2015 GADM; tracks and railways included. Digitised 2015, published 2021. Coverage of this entity not checked (Cape Verde, Sao Tome and Saint Helena may fall off the sheets).
- Page: https://geodiscovery.uwm.edu/catalog/princeton-kk91fw09g/metadata
- Steps: Open https://figgy.princeton.edu/downloads/ab2b499a-d7a1-46e0-9ef4-2b0f5d908b49/file/4703cbfa-83b2-42e2-accc-bd5fd20d4f75 in a browser, then save the file here.
- Gotchas: Why manual: robots. catalogue record read through the UWM GeoDiscovery mirror; the figgy download URL gave no response from this network and maps.princeton.edu answers with a bot-check page, so nothing was fetched figgy.princeton.edu/robots.txt is 'User-agent: * / Disallow: /' (read 2026-11-25), so the download is not fetched; a person must get it by hand. (Earlier note: host did not respond and maps.princeton.edu showed a bot-check.)
- Licence: CC BY-NC-SA 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/michelin-africa-1980s/1985-1986/`
- Obtained: 2026-11-25

- [x] `4703cbfa-83b2-42e2-accc-bd5fd20d4f75` (size unknown) — https://figgy.princeton.edu/downloads/ab2b499a-d7a1-46e0-9ef4-2b0f5d908b49/file/4703cbfa-83b2-42e2-accc-bd5fd20d4f75

### Africa road network, 1990s (Michelin 1:4,000,000 maps, digitised) (Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more)

- What it adds: World census: roads data, 1993-1995, for Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more. Continental layer traced from three Michelin sheets (Africa North and West 1993, North-East 1995, Central and South/Madagascar 1995), scale 1:4,000,000; attributes road category, surface, obstacles; georeferenced against 2015 GADM; tracks and railways included. Digitised 2015, published 2021. Coverage of this entity not checked (Cape Verde, Sao Tome and Saint Helena may fall off the sheets).
- Page: https://geodiscovery.uwm.edu/catalog/princeton-ft849114b/metadata
- Steps: Open https://figgy.princeton.edu/downloads/9c38ae20-6195-4d01-acb1-98552c7bcbc0/file/2da7b8be-1b33-44e3-8792-8fb0b1d9a7c6 in a browser, then save the file here.
- Gotchas: Why manual: robots. catalogue record read through the UWM GeoDiscovery mirror; the figgy download URL gave no response from this network and maps.princeton.edu answers with a bot-check page, so nothing was fetched figgy.princeton.edu/robots.txt is 'User-agent: * / Disallow: /' (read 2026-11-25), so the download is not fetched; a person must get it by hand. (Earlier note: host did not respond and maps.princeton.edu showed a bot-check.)
- Licence: CC BY-NC-SA 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/michelin-africa-1990s/1993-1995/`
- Obtained: 2026-11-25

- [x] `2da7b8be-1b33-44e3-8792-8fb0b1d9a7c6` (size unknown) — https://figgy.princeton.edu/downloads/9c38ae20-6195-4d01-acb1-98552c7bcbc0/file/2da7b8be-1b33-44e3-8792-8fb0b1d9a7c6

### Digital Chart of the World, Edition 1 (4 optical discs, July 1992) (Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more)

- What it adds: World census: roads data, 1992, for Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more. World product (VMap0 ancestor); coverage of this entity was not checked. 3.3 GB so not downloaded.
- Page: https://archive.org/details/digital-chart-of-the-world
- Steps: Open https://archive.org/details/digital-chart-of-the-world in a browser, then save the downloads here.
- Gotchas: Why manual: size. archive.org metadata API: 16 files, 3.3 GB item, CC public-domain-mark 3.3 GB item
- Licence: public domain mark (as set on the archive.org item)
- Destination: `/Volumes/mediaz/Data/GIS/manual/dcw-archive-org/1992/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### ASGC (1991 Edition) digital boundaries, GeoPackage (Australia)

- What it adds: World census: boundaries data, 1991, for Australia. The ASGC editions' statistical areas (the ABS page for the CD-ROM product lists CDs only for 1981, 1986, 1991 and 1996; the GeoPackage's levels were not opened). The file is a 2018 conversion of the edition, so its release date is not the content date.
- Page: https://data.gov.au/data/api/3/action/package_show?id=asgc-1991-edition-boundaries
- Steps: Open https://data.gov.au/data/dataset/asgc-1991-edition-boundaries in a browser, then save the downloads here.
- Gotchas: Why manual: robots. CKAN API package_show (path /data/api/ is robots-allowed): one GeoPackage resource, title 'ASGC (1991 Edition) - Boundaries', CC BY 2.5 AU. One HEAD to the resource's /data/dataset/... download URL returned 200, 203,433,984 B, before it was noticed that robots.txt disallows that path; not repeated and not fetched for 1996 or 2001. data.gov.au robots.txt: Disallow / except /data/api/; the download URL is under /data/dataset/, so a person fetches it (203 MB for 1991).
- Licence: CC BY 2.5 AU
- Destination: `/Volumes/mediaz/Data/GIS/manual/asgc-1991-gpkg/1991/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### ASGC (1996 Edition) digital boundaries, GeoPackage (Australia)

- What it adds: World census: boundaries data, 1996, for Australia. The ASGC editions' statistical areas (the ABS page for the CD-ROM product lists CDs only for 1981, 1986, 1991 and 1996; the GeoPackage's levels were not opened). The file is a 2018 conversion of the edition, so its release date is not the content date.
- Page: https://data.gov.au/data/api/3/action/package_show?id=asgc-1996-edition-boundaries
- Steps: Open https://data.gov.au/data/dataset/asgc-1996-edition-boundaries in a browser, then save the downloads here.
- Gotchas: Why manual: robots. CKAN API package_show (path /data/api/ is robots-allowed): one GeoPackage resource, title 'ASGC (1996 Edition) - Boundaries', CC BY 2.5 AU. same path restriction
- Licence: CC BY 2.5 AU
- Destination: `/Volumes/mediaz/Data/GIS/manual/asgc-1996-gpkg/1996/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### ASGC (2001 Edition) digital boundaries, GeoPackage (Australia)

- What it adds: World census: boundaries data, 2001, for Australia. The ASGC editions' statistical areas (the ABS page for the CD-ROM product lists CDs only for 1981, 1986, 1991 and 1996; the GeoPackage's levels were not opened). The file is a 2018 conversion of the edition, so its release date is not the content date.
- Page: https://data.gov.au/data/api/3/action/package_show?id=asgc-2001-edition-boundaries
- Steps: Open https://data.gov.au/data/dataset/asgc-2001-edition-boundaries in a browser, then save the downloads here.
- Gotchas: Why manual: robots. CKAN API package_show (path /data/api/ is robots-allowed): one GeoPackage resource, title 'ASGC (2001 Edition) - Boundaries', CC BY 2.5 AU. same path restriction
- Licence: CC BY 2.5 AU
- Destination: `/Volumes/mediaz/Data/GIS/manual/asgc-2001-gpkg/2001/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### Meshblock 1996 and Meshblock 2001 digital boundaries (New Zealand)

- What it adds: World census: boundaries data, 1996,2001, for New Zealand. Census meshblocks (the smallest statistical area, with area-unit correspondence), not streets. Stats NZ says digital boundary data became freely available on 1 July 2007.
- Page: https://services2.arcgis.com/vKb0s8tBIA3bdocZ/ArcGIS/rest/services/Meshblock_1996/FeatureServer/0
- Steps: Open https://services2.arcgis.com/vKb0s8tBIA3bdocZ/ArcGIS/rest/services/Meshblock_2001/FeatureServer/0 in a browser, then save the downloads here.
- Gotchas: Why manual: other. not fetched: robots.txt of services2.arcgis.com returned 403, so the host's rules could not be read robots.txt of services2.arcgis.com returned 403, so access rules are unknown: left for a person to fetch.
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/statsnz-meshblock-1996-2001/19962001/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### Svalbard S100/S250/S1000 map data (and Jan Mayen J-series) (Svalbard)

- What it adds: World census: roads data, 2009, for Svalbard. The record date is 2009; the content dates (1990s digitisation of the 1:100,000 series) are not stated. S250 and S1000 are generalisations. Jan Mayen is in the same ISO entity.
- Page: https://www.geonorge.no/geonetworktest/srv/api/records/bd6050e8-7182-459b-9989-66c4ecbae874
- Steps: Open https://geodata.npolar.no in a browser, then save the downloads here.
- Gotchas: Why manual: other. record HEAD 200 (XML); download not tried (data.geonorge.no robots Disallow: /; www.npolar.no returned 403 to the robots.txt request) www.npolar.no answered 403 to the robots.txt request; geodata.npolar.no/robots.txt 404; downloads not attempted.
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/npi-s100/2009/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### Serbia city graphic 1:15,000, Beograd (Princeton catalogue record) (Serbia and Montenegro (FR Yugoslavia))

- What it adds: World census: unknown data, 1999, for Serbia and Montenegro (FR Yugoslavia). Possibly a printed map: unconfirmed whether this is map data at all.
- Page: https://maps.princeton.edu/catalog/princeton-9k41zg10t
- Steps: Open https://maps.princeton.edu/catalog/princeton-9k41zg10t in a browser and let the bot check pass, then save the downloads here.
- Gotchas: Why manual: bot-challenge. fetch returned a bot-detection interstitial; not retried Interstitial served to a generic client; not evaded.
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/princeton-beograd-1999/1999/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### N50 Kartdata – historiske data (yearly snapshots, 2006 and 2007 records seen) (Norway)

- What it adds: World census: roads data, 2006-2007, for Norway. Yearly snapshots published in 2020 as 'historiske data <year>'; whether the 2006/2007 snapshot content is dated to that year is not stated on the page (the page's temporal scope reads 2020). No record older than 2006 was found. 1:50k topographic data: roads yes, address ranges no.
- Page: https://data.norge.no/en/datasets/4774d251-168e-3ee5-a927-1104d5cd4bd3/n50-kartdata-historiske-data-2007
- Steps: Open https://data.norge.no/en/datasets/4774d251-168e-3ee5-a927-1104d5cd4bd3/n50-kartdata-historiske-data-2007 in a browser, then save the downloads here.
- Gotchas: Why manual: other. dataset page read; delivery is the Geonorge download cart (nedlasting.geonorge.no API), file URL not confirmed; data.geonorge.no robots.txt is Disallow: / Delivered through the Geonorge download cart; data.geonorge.no robots.txt is Disallow: /, so no file request was made.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/n50-historical/2006-2007/`
- Obtained: 2026-11-25

- [x] the whole folder: files matching `*` (file count unknown)

### Historical road network of Kenya (1950s-1980s) from topographic maps (Kenya)

- What it adds: World census: roads data, 1950-1989, for Kenya. Retrospective extraction, labelled by the dates of the source sheets (MapYear 1947–1988; 16,648 polylines across 3 road classes; Arc 1960 / UTM Zone 37N).
- Page: https://www.trr228db.uni-koeln.de/search/view.php?doiID=37
- Steps: Open https://www.trr228db.uni-koeln.de/search/view.php?doiID=37 and download the dataset ZIP (dataID=850).
- Gotchas: www.trr228db.uni-koeln.de/robots.txt is 404 (allowed); DOI 10.5880/TRR228DB.37, Download Permission: Free, CC BY 4.0. Verified 17 files inside Kenya_HistRoads_1950_1980_V1_2.zip (Kenya_HistRoads_1950_1980_V1_2 shapefile with 16,648 records, NoMapsAvailable shapefile, and Documentation_Kenya_HistRoads.pdf).
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/kenya-hist-roads/1950-1989/`
- Obtained: 2026-12-13

- [x] `Kenya_HistRoads_1950_1980_V1_2.zip` (23.7 MB, 24,884,385 B)

### DITTT Nouvelle-Calédonie geographic databases (BDTOPO-NC, BDCARTO50-NC, BDCARTO500-NC, BDROUTE-NC, RASTER 10/50/100/500/650) (New Caledonia)

- What it adds: World census: street data, 2019, for New Caledonia. Current databases (document dated 2019); release dates of earlier editions are not given. The PDF notes the last 1:500,000 paper map of 1993 and IGN aerial missions of 1982 and 1985, and a photo library from 1935. No product dated 1980–2007 was found online.
- Page: https://georep-dtsi-sgt.opendata.arcgis.com
- Steps: Download the official File Geodatabase ZIPs from sig-public.gouv.nc/plateforme_telechargement/ (linked from Géorep Plateforme_Telechargement).
- Gotchas: Directory listing on sig-public.gouv.nc/plateforme_telechargement/ returned 403, but robots.txt is 404 (allowed) and Géorep Plateforme_Telechargement on ArcGIS Online publishes the direct ZIP links. Verified 4 FGDB ZIPs (all RGNC_1991_93_Lambert_New_Caledonia: BD_ROUTENC.gdb Noeud/Segment, BDCARTO500NC.gdb 55 feature classes, BDADMIN-NC.gdb 41 commune/province feature classes, BDCHANTIERNC.gdb META_ORTHO_NC/META_BDTOPO_NC + CGU/readme PDFs) alongside Legende_BDCARTO500-NC.pdf.
- Licence: CC BY-NC-SA (BDAGGLO-NC; free distribution by arrêté 2017-1505/GNC of 4 July 2017)
- Destination: `/Volumes/mediaz/Data/GIS/manual/dittt-nc-bd/2019/`
- Obtained: 2026-12-13

- [x] `BDROUTENC.zip` (126.6 MB, 132,763,211 B) — https://sig-public.gouv.nc/plateforme_telechargement/BDROUTENC.zip
- [x] `DITTT_BDCARTO500-NC.zip` (17.1 MB, 17,880,537 B) — https://sig-public.gouv.nc/plateforme_telechargement/DITTT_BDCARTO500-NC.zip
- [x] `BDADMINNC.zip` (24.1 MB, 25,287,153 B) — https://sig-public.gouv.nc/plateforme_telechargement/BDADMINNC.zip
- [x] `BDCHANTIERNC.zip` (10.4 MB, 10,883,864 B) — https://sig-public.gouv.nc/plateforme_telechargement/BDCHANTIERNC.zip
- [x] `Legende_BDCARTO500-NC.pdf` (284 kB, 290,962 B)

### Great Britain Historical GIS (A Vision of Britain through Time) (United Kingdom)

- What it adds: World census: boundaries data, 1980-2001, for United Kingdom. Known to hold historical boundaries and census statistics for Great Britain; the 1980-2001 coverage and download terms were not confirmed because the site could not be reached. NAS folder /Volumes/mediaz/Data/GIS/manual/gbhgis-vision-of-britain/1980-2001/ holds GB1900 gazetteer dumps (1888-1914 place names) rather than 1980-2001 census boundaries.
- Page: https://www.visionofbritain.org.uk/data/
- Steps: Open https://www.visionofbritain.org.uk/data/ in a browser, then save the downloads here.
- Gotchas: Why manual: other. host not reachable this session (TLS error via the sandbox proxy, timeout when unproxied); catalogue pages and download links not read TLS certificate error through the sandbox proxy; connection timed out unproxied. Not reached.
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/gbhgis-vision-of-britain/1980-2001/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Global Map Australia (Australia)

- What it adds: World census: roads data, 2000-2007, for Australia. README gives no content or production date; Global Map version 1.0 national releases date from the 2000s and 2.0 from the late 2000s–2010s, so the year range is a placeholder (basis unknown). 1 km-class 1:1M content: road lines, rail, boundaries, built-up areas, drainage; no road names assumed. The download host (d28rz98at9flks.cloudfront.net) disallows all crawlers, so the file was not fetched.
- Page: https://raw.githubusercontent.com/globalmaps/projectmanagement/master/REPOS.md
- Steps: Open https://www.ga.gov.au/products/servlet/controller?event=GEOCAT_DETAILS&catno=48006 in a browser, then save the downloads here.
- Gotchas: Why manual: other. listed in the ISCGM REPOS.md as "at the national site"; the seeded search found the CloudFront zip 403 Legacy GA catalogue URL for Global Map Australia; the actual zip is on the CloudFront host whose robots.txt is "Disallow: /" (checked 2026-11-24), so it is a by-hand download.
- Licence: CC BY 4.0 (GA default, unconfirmed)
- Destination: `/Volumes/mediaz/Data/GIS/manual/globalmap/2000-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### GEODATA TOPO 10M 2002 (copy supplied to the Bioregional Assessment Programme) (Australia)

- What it adds: World census: roads data, 2002, for Australia. 1:10,000,000 generalisation, so only the national road skeleton. Evidence that Series 1 was still in use in 2002.
- Page: https://data.gov.au/data/api/3/action/package_show?id=f55ec9b3-ab74-4056-93a2-b4b8aa65ead1
- Steps: Open https://d28rz98at9flks.cloudfront.net/60803/60803_shp.zip in a browser, then save the file here.
- Gotchas: Why manual: robots. Bioregional Assessment S3 URL (datagovau.s3.amazonaws.com/.../f55ec9b3-ab74-4056-93a2-b4b8aa65ead1.zip) returned HTTP 403 AccessDenied on 2026-12-13; official Geoscience Australia CKAN record 39d5b27d-8bad-4691-80a4-82f1f655304b links https://d28rz98at9flks.cloudfront.net/60803/60803_shp.zip whose CloudFront robots.txt is Disallow: / Bioregional Assessment S3 URL returned HTTP 403 AccessDenied (2026-12-13); official GA shapefile zip 60803_shp.zip is on d28rz98at9flks.cloudfront.net whose robots.txt is Disallow: /.
- Licence: CC BY 3.0 AU
- Destination: `/Volumes/mediaz/Data/GIS/manual/topo-10m-2002/2002/`

- [ ] `60803_shp.zip` (size unknown) — https://d28rz98at9flks.cloudfront.net/60803/60803_shp.zip

### LGA boundaries Victoria 1991 Historic (local government areas before the 1992 amalgamations) (Australia)

- What it adds: World census: boundaries data, 1980-1991, for Australia. Content date inferred from the amalgamation date in the abstract, not stated.
- Page: https://data.gov.au/data/api/3/action/package_show?id=lga-boundaries-victoria-1991-historic
- Steps: Open https://datashare.maps.vic.gov.au/search?md=13c53605-ee2a-50b5-b24b-b00087e7de71 in a browser, then save the downloads here.
- Gotchas: Why manual: robots. CKAN API record read; all 7 resources point to Vic DataShare whose robots.txt disallows /search* (checked 2026-12-09) Vic DataShare robots.txt Disallow: /search* (checked 2026-12-09); fetch by hand.
- Licence: CC BY 3.0 AU
- Destination: `/Volumes/mediaz/Data/GIS/manual/vic-lga-1991-historic/1980-1991/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Canada Business and Residential Listings Deluxe, 1997 (IA title spelled 'Camada') (Canada)

- What it adds: World census: phone-directory data, 1997, for Canada. Phone directory (mixed listings; residential records are never fetched or stored). The IA metadata never says Canada: the tie is the title ('Camada', taken as a typo) and a WebSearch snippet of a Sources.com review of Pro-CD's 1997 Canada Phone (Canadian residential and business listings), which was not fetched (robots names AI agents). Mixed listings: disc not read.
- Page: https://archive.org/details/Camada_Business_and_Residential_Listings_Deluxe_Pro-CD_1997
- Steps: Open https://Sources.com/SSR/Docs/SSR40-8-PhoneCD.htm in a browser, then save the downloads here.
- Gotchas: Why manual: robots. IA metadata: Camada_Business_and_Residential_Listings_Deluxe_Pro-CD_1997.iso, 403564544 B Review 'Electronic Phone Books are Useful Tools' describing Pro-CD's 1997 Canada Phone; robots.txt disallows ClaudeBot/anthropic-ai. A person can read it to confirm the 1997 Canadian disc.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ca-procd-canada-listings-1997/1997/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Guía Roji CD-ROM (Mexico City, 2002) (Mexico)

- What it adds: World census: street data, 2002, for Mexico. Which of the two TAMU records is the CD was not opened (the second, in00002047367, was also returned). Coverage (Mexico City metropolitan area only, or more) not seen. Disc not located on archive.org.
- Page: https://libcat.library.tamu.edu/Record/in00002049640/Description
- Steps: Open https://libcat.library.tamu.edu/Record/in00002049640/Description in a browser and let the bot check pass, then save the downloads here.
- Gotchas: Why manual: bot-challenge. Texas A&M catalogue record is behind a Cloudflare challenge; seen only in search results Texas A&M catalogue answers with a Cloudflare challenge; not retried or evaded.
- Licence: commercial (pirated copies also circulated)
- Destination: `/Volumes/mediaz/Data/GIS/manual/guia-roji-cd-2002/2002/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Meshblock 1991 (generalised) digital boundaries (New Zealand)

- What it adds: World census: boundaries data, 1991, for New Zealand. Record title and description come from the web-search result; the page itself was challenged. 1996 and 2001 meshblock layers exist as ArcGIS feature services (services2.arcgis.com/vKb0s8tBIA3bdocZ/.../Meshblock_1996, Meshblock_2001), whose robots.txt could not be read (403), so they were not fetched.
- Page: https://catalogue.data.govt.nz/dataset/meshblock-1991-generalised
- Steps: Open https://catalogue.data.govt.nz/dataset/meshblock-1991-generalised in a browser and let the bot check pass, then save the downloads here.
- Gotchas: Why manual: bot-challenge. catalogue page returns an Imperva "Pardon Our Interruption" interstitial (bot challenge); not retrieved "Pardon Our Interruption" bot interstitial on the dataset page; not evaded.
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/statsnz-meshblock-1991/1991/`

- [ ] the whole folder: files matching `*` (file count unknown)

### CDNGI Geospatial Portal (historic sheet downloads) (Bophuthatswana, Ciskei, South Africa, Transkei, Venda)

- What it adds: World census: roads data, 1980-1994, for Bophuthatswana, Ciskei, South Africa, Transkei, Venda. Third-party mention only; raster; homeland coverage not checked.
- Page: https://github.com/afrith/historical-boundary-data
- Steps: Open http://www.cdngiportal.co.za/cdngiportal/ in a browser, then save the downloads here.
- Gotchas: Why manual: other. not reachable from the sandbox (HTTP 502) HTTP 502 from the sandbox; retry elsewhere. Portal returned HTTP 502 from the sandbox on 2026-11-24 and failed to connect on ports 80/443 on 2026-12-09 (ngi.dalrrd.gov.za also timed out); retry from another network.
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/cdngi-geoportal/1980-1994/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Topographic maps of Trinidad and Tobago 1:25,000 (1961–1981), scanned and georeferenced by Land Info (Trinidad and Tobago)

- What it adds: World census: unknown data, 1961-1981, for Trinidad and Tobago. Raster scans; copyright Land Info; sheet print dates 1970–1981.
- Page: https://geodata.lib.berkeley.edu/catalog/berkeley-s7md86
- Steps: Open https://geodata.lib.berkeley.edu/catalog/berkeley-s7md86 in a browser and let the bot check pass, then save the downloads here.
- Gotchas: Why manual: bot-challenge. Berkeley GeoData page: Anubis bot challenge; listing seen in search results only Anubis browser-check redirect (HTTP 307 to browser-check.lib.berkeley.edu) on 2 attempts; not evaded.
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/tto-dos-25k-scans/1961-1981/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Municipal Demarcation Board municipal/district boundaries (2000 demarcation) (South Africa)

- What it adds: World census: boundaries data, 2000-2007, for South Africa. NAS folder /Volumes/mediaz/Data/GIS/manual/mdb-boundaries/2000-2007/ holds MDBWard2000.gdb.zip (7,016,826 B, 3,754 ward polygons in WGS84 with OBJECTID/Shape_Length/Shape_Area only, no ward/municipality code or name fields, verified 2026-12-09) plus NW.zip and NC-1.zip (scanned Gazette PDFs). MDBUser1 on ArcGIS Online publishes no 2000 local or district municipality polygon file.
- Page: https://static.pmg.org.za/000317appendix3.htm
- Steps: Open https://www.arcgis.com/sharing/rest/content/items/7d0dbcaaabc0429a9e5a73a118f8ed99/data in a browser, then save the downloads here.
- Gotchas: Why manual: other. downloaded MDBWard2000.gdb.zip (7,016,826 B) from official MDBUser1 ArcGIS Online item; contains 3,754 ward polygons (OBJECTID, Shape, Shape_Length, Shape_Area only, no ward/municipality code or name attributes) MDBWard2000.gdb.zip (7,016,826 B, 3,754 polygons, geometry/OBJECTID only — no ward or municipality names/codes) saved to NAS alongside NW.zip/NC-1.zip; 2000 municipal/district boundary polygons with attributes still not located.
- Licence: no resale / no commercial use (CSIR-hosted metadata record)
- Destination: `/Volumes/mediaz/Data/GIS/manual/mdb-boundaries/2000-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Topographic maps of Aruba 1:25,000 (1995 series), scanned and georeferenced by Land Info (Aruba)

- What it adds: World census: unknown data, 1995, for Aruba. Raster scans of printed sheets (10 m contours), copyright Land Info; some catalogue items restricted.
- Page: https://geodata.lib.berkeley.edu/catalog/berkeley-s7st5r
- Steps: Open https://geodata.lib.berkeley.edu/catalog/berkeley-s7st5r in a browser and let the bot check pass, then save the downloads here.
- Gotchas: Why manual: bot-challenge. Berkeley GeoData index page: Anubis bot challenge; listing seen in search results only Anubis browser-check redirect (HTTP 307 to browser-check.lib.berkeley.edu) on 2 attempts; not evaded.
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/aruba-topo-25k-1995/1995/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Digital topographic data set of North and Northeast Greenland, 1:250,000 (and 1:100,000 for ~90%), on CD-ROM (Greenland)

- What it adds: World census: roads data, 2003, for Greenland. Drawn from 1978–87 photography per GEUS metadata (based on 1930s–1980s mapping). GeoNetwork JSON and MapServer inspected 2026-12-09: licensed CC BY 4.0; vector Arc layer 125 (gm_label classes: ALVMRG, RIV, RIVBNK, RIVSEA, DELTFR, ICEMRG, ICELAK, LAKCST, SEACST, HUM, HUM_0, TOWN0) covers hydrography, ice, coastlines, and town margins only — no road layer exists in North & Northeast Greenland; no bulk vector zip.
- Page: https://metadata.geus.dk/geonetwork/srv/api/records/f3c6c2e4-f161-4c42-83a4-b7acbd127980
- Steps: Open https://metadata.geus.dk/geonetwork/srv/api/records/f3c6c2e4-f161-4c42-83a4-b7acbd127980 in a browser, then save the downloads here.
- Gotchas: Why manual: other. GeoNetwork JSON record + MapServer read 2026-12-09: CC BY 4.0; WMS/WMTS/ESRI REST services cover hydrography/ice/coast/town margins only (no road layer), plus CD report publication record Metadata record redirected (HTTP 302 to metadata.geus.dk/geonetwork) on 2 attempts and WebFetch; PDF report is the evidence.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/grl-geus-250k-cd/2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

## Catalogue searches to run in a browser (robots-forbidden or challenged)

The world census could not run these searches: the host's robots.txt forbids automated clients, or it answers them with a bot challenge, a 403 or a login. A person can run them in a browser. Save anything worth keeping (a record page, a downloaded file) in the folder; the census report's Problems section has every query with its entity.

Highest value first.

### dataverse.harvard.edu: 98 searches for Afghanistan, Algeria, Angola, Bahrain, Bangladesh, Bophuthatswana, Botswana, Burundi and 81 more

- What it adds: World census: catalogue searches the census could not run (89 entities). A hit may add a source the census missed.
- Page: https://dataverse.harvard.edu/
- Steps: In a browser, open https://dataverse.harvard.edu/ and run: Comoros map / GIS data (dataverse search page) [en]; ("Vietnam") AND (roads OR vmap0 OR "Digital Chart of the World") [en]; robots.txt before any query [en]; Hungary GIS roads boundaries [en]; ("Singapore") AND (roads OR vmap0 OR "Digital Chart of the World") [en]; Mayotte map / GIS data (dataverse search page) [en]; Somalia map / GIS data (dataverse search page) [en]; Uganda map / GIS data (dataverse search page) [en]; Slovakia GIS roads boundaries [en]; ("Japan") AND (roads OR vmap0 OR "Digital Chart of the World") [en]; ("Maldives") AND "GIS data" [en]; ("Maldives") AND (roads OR vmap0 OR "Digital Chart of the World") [en]; and 61 more (report.html, Problems, dataverse.harvard.edu). Save useful record pages or files here.
- Gotchas: Automated access failed: AWS WAF bot challenge (HTTP 202, x-amzn-waf-action: challenge); robots.txt not served / robots.txt unreadable: every request to /robots.txt answered HTTP 202 with x-amzn-waf-action: challenge (AWS WAF bot challenge), so rule 3 could not be satisfied and the search was not re-run; the challenge was not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/dataverse.harvard.edu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### search.worldcat.org: 47 searches for Andorra, Austria, Belgium, Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic and 39 more

- What it adds: World census: catalogue searches the census could not run (47 entities). A hit may add a source the census missed.
- Page: https://search.worldcat.org/
- Steps: In a browser, open https://search.worldcat.org/ and run: metasearch for CD-ROM / digital map editions (not run); URL https://search.worldcat.org/search [en]; WorldCat search (carte/CD-ROM + country). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt (HTTP 200) disallows /search for User-agent *; not queried / robots.txt: User-agent * Disallow: /search; not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/search.worldcat.org/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### zenodo.org: 45 searches for Angola, Bophuthatswana, Botswana, Burundi, Ciskei, Comoros, Czech Republic, Czechoslovakia and 37 more

- What it adds: World census: catalogue searches the census could not run (45 entities). A hit may add a source the census missed.
- Page: https://zenodo.org/
- Steps: In a browser, open https://zenodo.org/ and run: Comoros map / GIS data (zenodo search) [en]; Hungary digital map GIS road data [en]; Mayotte map / GIS data (zenodo search) [en]; Somalia map / GIS data (zenodo search) [en]; Uganda map / GIS data (zenodo search) [en]; Slovakia digital map GIS road data [en]; West Germany digital map GIS road data [en]; Malawi map / GIS data (zenodo search) [en]; Mauritius map / GIS data (zenodo search) [en]; Seychelles map / GIS data (zenodo search) [en]; Burundi map / GIS data (zenodo search) [en]; Botswana map / GIS data (zenodo search) [en]; and 33 more (report.html, Problems, zenodo.org). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows /search and /api; nothing to retry / robots.txt (re-read 2026-11-25T00:46Z) Disallow: /search and /api; not queried, not worked around
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/zenodo.org/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### kvk.bibliothek.kit.edu: 25 searches for Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more

- What it adds: World census: catalogue searches the census could not run (25 entities). A hit may add a source the census missed.
- Page: https://kvk.bibliothek.kit.edu/
- Steps: In a browser, open https://kvk.bibliothek.kit.edu/ and run: Karlsruhe Virtual Catalog metasearch (carte/CD-ROM + country). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt answered with a JavaScript bot challenge page (fast_challenge); not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/kvk.bibliothek.kit.edu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### gallica.bnf.fr: 25 searches for Benin, Burkina Faso, Cameroon, Cape Verde, Central African Republic, Chad, Côte d'Ivoire, Democratic Republic of the Congo and 17 more

- What it adds: World census: catalogue searches the census could not run (25 entities). A hit may add a source the census missed.
- Page: https://gallica.bnf.fr/
- Steps: In a browser, open https://gallica.bnf.fr/ and run: Gallica catalogue / robots.txt. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare 'Attention Required' challenge HTTP 403; not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/gallica.bnf.fr/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalog.hathitrust.org: 22 searches for Andorra, Austria, Belgium, France, Gibraltar, Greece, Guernsey, Ireland and 14 more

- What it adds: World census: catalogue searches the census could not run (22 entities). A hit may add a source the census missed.
- Page: https://catalog.hathitrust.org/
- Steps: In a browser, open https://catalog.hathitrust.org/ and run: metasearch for CD-ROM / digital map editions (not run); URL https://catalog.hathitrust.org/ [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt (HTTP 200, Crawl-delay 2) disallows /Search, the catalogue search path; not queried (the first pass met a Cloudflare challenge on robots.txt)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalog.hathitrust.org/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### pacific-data.sprep.org: 19 searches for Cook Islands, Fiji, French Polynesia, Kiribati, Marshall Islands, Micronesia, Nauru, New Caledonia and 11 more

- What it adds: World census: catalogue searches the census could not run (19 entities). A hit may add a source the census missed.
- Page: https://pacific-data.sprep.org/
- Steps: In a browser, open https://pacific-data.sprep.org/ and run: Pacific Environment Data Portal (SPREP) record search for base maps/GIS layers [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt request answered with a Cloudflare managed challenge (HTTP 403, 'Just a moment...'); not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/pacific-data.sprep.org/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### porbase.bnportugal.gov.pt: 6 searches for Angola, Cape Verde, Guinea-Bissau, Mozambique, Portugal, São Tomé and Príncipe

- What it adds: World census: catalogue searches the census could not run (6 entities). A hit may add a source the census missed.
- Page: https://porbase.bnportugal.gov.pt/
- Steps: In a browser, open https://porbase.bnportugal.gov.pt/ and run: Biblioteca Nacional de Portugal OPAC (cartografia digital + country) [pt]; catalogue search for CD-ROM / digital map editions (not run); URL https://porbase.bnportugal.gov.pt/ [pt]; Angola mapa digital CD-ROM (national library of the former colonial power) [pt]; Mozambique mapa digital CD-ROM (national library of the former colonial power) [pt]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt returned 403 'Request forbidden by administrative rules' / HTTP 403 'Request forbidden by administrative rules' on /robots.txt; not worked around
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/porbase.bnportugal.gov.pt/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### explore.bl.uk: 5 searches for Gibraltar, Guernsey, Isle of Man, Jersey, United Kingdom

- What it adds: World census: catalogue searches the census could not run (5 entities). A hit may add a source the census missed.
- Page: https://explore.bl.uk/
- Steps: In a browser, open https://explore.bl.uk/ and run: catalogue search for CD-ROM / digital map editions (not run); URL https://explore.bl.uk/ [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt (HTTP 200, Crawl-delay 10) disallows /primaws, /discovery/search and /nde/search; not queried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/explore.bl.uk/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### discover.libraryhub.jisc.ac.uk: 5 searches for Gibraltar, Guernsey, Isle of Man, Jersey, United Kingdom

- What it adds: World census: catalogue searches the census could not run (5 entities). A hit may add a source the census missed.
- Page: https://discover.libraryhub.jisc.ac.uk/
- Steps: In a browser, open https://discover.libraryhub.jisc.ac.uk/ and run: catalogue search for CD-ROM / digital map editions (not run); URL https://discover.libraryhub.jisc.ac.uk/search [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 (Jisc 'Error 403', web page blocked) on robots.txt and search for a generic User-Agent; not worked around
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/discover.libraryhub.jisc.ac.uk/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.econbiz.de: 4 searches for Bulgaria, Romania, Russia, Ukraine

- What it adds: World census: catalogue searches the census could not run (4 entities). A hit may add a source the census missed.
- Page: https://www.econbiz.de/
- Steps: In a browser, open https://www.econbiz.de/ and run: Search/Results?type=AllFields&lookfor=CD-ROM business directory <country> / Kompass Russia [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Anubis proof-of-work bot challenge page instead of results (robots.txt allows /Search/Results)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.econbiz.de/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.infotoday.com: 2 searches for Ghana, Nigeria

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://www.infotoday.com/
- Steps: In a browser, open https://www.infotoday.com/ and run: https://www.infotoday.com/ibi/ (IBI Directory index, to date the link list) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 Forbidden
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.infotoday.com/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### snk.sk: 2 searches for Czechoslovakia, Slovakia

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://snk.sk/
- Steps: In a browser, open https://snk.sk/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [sk]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt request returns an HTML page, not a robots file, so permission could not be established; no catalogue query made / robots.txt request returns an HTML page, not a robots file; no catalogue query made
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/snk.sk/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### datos.bne.es: 2 searches for Andorra, Spain

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://datos.bne.es/
- Steps: In a browser, open https://datos.bne.es/ and run: catalogue search for CD-ROM / digital map editions (not run); URL https://datos.bne.es/ [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt is a 404 page, but /find?s=… answers HTTP 403 (the library's firewall page); catalogo.bne.es robots.txt disallows /discovery/search; not worked around
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/datos.bne.es/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### plus.cobiss.net: 2 searches for Serbia, Slovenia

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://plus.cobiss.net/
- Steps: In a browser, open https://plus.cobiss.net/ and run: Serbian library network catalogue (robots.txt precondition) [sr]; COBISS+ records for Telefonski imenik / CD-ROM (e.g. /cobiss/si/en/bib/4045852) [sl]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows ClaudeBot (User-agent: ClaudeBot / Disallow: / on Serbian COBISS+ successor) / robots.txt disallows ClaudeBot (User-agent: * allowed); not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/plus.cobiss.net/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalogue.nla.gov.au: 2 searches for Australia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://catalogue.nla.gov.au/
- Steps: In a browser, open https://catalogue.nla.gov.au/ and run: National Library of Australia catalogue search for UBD / Gregory's / Melway / Navman digital products [en]; catalog?q="white pages" cd-rom (not fetched) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt Disallow: /search?*, /catalog?* (catalogue); Trove Disallow: /api/search/* and its search is a JavaScript page; api.trove.nla.gov.au robots.txt is 'Disallow: /'. Individual record pages are allowed but need a known identifier. / robots.txt disallows /catalog?* and /search?*; not fetched. A person can search the NLA catalogue for legal-deposit directory CD-ROMs (White Pages on CD, PhoneDisc, Kompass Australia).
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalogue.nla.gov.au/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### soeg.kb.dk: 2 searches for Denmark, Faroe Islands

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://soeg.kb.dk/
- Steps: In a browser, open https://soeg.kb.dk/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [da]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt Disallow: /discovery/search, /primaws, /nde/search; not queried / robots.txt Disallow: /discovery/search; not queried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/soeg.kb.dk/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### katalog.nkp.cz: 2 searches for Czech Republic, Czechoslovakia

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://katalog.nkp.cz/
- Steps: In a browser, open https://katalog.nkp.cz/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [cs]. Save useful record pages or files here.
- Gotchas: Automated access failed: Anubis proof-of-work bot challenge on robots.txt; not evaded / Anubis proof-of-work bot challenge; not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/katalog.nkp.cz/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### natlib.govt.nz: 2 searches for New Zealand

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://natlib.govt.nz/
- Steps: In a browser, open https://natlib.govt.nz/ and run: National Library of NZ / DigitalNZ catalogue search (terramap, wises, street map cd-rom) [en]; robots.txt (before catalogue search for directory CD-ROMs) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: digitalnz.org answers HTTP 202 with a bot-challenge stub; natlib.govt.nz serves an Incapsula script on robots.txt and a self-redirecting 302 on /items?text= / Incapsula bot challenge (HTML with _Incapsula_Resource script) instead of robots.txt
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/natlib.govt.nz/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### finna.fi: 2 searches for Finland

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://finna.fi/
- Steps: In a browser, open https://finna.fi/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [fi]; robots.txt / api.finna.fi [fi]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare managed challenge on robots.txt and api.finna.fi (HTTP 403, cf-mitigated: challenge); not evaded / Cloudflare managed challenge ('Just a moment...')
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/finna.fi/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### geodata.lib.berkeley.edu: 2 searches for Aruba, Trinidad and Tobago

- What it adds: World census: catalogue searches the census could not run (2 entities). A hit may add a source the census missed.
- Page: https://geodata.lib.berkeley.edu/
- Steps: In a browser, open https://geodata.lib.berkeley.edu/ and run: catalog/berkeley-s7md86 (Trinidad 1:25,000) [en]; catalog/berkeley-s7st5r (Aruba 1:25,000 index) [nl]. Save useful record pages or files here.
- Gotchas: Automated access failed: Anubis bot challenge (307) / Anubis bot challenge (307 to browser-check.lib.berkeley.edu)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/geodata.lib.berkeley.edu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### libcat.library.tamu.edu: 1 search for Puerto Rico

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://libcat.library.tamu.edu/
- Steps: In a browser, open https://libcat.library.tamu.edu/ and run: catalogue records in00002007269, in00001078809 (phone directory CD-ROM search). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows ClaudeBot and anthropic-ai; not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/libcat.library.tamu.edu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### nli.org.il: 1 search for Turkey

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://nli.org.il/
- Steps: In a browser, open https://nli.org.il/ and run: National Library of Israel record NNL_ALEPH990026062220205171 [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 to an automated fetch; not circumvented.
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/nli.org.il/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### opac.oszk.hu: 1 search for Hungary

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://opac.oszk.hu/
- Steps: In a browser, open https://opac.oszk.hu/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [hu]. Save useful record pages or files here.
- Gotchas: Automated access failed: connection failed (no HTTP response) on opac.oszk.hu; oszk.hu robots.txt itself was readable
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/opac.oszk.hu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### bncatalogo.cl: 1 search for Chile

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://bncatalogo.cl/
- Steps: In a browser, open https://bncatalogo.cl/ and run: map CD-ROM / digital map catalogue search [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows everything for all agents; the catalogue was not requested
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/bncatalogo.cl/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalogo.bn.gov.ar: 1 search for Argentina

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://catalogo.bn.gov.ar/
- Steps: In a browser, open https://catalogo.bn.gov.ar/ and run: map CD-ROM / digital map catalogue search [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows everything for all agents except Googlebot; the catalogue was not requested
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalogo.bn.gov.ar/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.independent.com.mt: 1 search for Malta

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.independent.com.mt/
- Steps: In a browser, open https://www.independent.com.mt/ and run: robots.txt and /articles/2023-07-02/newspaper-lifestyleculture/Early-Malta-telephone-directories-6736253011 [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt HTTP 403; article returned a 5.7 kB page with no article text (likely a bot block); the article was requested once after the 403 robots.txt (in error)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.independent.com.mt/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalogo.sinabi.go.cr: 1 search for Costa Rica

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://catalogo.sinabi.go.cr/
- Steps: In a browser, open https://catalogo.sinabi.go.cr/ and run: map CD-ROM / digital map catalogue search [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows / (User-agent: * / Disallow: / on real SINABI OPAC host)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalogo.sinabi.go.cr/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.caymancompass.com: 1 search for Cayman Islands

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.caymancompass.com/
- Steps: In a browser, open https://www.caymancompass.com/ and run: 2006 article 'New phone books available' (C&W directory by Caribbean Publishing Company). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt returned HTTP 403; host not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.caymancompass.com/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### blackwells.co.uk: 1 search for Jordan

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://blackwells.co.uk/
- Steps: In a browser, open https://blackwells.co.uk/ and run: Major Companies of the Arab World 1996-97 CD-Rom (ISBN 9781860990519) product page [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare bot challenge on robots.txt (HTTP 403); not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/blackwells.co.uk/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### yellowpages.com.eg: 1 search for Egypt

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://yellowpages.com.eg/
- Steps: In a browser, open https://yellowpages.com.eg/ and run: https://yellowpages.com.eg/en/about-us.html (publisher history: print only until 2000) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare bot challenge (HTTP 403); not retried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/yellowpages.com.eg/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.spyur.am: 1 search for Armenia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.spyur.am/
- Steps: In a browser, open https://www.spyur.am/ and run: robots.txt (before /en/cd_edition/, Spyur computer directory-program) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare managed challenge (HTTP 403) on robots.txt
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.spyur.am/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### teleservices.yolasite.com: 1 search for Mauritius

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://teleservices.yolasite.com/
- Steps: In a browser, open https://teleservices.yolasite.com/ and run: robots.txt (before reading Teleservices' directory pages) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare managed challenge on robots.txt (HTTP 403 'Just a moment...'); not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/teleservices.yolasite.com/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.telecom.mu: 1 search for Mauritius

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.telecom.mu/
- Steps: In a browser, open https://www.telecom.mu/ and run: https://www.telecom.mu/our-company/pdf/annual-reports/MTAR2007.pdf (directory services in the 2007 annual report) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt and the PDF URL both return the single-page app's HTML shell (200 text/html), no PDF; host not requested further
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.telecom.mu/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### collection.sl.nsw.gov.au: 1 search for Australia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://collection.sl.nsw.gov.au/
- Steps: In a browser, open https://collection.sl.nsw.gov.au/ and run: State Library of NSW record 74Vvw6RODb0y (GEODATA 250K, 1996 CD-ROM) [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 Forbidden on /robots.txt (devfeature alias returned 502; record seen in search summary only)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/collection.sl.nsw.gov.au/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### trove.nla.gov.au: 1 search for Australia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://trove.nla.gov.au/
- Steps: In a browser, open https://trove.nla.gov.au/ and run: search/category/books?keyword="white pages" cd-rom [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: JavaScript-only search page (7.6 kB shell, no results); the results API needs a key (account). A person can search Trove for White Pages/Yellow Pages CD-ROMs and PhoneDisc editions.
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/trove.nla.gov.au/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.nbs.gov.sc: 1 search for Seychelles

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.nbs.gov.sc/
- Steps: In a browser, open https://www.nbs.gov.sc/ and run: National Bureau of Statistics Seychelles home page scan [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 Forbidden on pages and robots.txt
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.nbs.gov.sc/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalogoenlinea.bibliotecanacional.gov.co: 1 search for Colombia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://catalogoenlinea.bibliotecanacional.gov.co/
- Steps: In a browser, open https://catalogoenlinea.bibliotecanacional.gov.co/ and run: map CD-ROM / digital map catalogue search [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows / (User-agent: * / Disallow: / on real OPAC host)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalogoenlinea.bibliotecanacional.gov.co/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### leitir.is: 1 search for Iceland

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://leitir.is/
- Steps: In a browser, open https://leitir.is/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [is]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt Disallow: /discovery/search, /primaws; not queried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/leitir.is/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### acervo.bn.gov.br: 1 search for Brazil

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://acervo.bn.gov.br/
- Steps: In a browser, open https://acervo.bn.gov.br/ and run: map CD-ROM / digital map catalogue search [pt]. Save useful record pages or files here.
- Gotchas: Automated access failed: Cloudflare "Attention Required" bot challenge on every request including robots.txt; not evaded
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/acervo.bn.gov.br/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### itforum.com.br: 1 search for Brazil

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://itforum.com.br/
- Steps: In a browser, open https://itforum.com.br/ and run: https://itforum.com.br/?p=88104 (Lista telefônica agora em CD) [pt]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 (robots allows the path)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/itforum.com.br/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### library.mcmaster.ca: 1 search for Canada

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://library.mcmaster.ca/
- Steps: In a browser, open https://library.mcmaster.ca/ and run: maps/geospatial/street-network-files-snf-1996-census [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: bot-check interstitial (HTTP 200, 1,578 B)
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/library.mcmaster.ca/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### recherche-collection-search.bac-lac.gc.ca: 1 search for Canada

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://recherche-collection-search.bac-lac.gc.ca/
- Steps: In a browser, open https://recherche-collection-search.bac-lac.gc.ca/ and run: Canadian phone and business directories on CD-ROM. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows ClaudeBot and anthropic-ai (Content-Signal ai-train=no); not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/recherche-collection-search.bac-lac.gc.ca/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### trademarks.justia.com: 1 search for Canada

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://trademarks.justia.com/
- Steps: In a browser, open https://trademarks.justia.com/ and run: CANADA HOME PHONE trademark 74716648. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 'cookies to continue' challenge after robots allowed the path
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/trademarks.justia.com/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### bac-lac.wayback.archive-it.org: 1 search for Canada

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://bac-lac.wayback.archive-it.org/
- Steps: In a browser, open https://bac-lac.wayback.archive-it.org/ and run: scottsinfo.com 2006 capture (Scott's Directories). Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt request answered with a 'Session Verification' challenge page; host not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/bac-lac.wayback.archive-it.org/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### portal.dnb.de: 1 search for Namibia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://portal.dnb.de/
- Steps: In a browser, open https://portal.dnb.de/ and run: Namibia CD-ROM Karte (DNB catalogue) [de]. Save useful record pages or files here.
- Gotchas: Automated access failed: Anubis bot challenge page instead of results
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/portal.dnb.de/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### catalogue.data.govt.nz: 1 search for New Zealand

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://catalogue.data.govt.nz/
- Steps: In a browser, open https://catalogue.data.govt.nz/ and run: dataset search 'topographic road' and dataset pages [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: 'Pardon Our Interruption' bot interstitial (HTTP 200 with challenge page); also robots.txt Crawl-Delay 10 and Disallow /api/
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/catalogue.data.govt.nz/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### pcbs.gov.ps: 1 search for Palestinian territories

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://pcbs.gov.ps/
- Steps: In a browser, open https://pcbs.gov.ps/ and run: PCBS digital boundary files [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: Microdata pages say the user must be logged in; no boundary download is listed. Not logged in (rule 2).
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/pcbs.gov.ps/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### jsru.kb.nl: 1 search for Netherlands

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://jsru.kb.nl/
- Steps: In a browser, open https://jsru.kb.nl/ and run: catalogue search for CD-ROM / digital map editions (not run); URL http://jsru.kb.nl/sru/sru [nl]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt (HTTP 200) is 'User-agent: * Disallow: /'; not queried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/jsru.kb.nl/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### archivoybibliotecanacionales.org.bo: 1 search for Bolivia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://archivoybibliotecanacionales.org.bo/
- Steps: In a browser, open https://archivoybibliotecanacionales.org.bo/ and run: map CD-ROM / digital map catalogue search [es]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 Forbidden on ABNB institutional portal
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/archivoybibliotecanacionales.org.bo/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### lursoft.lv: 1 search for Latvia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://lursoft.lv/
- Steps: In a browser, open https://lursoft.lv/ and run: Lursoft enterprise databases history [lv]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows ClaudeBot; not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/lursoft.lv/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### katalogi.bn.org.pl: 1 search for Poland

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://katalogi.bn.org.pl/
- Steps: In a browser, open https://katalogi.bn.org.pl/ and run: catalogue search: digital map, street atlas, route planner, CD-ROM [pl]. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt Disallow: /discovery/search, /primaws, /nde/search (Crawl-delay 10); not queried
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/katalogi.bn.org.pl/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### geospatialworld.net: 1 search for Saudi Arabia

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://geospatialworld.net/
- Steps: In a browser, open https://geospatialworld.net/ and run: LeadDog Saudi street maps article [en]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 to an automated fetch; not circumvented.
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/geospatialworld.net/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.ftc.gov.bb: 1 search for Barbados

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.ftc.gov.bb/
- Steps: In a browser, open https://www.ftc.gov.bb/ and run: 2004-11-15 Fair Trading Commission report on directory service. Save useful record pages or files here.
- Gotchas: Automated access failed: robots.txt disallows ClaudeBot and anthropic-ai; not fetched
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.ftc.gov.bb/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

### www.instat.mg: 1 search for Madagascar

- What it adds: World census: catalogue searches the census could not run (1 entities). A hit may add a source the census missed.
- Page: https://www.instat.mg/
- Steps: In a browser, open https://www.instat.mg/ and run: INSTAT Madagascar home page scan (RGPH 1993/2018 cartography) [fr]. Save useful record pages or files here.
- Gotchas: Automated access failed: HTTP 403 Forbidden
- Licence: per record
- Destination: `/Volumes/mediaz/Data/GIS/manual/www.instat.mg/searches/`

- [ ] the whole folder: files matching `*` (file count unknown)

## Needs a free account

Anyone can sign up for these. Atlas code never logs in; the owner signs up, downloads, and drops the files in place.

Highest value first.

### CAMPOP/Lleida rail lines of England, Wales and Scotland, 1861 (ReShare 852992)

- What it adds: Great Britain's rail network in 1861, between the open 1851 snapshot and 1881.
- Page: https://reshare.ukdataservice.ac.uk/852992/
- Steps: Log in to ReShare with a UK Data Service account, then click the zip under Downloads.
- Sign up: UK Data Service registration (anyone may register; non-UK users get a UKDS username): https://ukdataservice.ac.uk/ → Login → Register. Not verified here.
- Gotchas: "Safeguarded" data: you agree to the End User Licence when downloading.
- Licence: UKDS End User Licence (safeguarded)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ukds-reshare-rail/1861/`

- [ ] `1861EnglandWalesandScotlandraillines.zip` (≈ 550 kB) — https://reshare.ukdataservice.ac.uk/852992/1/1861EnglandWalesandScotlandraillines.zip

### CAMPOP/Lleida rail stations of England, Wales and Scotland, 1881 (ReShare 852996)

- What it adds: Great Britain's stations in 1881.
- Page: https://reshare.ukdataservice.ac.uk/852996/
- Steps: Log in to ReShare, then click the zip under Downloads.
- Sign up: Same UK Data Service account.
- Gotchas: Safeguarded data, End User Licence.
- Licence: UKDS End User Licence (safeguarded)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ukds-reshare-rail/1881/`

- [ ] `1881EnglandWalesandScotlandrailstations.zip` (≈ 162 kB) — https://reshare.ukdataservice.ac.uk/852996/1/1881EnglandWalesandScotlandrailstations.zip

### gROADS v1 (NASA SEDAC), global roads by continent

- What it adds: Mixed-vintage (c. 1980–2010) national roads gap-filled from DCW. Optional: a 2014 Wayback copy of each zip needs no login (see the world survey).
- Page: https://sedac.ciesin.columbia.edu/data/set/groads-global-roads-open-access-v1/data-download
- Steps: Sign in with Earthdata and download the shapefile zip for each continent.
- Sign up: NASA Earthdata Login (free): https://urs.earthdata.nasa.gov/users/new
- Gotchas: The live SEDAC site timed out during the world survey. Obtained 2026-11-25: the six regional zips are in place. The archive has no source table (SOURCEID is an opaque code); see research/world-census/groads-measurements.json.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/sedac-groads/v1/`
- Obtained: 2026-11-25

- [x] `groads-v1-africa-shp.zip` (206.3 MB, 216,343,062 B)
- [x] `groads-v1-americas-shp.zip` (62.0 MB, 65,052,640 B)
- [x] `groads-v1-asia-shp.zip` (193.8 MB, 203,249,579 B)
- [x] `groads-v1-europe-shp.zip` (81.9 MB, 85,883,714 B)
- [x] `groads-v1-oceania-east-shp.zip` (13.6 MB, 14,235,506 B)
- [x] `groads-v1-oceania-west-shp.zip` (420 kB, 429,807 B)

### LINZ Data Service (New Zealand)

- What it adds: Nothing yet: no pre-2007 New Zealand road layer was identified. Kept so the gap is on record.
- Page: https://data.linz.govt.nz/
- Steps: Only if a historical road or boundary layer turns up: search the catalogue, export as shapefile.
- Sign up: Free LINZ account: https://id.linz.govt.nz/ (Register).
- Gotchas: Downloads need the account; only the home page was checked.
- Licence: CC BY 4.0 (LINZ default)
- Destination: `/Volumes/mediaz/Data/GIS/manual/linz/none-found/`

- [ ] the whole folder: files matching `*` (file count unknown)

### IPUMS International Romania 2002 census county boundaries (GEO1_RO) (Romania)

- What it adds: World census: boundaries data, 2002, for Romania. County level only; registration required, so recorded as account.
- Page: https://microdata.worldbank.org//catalog/7070/variable/GEO1_RO
- Steps: Sign in at https://international.ipums.org, then download from https://international.ipums.org/international/gis_enuts.shtml.
- Sign up: Free account at https://international.ipums.org (self sign-up; the census did not register).
- Gotchas: Obtained 2026-11-25. The file is IPUMS's pan-European ENUTS3 layer (481 polygons, 48 countries, WGS84), not a Romania-only file; Romania is its 42 NUTS 3 units (41 judete plus Bucuresti).
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/ipums-ro2002-geo/2002/`
- Obtained: 2026-11-25

- [x] `ENUTS3.zip` (14.8 MB, 15,552,627 B)

### Lantmäteriet historical geodata and historical maps (no 1990s GSD product page found) (Sweden)

- What it adds: World census: unknown data, 1980-2007, for Sweden. No archived GSD-Vägkartan, GSD-Terrängkartan or GSD-Fastighetskartan release (1990s) was located. The NGP historical-data specification covers the new base map only.
- Page: https://lantmateriet.se/en/geodata
- Steps: Sign in at https://minkarta.lantmateriet.se, then download from https://minkarta.lantmateriet.se/.
- Sign up: Free account at https://minkarta.lantmateriet.se (self sign-up; the census did not register).
- Gotchas: Why manual: account. homepage HEAD 200; Lantmäteriet open data downloads need a user account (search summary); historical maps by e-mail to the agency Lantmäteriet open-data downloads require a user account (not created).
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/lantmateriet-historical/1980-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 1991 South African census microdata (homelands enumerated separately) (Bophuthatswana, Ciskei, Transkei, Venda)

- What it adds: World census: none data, 1991, for Bophuthatswana, Ciskei, Transkei, Venda. Census records, not map data; no enumerator-area boundaries seen. Counted only as the statistics-office evidence for the homelands.
- Page: https://www.datafirst.uct.ac.za/Dataportal/index.php/catalog/253/pdf-documentation
- Steps: Sign in at https://www.datafirst.uct.ac.za, then download from https://www.datafirst.uct.ac.za/Dataportal/index.php/catalog/253.
- Sign up: Free account at https://www.datafirst.uct.ac.za (self sign-up; the census did not register).
- Gotchas: Why manual: account. search-result record read; download needs registration DataFirst registration required.
- Licence: registered users
- Destination: `/Volumes/mediaz/Data/GIS/manual/census-1991-homelands/1991/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 수치지도 (digital topographic maps 1:1,000 / 1:5,000 / 1:25,000) (South Korea)

- What it adds: World census: roads data, 1995-2007, for South Korea. NGIS phase 1 (1995-2000) production plan found; which sheets existed in which year is not established. NGII distributes today through a login portal; sales of the digital maps were by paid request in the period.
- Page: https://www.etnews.com/199512110075
- Steps: Sign in at https://map.ngii.go.kr, then download from https://map.ngii.go.kr/.
- Sign up: Free account at https://map.ngii.go.kr (self sign-up; the census did not register).
- Gotchas: Why manual: account. site HEAD 400; distribution via a registered account/portal
- Licence: NGII terms (paid / registered use)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ngii-sujichido/1995-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### NHGIS boundary files (tracts, counties, states and more, 1790 on) (United States)

- What it adds: World census: boundaries data, 1980-2007, for United States.
- Page: https://nhgis.org/support/faq
- Steps: Sign in at https://www.nhgis.org, then download from https://www.nhgis.org/.
- Sign up: Free account at https://www.nhgis.org (self sign-up; the census did not register).
- Gotchas: Why manual: account. listed in search; registration is required for data extracts Data extracts need a free registration; not attempted.
- Licence: US public domain with citation
- Destination: `/Volumes/mediaz/Data/GIS/manual/nhgis-boundaries/1980-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

## Institution-only (no self-signup)

These portals admit only members of a subscribing university or library. They are listed so the gap is on record; tick one only if a library or colleague can fetch it for you.

Highest value first.

### Ordnance Survey Meridian 2, Strategi and older Boundary-Line releases (EDINA Digimap)

- What it adds: Great Britain's 1:50k-class roads and boundaries from the 1990s–2010s.
- Page: https://digimap.edina.ac.uk/
- Steps: Data Download → Ordnance Survey → historic products (Meridian 2, Strategi, Boundary-Line by release).
- Sign up: UK higher-education institutions only (UK Access Management Federation); no self-signup.
- Gotchas: Withdrawn from the OS Data Hub (Meridian 2 in 2017, Strategi in 2022).
- Licence: Digimap licence (educational use)
- Destination: `/Volumes/mediaz/Data/GIS/manual/digimap-os-historic/pre-2017/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Statistics Canada 1991 and 1996 census street network files (Scholars GeoPortal / ODESI / Abacus)

- What it adds: Canadian city streets for 1991 and 1996, the only street files older than 2001.
- Page: https://geo.scholarsportal.info/
- Steps: Search "street network file 1996" (and 1991) and download per province or CMA.
- Sign up: Ontario university credentials (Scholars Portal); other Canadian university portals likewise. No self-signup.
- Gotchas: Not found as an open download anywhere.
- Licence: Statistics Canada DLI licence
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-street-files-1991-1996/1991-1996/`

- [ ] the whole folder: files matching `*` (file count unknown)

### CCRI reconstructed census geography, 1911–1951 (CSD by province, CD for Canada)

- What it adds: Canadian municipal and county boundaries for 1911, 1921, 1931, 1941 and 1951 as overlays.
- Page: https://ccri.library.ualberta.ca/endatabase/geography/gislayers/index.html
- Steps: Follow the page's instructions for obtaining the GIS layers.
- Sign up: Distributed through Canadian research data centres and university portals; no self-signup found.
- Gotchas: The page describes the layers but offers no open link.
- Licence: per CCRI
- Destination: `/Volumes/mediaz/Data/GIS/manual/ccri-census-geography/1911-1951/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Cẩm nang trang vàng Việt Nam 2007 (Vietnam yellow pages handbook, CD-ROM) (Vietnam)

- What it adds: World census: phone-directory data, 2007, for Vietnam. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000021241
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000021241). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/vn-trang-vang-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Vietnam business directory 2004 (CD-ROM) (Vietnam)

- What it adds: World census: phone-directory data, 2004, for Vietnam. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016047
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016047). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/vn-vcci-business-directory-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### UKBORDERS / Census boundary data (enumeration-district and later census geographies) (United Kingdom)

- What it adds: World census: boundaries data, 1981-2001, for United Kingdom. Years are the census years the service is known to hold (1981, 1991, 2001); not confirmed this session because the site is robots-forbidden and login-gated.
- Page: https://borders.ukdataservice.ac.uk/
- Steps: Sign in at https://borders.ukdataservice.ac.uk, then download from https://borders.ukdataservice.ac.uk/.
- Sign up: Only members of a subscribing institution (borders.ukdataservice.ac.uk); no self sign-up.
- Gotchas: Why manual: robots. robots.txt of the host disallows generic crawlers; not fetched. Access needs UK academic (Shibboleth) login robots.txt disallows generic crawlers; also login-gated (UK academic Shibboleth). Not fetched.
- Licence: UK academic licence (Census data, OGL for later boundary sets)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ukborders-census-boundaries/1981-2001/`

- [ ] the whole folder: files matching `*` (file count unknown)

### The Gulf directory: industrial & commercial guide, 2007 ed. (CD-ROM) (Bahrain, Egypt, Iran, Kuwait, Oman, Qatar, Saudi Arabia, Turkey and 1 more)

- What it adds: World census: phone-directory data, 2007, for Bahrain, Egypt, Iran, Kuwait, Oman, Qatar, Saudi Arabia, Turkey and 1 more. Phone directory (business listings). Coverage comes from catalogue subject headings only; listing counts and fields unknown. The catalogue also holds 2012 and 2013-14 editions (outside the census window).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000019981/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000019981/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/gulf-directory-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Top Singapore importers & exporters directory 2003/04 (CD-ROM) (Singapore)

- What it adds: World census: phone-directory data, 2003-2004, for Singapore. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016056
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016056). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/sg-ie-top-traders-2003/2003-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Singapore yellow pages: commercial/industrial guide 2005/2006 (CD-ROM) (Singapore)

- What it adds: World census: phone-directory data, 2005-2006, for Singapore. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000018441
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000018441). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/sg-yellow-pages-cd-2005/2005-2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Singapore exporter 2003/2004: eBizAsiaLink, 20th ed. (Singapore)

- What it adds: World census: phone-directory data, 2003-2004, for Singapore. Phone directory (business listings). Call number in the AV (CD) collection, but the holding's format field reads 'Directories', not CD-ROM.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016209
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016209). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/sg-exporter-2003/2003-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kompass Asia Pacific (CD-ROM) (Australia, India, Malaysia, New Zealand, Philippines, Singapore, Taiwan, Thailand)

- What it adds: World census: phone-directory data, 1999, for Australia, India, Malaysia, New Zealand, Philippines, Singapore, Taiwan, Thailand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008032
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008032). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. catalogue record (MARC): call no. CD-ROM 141 KOM, accession B000011465 library copy, on-site: MATRADE Business Information Centre, Kuala Lumpur.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kompass-asia-pacific-1999/1999/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Belize Major Roads, 1995 (GfK MACON) (Belize)

- What it adds: World census: roads data, 1995, for Belize. The record's identity as the Belize roads layer is inferred from the search summary.
- Page: https://geodiscovery.uwm.edu/catalog/princeton-s1784n41x/metadata
- Steps: Sign in at https://geodiscovery.uwm.edu, then download from https://geodiscovery.uwm.edu/catalog/princeton-s1784n41x/metadata.
- Sign up: Only members of a subscribing institution (geodiscovery.uwm.edu); no self sign-up.
- Gotchas: Why manual: account. metadata page listed in both the Belize and the GfK MACON searches; not opened; access terms unknown Princeton record, access terms unclear (GfK layers there are generally restricted).
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/macon95-blz-roads/1995/`

- [ ] the whole folder: files matching `*` (file count unknown)

### GfK MACON Chile layers 1995 (municipalities, provinces, lakes, cities by population) (Chile)

- What it adds: World census: boundaries data, 1995, for Chile. Which record is the municipality layer was not opened.
- Page: https://geodiscovery.uwm.edu/catalog/princeton-zp38wm78s/metadata
- Steps: Sign in at https://maps.princeton.edu, then download from https://maps.princeton.edu/catalog/princeton-zp38wm78s.
- Sign up: Only members of a subscribing institution (maps.princeton.edu); no self sign-up.
- Gotchas: Why manual: account. record seen in search results; Princeton marks it restricted / in copyright; portal not fetched Princeton GfK MACON Chile layers restricted; not fetched.
- Licence: restricted
- Destination: `/Volumes/mediaz/Data/GIS/manual/macon95-chl/1995/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 黒船CD-ROM電話番号事典 全国版 (Kurofune CD-ROM telephone number encyclopedia, national edition) (Japan)

- What it adds: World census: phone-directory data, 1994, for Japan. Phone directory (mixed listings; residential records are never fetched or stored). The NDL record does not say whether the discs hold business, residential or both listings; recorded as mixed (the conservative value for a national 電話番号 product). Not opened.
- Page: https://ndlsearch.ndl.go.jp/books/R100000002-I000008576684
- Steps: A library holds the disc for consultation on site (https://ndlsearch.ndl.go.jp/books/R100000002-I000008576684). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at ndlsearch.ndl.go.jp; no download.
- Gotchas: Why manual: other. NDL catalogue record: call number YH21-132, library copy library copy, on-site (National Diet Library, YH21-132)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/jp-kurofune-denwa-bango-jiten-1994/1994/`

- [ ] the whole folder: files matching `*` (file count unknown)

### CD・Eyes: Corporate data eyes / TSR企業情報ファイル (CD-ROM serial) (Japan)

- What it adds: World census: phone-directory data, 1994-1998, for Japan. Phone directory (business listings). Company credit-information file (corporate profiles with addresses and phone numbers expected but not confirmed by the record).
- Page: https://ndlsearch.ndl.go.jp/books/R100000002-I000004279469
- Steps: A library holds the disc for consultation on site (https://ndlsearch.ndl.go.jp/books/R100000002-I000004279469). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at ndlsearch.ndl.go.jp; no download.
- Gotchas: Why manual: other. NDL catalogue record: serial YH31-57, 1994.11-1998.5 held library copy, on-site (National Diet Library, YH31-57)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/jp-tsr-cd-eyes/1994-1998/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 流通会社年鑑 CD-ROM版 (Nikkei almanac of the distribution industry) (Japan)

- What it adds: World census: phone-directory data, 1999-2004, for Japan. Phone directory (business listings).
- Page: https://ndlsearch.ndl.go.jp/books/R100000002-I000007551890
- Steps: A library holds the disc for consultation on site (https://ndlsearch.ndl.go.jp/books/R100000002-I000007551890). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at ndlsearch.ndl.go.jp; no download.
- Gotchas: Why manual: other. NDL catalogue record: YH247-288, 2003-2004 editions held library copy, on-site (National Diet Library, YH247-288)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/jp-nikkei-ryutsu-kaisha-nenkan-cd/1999-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Japan trade directory 2005-2007 (CD-ROM) (Japan)

- What it adds: World census: phone-directory data, 2005-2007, for Japan. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000015717
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000015717). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/jp-weis-japan-trade-directory/2005-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Thailand export-import yellow pages 2004-2006 (CD-ROM) (Thailand)

- What it adds: World census: phone-directory data, 2004-2006, for Thailand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016066
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016066). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/th-teleinfo-export-import-yp/2004-2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Thailand business pages 2004-2005 (CD-ROM) (Thailand)

- What it adds: World census: phone-directory data, 2004-2005, for Thailand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016148
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016148). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/th-business-pages-2004/2004-2005/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Thailand's exporters directory 2003-2004 (CD-ROM) (Thailand)

- What it adds: World census: phone-directory data, 2003-2004, for Thailand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000014559
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000014559). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/th-dep-exporters-2003/2003-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Top 5,000 companies in Thailand (search directory, CD-ROM) (Thailand)

- What it adds: World census: phone-directory data, 1999, for Thailand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000007509
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000007509). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/th-dnb-top-5000-1999/1999/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Latin American Census Data: Dominican Republic 2010 (six geospatial datasets from ONE, restructured by East View with IPUMS International) (Dominican Republic)

- What it adds: World census: boundaries data, 2010, for Dominican Republic. 2010 census, after the 1980–2007 range; shows the ONE barrio-level geography exists only from the 2010 census.
- Page: https://doi.org/10.58153/wa22z-10e23
- Steps: Sign in at https://ultraviolet.library.nyu.edu, then download from https://ultraviolet.library.nyu.edu/records/yqzg9-hxp90.
- Sign up: Only members of a subscribing institution (ultraviolet.library.nyu.edu); no self sign-up.
- Gotchas: Why manual: account. DOI 10.58153/wa22z-10e23 resolves to NYU UltraViolet record yqzg9-hxp90 (robots.txt allows /records/); files are restricted to members of the NYU community (institution-only, East View Cartographic license)
- Licence: License Held by Publisher (East View Cartographic, Inc.; NYU community only)
- Destination: `/Volumes/mediaz/Data/GIS/manual/dom-census-2010-ev/2010/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 2006 Hong Kong yellow pages (CD-ROM) (Hong Kong)

- What it adds: World census: phone-directory data, 2006, for Hong Kong. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020494
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020494). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/hk-yellow-pages-2006/2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Infot business databases: business directory of Hong Kong (CD-ROM) (Hong Kong)

- What it adds: World census: phone-directory data, 2004, for Hong Kong. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000014511
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000014511). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/hk-infot-business-directory-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Hong Kong industries: manufacturing resources in Hong Kong and Southern China (CD-ROM) (Hong Kong)

- What it adds: World census: phone-directory data, 2007, for Hong Kong. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020493
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020493). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/hk-hkpc-industries-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Telefonbuch-CD Schweiz, Einzelplatzversion (CD de l'annuaire téléphonique / Elenco telefonico su CD) (Switzerland)

- What it adds: World census: phone-directory data, 1997-1998, for Switzerland. Phone directory (mixed listings; residential records are never fetched or stored). DNB holds the 1997-1998 run; the national phone book holds residential and business entries.
- Page: https://services.dnb.de/sru/dnb?version=1.1&operation=searchRetrieve&query=tit%3D%28telefonbuch+and+%28schweiz+or+%C3%B6sterreich%29%29&recordSchema=oai_dc&maximumRecords=30
- Steps: A library holds the disc for consultation on site (https://services.dnb.de/sru/dnb?version=1.1&operation=searchRetrieve&query=tit%3D%28telefonbuch-cd+and+schweiz%29&recordSchema=oai_dc&maximumRecords=10). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at services.dnb.de; no download.
- Gotchas: Why manual: other. DNB catalogue record (SRU): held, on-site use Held by the Deutsche Nationalbibliothek (DNB id 983531528; on-site use). Mixed listings: business records only if consulted.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ch-swisscom-telefonbuch-cd-1997/1997-1998/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Algeria & Tunisia Kompass on disk (1998) (Algeria, Tunisia)

- What it adds: World census: phone-directory data, 1998, for Algeria, Tunisia. Phone directory (business listings). One disc for Algeria and Tunisia; per-country counts unknown.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008051/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008051/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kompass-algeria-tunisia-1998/1998/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Algeria & Tunisia Kompass on disk (1999) (Algeria, Tunisia)

- What it adds: World census: phone-directory data, 1999, for Algeria, Tunisia. Phone directory (business listings). One disc for Algeria and Tunisia; per-country counts unknown.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008066
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008066). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kompass-algeria-tunisia-1999/1999/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Al Ahram business guide 2004 [Egypt] (CD-ROM) (Egypt)

- What it adds: World census: phone-directory data, 2004, for Egypt. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000018442/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000018442/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/eg-al-ahram-business-guide-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Egyptian exports & investment development program (CD-ROM) (Egypt)

- What it adds: World census: phone-directory data, 1998, for Egypt. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008056/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008056/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/eg-exports-investment-1998/1998/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Taiwan yellow pages, 2007 ed. (CD-ROM) (Taiwan)

- What it adds: World census: phone-directory data, 2007, for Taiwan. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020767
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020767). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/tw-yellow-pages-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Taipei World Trade Center trader directories on CD-ROM (Importers & exporters in Taiwan 2000; Taiwan exporters 2003; Taiwan importers 2003) (Taiwan)

- What it adds: World census: phone-directory data, 2000-2003, for Taiwan. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000012174
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000012174). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/tw-twtc-importers-exporters/2000-2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

### White Pages directory on CD: the Australia White Pages telephone directories on CD (Australia)

- What it adds: World census: phone-directory data, 1995-1996, for Australia. Phone directory (mixed listings; residential records are never fetched or stored). National white pages: residential and business together. Only the August 1996 edition is catalogued; other annual discs (1995–2000s) not located.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008057
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008057). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. catalogue record (MARC): call no. CD-ROM 100 WHI, accession 0000011421, MATRADE Business Information Centre library copy, on-site: MATRADE Business Information Centre, Kuala Lumpur (CD-ROM 100 WHI).
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/au-telstra-whitepages-cd/1995-1996/`

- [ ] the whole folder: files matching `*` (file count unknown)

### KOMPASS Australia book-based CD-ROM (Australia)

- What it adds: World census: phone-directory data, 1999, for Australia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008048
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008048). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. catalogue record (MARC): call no. CD-ROM 101 KOM, accession 0000011529 library copy, on-site: MATRADE Business Information Centre, Kuala Lumpur.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/au-kompass-cd-1999/1999/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kompass United Arab Emirates 2004 (CD-ROM) (United Arab Emirates)

- What it adds: World census: phone-directory data, 2004, for United Arab Emirates. Phone directory (business listings). Catalogue notes 'Company Information', 'Product & services'; Kompass classification presumed but not documented here.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016142/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016142/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ae-kompass-uae-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Dubai commercial directory 2004-2005 (CD-ROM) (United Arab Emirates)

- What it adds: World census: phone-directory data, 2004-2005, for United Arab Emirates. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016063/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016063/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ae-dubai-commercial-directory-2004/2004-2005/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Hawk UAE business pages 2004 (CD-ROM) (United Arab Emirates)

- What it adds: World census: phone-directory data, 2004, for United Arab Emirates. Phone directory (business listings). Catalogue imprint date 2005 for the 2004 edition.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016145/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016145/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ae-hawk-business-pages-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### The UAE in one volume: abc business pages (CD-ROM) (United Arab Emirates)

- What it adds: World census: phone-directory data, 2005, for United Arab Emirates. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016151/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016151/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ae-uae-in-one-volume-2005/2005/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 2007 Yellow & white pages on CD-ROM (UAE) (United Arab Emirates)

- What it adds: World census: phone-directory data, 2007, for United Arab Emirates. Phone directory (mixed listings; residential records are never fetched or stored). Catalogue subjects: Yellow pages and Telephone directories -- United Arab Emirates; white pages imply residential listings (not examined). A 2008 edition 'covering the entire UAE' (record 0000022567) is outside the census window.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020491/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020491/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ae-yellow-white-pages-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### DMTI Spatial CanMap Streetfiles (CanMap RouteLogistics) (Canada)

- What it adds: World census: street data, 2002-2003, for Canada. Earliest release not found; user manuals survive (manualzilla ids in the catalogue).
- Page: https://mdl.library.utoronto.ca/node/40604
- Steps: Sign in at https://mdl.library.utoronto.ca, then download from https://mdl.library.utoronto.ca/node/40604.
- Sign up: Only members of a subscribing institution (mdl.library.utoronto.ca); no self sign-up.
- Gotchas: Why manual: manual. university library page seen in search results; licensed data
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/dmti-canmap/2002-2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

### China telephone directory 2003/2004 (CD-ROM) (China)

- What it adds: World census: phone-directory data, 2003-2004, for China. Phone directory (business listings). Subject headings say yellow pages (business); white-page content not ruled out.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000012360
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000012360). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/cn-china-telephone-directory-2003/2003-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### China: Telephone directory (China Big Yellow), CD-ROM (China)

- What it adds: World census: phone-directory data, 2004, for China. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000013857
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000013857). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/cn-china-big-yellow-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Directory of China importers 2002 (CD-ROM) (China)

- What it adds: World census: phone-directory data, 2002, for China. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000012164
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000012164). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/cn-directory-of-china-importers-2002/2002/`

- [ ] the whole folder: files matching `*` (file count unknown)

### GfK MACON Mexico municipality boundaries 1995 and major highways 1997 (Mexico)

- What it adds: World census: roads data, 1995-1997, for Mexico. Which of the Princeton records is the highways layer was not opened. Access appears restricted.
- Page: https://geodiscovery.uwm.edu/catalog/princeton-qv33rz392/metadata
- Steps: Sign in at https://maps.princeton.edu, then download from https://maps.princeton.edu/catalog/princeton-qv33rz392.
- Sign up: Only members of a subscribing institution (maps.princeton.edu); no self sign-up.
- Gotchas: Why manual: account. record seen in search results (UWM mirror of the Princeton record); portal not fetched Princeton records for GfK MACON layers are marked restricted/in copyright; not fetched.
- Licence: restricted to Princeton affiliates per the record
- Destination: `/Volumes/mediaz/Data/GIS/manual/macon95-mex/1995-1997/`

- [ ] the whole folder: files matching `*` (file count unknown)

### SMI business directory: profiles & listing of SMIs in Malaysia (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2003, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000012170
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000012170). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-smi-business-directory-2003/2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Malaysian business pages 2007 (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2007, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020482
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020482). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-business-pages-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Directory of Malaysian products and services: Malaysia exporters 2003/04 (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2003-2004, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000012351
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000012351). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-matrade-exporters-2003/2003-2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Malaysia SME business directory 2007 (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2007, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020769
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020769). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-sme-business-directory-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### MAICCI trade directory 2005/06 (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2005-2006, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016867
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016867). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-maicci-2005/2005-2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Infotoday Malaysia business directory (e-directory CD-ROM), 2005/06 and 2007/08 (Malaysia)

- What it adds: World census: phone-directory data, 2005-2007, for Malaysia. Phone directory (business listings). Two editions held: 2005/06 and 2007/08 (edition years as catalogued).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016978
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016978). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-infotoday-2007/2005-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Indian Biz.org commercial, industrial and information directory (2003) / Global indianbiz trade directory 2006-2007, 3rd ed. (CD-ROM) (Malaysia)

- What it adds: World census: phone-directory data, 2003-2007, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000014600
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000014600). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-indianbiz-directory/2003-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### FMM directory: Malaysian industries (CD-ROM; 33rd ed. 2002, 35th ed. 2004, 36th ed. 2005) (Malaysia)

- What it adds: World census: phone-directory data, 2002-2005, for Malaysia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000014422
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000014422). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/my-fmm-directory/2002-2005/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kompass Maroc 2006 (CD-ROM) (Morocco)

- What it adds: World census: phone-directory data, 2006, for Morocco. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020495/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020495/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ma-kompass-maroc-2006/2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### The New Zealand Business Who's Who (CD-ROM) (New Zealand)

- What it adds: World census: phone-directory data, 1997, for New Zealand. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000007517
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000007517). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. catalogue record (MARC): call no. CD-ROM 103 NEW, accession 0000011398 library copy, on-site: MATRADE Business Information Centre, Kuala Lumpur.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/nz-business-whos-who-cd-1997/1997/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Palestine exporters directory 2007/2008 (CD-ROM) (Palestinian territories)

- What it adds: World census: phone-directory data, 2007-2008, for Palestinian territories. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000022573/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000022573/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ps-paltrade-exporters-2007/2007-2008/`

- [ ] the whole folder: files matching `*` (file count unknown)

### The Directory of Brunei Darussalam products (CD-ROM) (Brunei)

- What it adds: World census: phone-directory data, 2003, for Brunei. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000017415
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000017415). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/bn-products-directory-2003/2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

### EKOD: business disc Europe (European Kompass on disk) (Belgium, France)

- What it adds: World census: phone-directory data, 1994-1996, for Belgium, France. Phone directory (business listings). Run dates beyond 1994-1996 not stated.
- Page: https://catalogue.bnf.fr/ark:/12148/cb37722238p
- Steps: A library holds the disc for consultation on site (https://catalogue.bnf.fr/ark:/12148/cb37722238p). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at catalogue.bnf.fr; no download.
- Gotchas: Why manual: other. BnF catalogue record: held, on-site consultation Held by the BnF (on-site consultation only); country coverage not stated.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kompass-ekod-europe/1994-1996/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Algerian Kompass on disc, version 4.0 (Algeria)

- What it adds: World census: phone-directory data, 2003, for Algeria. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000013477/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000013477/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/dz-kompass-algeria-2003/2003/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Algerian Kompass on disc 2004 (Algeria)

- What it adds: World census: phone-directory data, 2004, for Algeria. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000016051/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000016051/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/dz-kompass-algeria-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Algerian export directory 2005 = Annuaire des exportateurs algériens 2005 (CD-ROM) (Algeria)

- What it adds: World census: phone-directory data, 2005, for Algeria. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000017414/Details
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000017414/Details). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE VuFind record: holdings CD-ROM, AV Collection library copy, on-site: MATRADE Business Information Centre (Kuala Lumpur), AV Collection CD-ROM; no public download
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/dz-export-directory-2005/2005/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Cambodia yellow pages 2005-2006 (CD-ROM) (Cambodia)

- What it adds: World census: phone-directory data, 2005-2006, for Cambodia. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000017436
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000017436). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kh-yellow-pages-2005/2005-2006/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kompass France sur CD-ROM (France)

- What it adds: World census: phone-directory data, 1996-2007, for France. Phone directory (business listings). First issue date unknown (199?); 1996 is the earliest issue described.
- Page: https://catalogue.bnf.fr/ark:/12148/cb37722237b
- Steps: A library holds the disc for consultation on site (https://catalogue.bnf.fr/ark:/12148/cb37722237b). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at catalogue.bnf.fr; no download.
- Gotchas: Why manual: other. BnF catalogue record: held, on-site consultation Held by the BnF (on-site consultation only); not purchasable today.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/fr-kompass-france-cd/1996-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Les Pages PRO (Pages Jaunes CD-ROM) (France)

- What it adds: World census: phone-directory data, 1996-2001, for France. Phone directory (business listings).
- Page: https://catalogue.bnf.fr/ark:/12148/cb386342490
- Steps: A library holds the disc for consultation on site (https://catalogue.bnf.fr/ark:/12148/cb386342490). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at catalogue.bnf.fr; no download.
- Gotchas: Why manual: other. BnF catalogue SRU: PER MDC-373, Tolbiac Audiovisuel (on-site consultation) Held by the BnF (PER MDC-373, Tolbiac Audiovisuel, on-site consultation only).
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/fr-pagespro-cd/1996-2001/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kompass Southern Africa: incorporating South Africa exporters: product locator, 2004 ed. (CD-ROM) (South Africa)

- What it adds: World census: phone-directory data, 2004, for South Africa. Phone directory (business listings). Titled 'Southern Africa' but the catalogue's subjects name only South Africa, so it is recorded here alone. Fields are not described by any fetched page.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000013478
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000013478). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE catalogue: call no. CD 338 7025 KOM S AF, accession CDR000373H, AV collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur, CDR000373H)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/za-kompass-southern-africa-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Romania your business partner, 1999/2000 edition (CD-ROM) (Romania)

- What it adds: World census: phone-directory data, 1999-2000, for Romania. Phone directory (business listings). An exporters/importers and companies directory, not a telephone book.
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000009583
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000009583). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. catalogue record: CD ROM 159 ROM, MATRADE Business Information Centre library copy, on-site: MATRADE Business Information Centre, Kuala Lumpur, call no. CD ROM 159 ROM
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/ro-aneir-business-partner-1999/1999-2000/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Confederation of Indian Industry: directory (CD-ROM) (India)

- What it adds: World census: phone-directory data, 1999, for India. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000014555
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000014555). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/in-cii-directory-1999/1999/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Trade India.com, 2007 ed. (CD-ROM) (India)

- What it adds: World census: phone-directory data, 2007, for India. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000020766
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000020766). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/in-tradeindia-2007/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### NICE Korea company guide CD, spring 2000 (South Korea)

- What it adds: World census: phone-directory data, 2000, for South Korea. Phone directory (business listings).
- Page: https://seal.matrade.gov.my/neuaxis-e/Record/0000008077
- Steps: A library holds the disc for consultation on site (https://seal.matrade.gov.my/neuaxis-e/Record/0000008077). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.
- Sign up: On-site consultation at seal.matrade.gov.my; no download.
- Gotchas: Why manual: other. MATRADE Business Information Centre catalogue (VuFind): AV Collection CD-ROM, status AVAILABLE library copy, on-site (MATRADE Business Information Centre, Kuala Lumpur; AV Collection CD-ROM)
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/kr-nice-company-guide-cd-2000/2000/`

- [ ] the whole folder: files matching `*` (file count unknown)

## Purchase or request only (East View etc.)

Sold, or released only on written request, by a vendor or a national agency. Listed so the gap is on record; buy or request one only if it is worth it.

Highest value first.

### Jamaica 1:50,000 topographic series (235 sheets) converted to ARC/INFO digital map data (Jamaica)

- What it adds: World census: roads data, 1990-2007, for Jamaica. Conversion date unclear. Live NLA digital maps price list lists All-Island shapefiles (20 sheets, 1:50,000, available on request) and 1:12,500 Planimetric/Contours DXF (235 sheets).
- Page: https://geospatial.com/country_profiles/jamaica/?pdf=true
- Steps: Order or request it from Survey Department / National Land Agency (originally DOS) (https://nla.gov.jm/maps-digital-maps-and-services).
- Sign up: Purchase or written request to Survey Department / National Land Agency (originally DOS).
- Gotchas: Why manual: manual. NLA digital maps price list read HTTP 200 (migrated from /content/... 404)
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/jam-dos-50k-digital/1990-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Kosovo Cadastral Agency data (KCID, digital orthophotos, scanned and vector maps) (Kosovo)

- What it adds: World census: boundaries data, 2000-2007, for Kosovo. Cadastral data, not road data; whether it can be obtained is unconfirmed.
- Page: https://akk.rks-gov.net/en/produkte
- Steps: Order or request it from Kosovo Cadastral Agency (founded November 2000 under UNMIK) (https://akk.rks-gov.net/en/produkte).
- Sign up: Purchase or written request to Kosovo Cadastral Agency (founded November 2000 under UNMIK).
- Gotchas: Why manual: manual. search-result summary; page not opened
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/kca-kcid/2000-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Street Directory digital data / Road Network (Singapore)

- What it adds: World census: street data, 1994-2007, for Singapore. Printed directory since 1954; SLA says it digitised street maps first (own claim). When the digital version began and any CD-ROM release were not established. Licensed, not free.
- Page: https://www.sla.gov.sg/geospatial/digitised-land-information/
- Steps: Order or request it from Singapore Land Authority (ex-Survey Department) (https://www.sla.gov.sg/geospatial/digitised-land-information/).
- Sign up: Purchase or written request to Singapore Land Authority (ex-Survey Department).
- Gotchas: Why manual: manual. page read: licensed by application in DGN/DXF/DMP/SHP
- Licence: SLA licence
- Destination: `/Volumes/mediaz/Data/GIS/manual/sla-street-directory-digital/1994-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### INE Chile digital census cartography (urban manzanas), censuses 1992 and 2002 (Chile)

- What it adds: World census: boundaries data, 1992-2002, for Chile. Block (manzana) polygons for urban areas; no street names or ranges seen.
- Page: https://www.ine.gob.cl/ine-educa/participacion-ciudadana/acceso-a-la-informacion-relevante
- Steps: Order or request it from INE Chile (https://www.ine.gob.cl/ine-educa/participacion-ciudadana/acceso-a-la-informacion-relevante).
- Sign up: Purchase or written request to INE Chile.
- Gotchas: Why manual: manual. INE page listing 'Cartografía digital urbana, Censo 1992-2002 (SHAPE)' answers 200; request route not tried
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/ine-chile-cartografia/1992-2002/`

- [ ] the whole folder: files matching `*` (file count unknown)

### GKÚ (Slovak geodesy office) archive: digital media, topographic and road maps (Czechoslovakia, Slovakia)

- What it adds: World census: unknown data, 1990-2007, for Czechoslovakia, Slovakia. The 1990s Slovak digital topographic model (DMÚ25 lineage; equipment moved to the Topografický ústav in 1994) is not described on the page.
- Page: https://www.skgeodesy.sk/geoportal-en/archive
- Steps: Order or request it from Geodetický a kartografický ústav Bratislava (https://www.skgeodesy.sk/geoportal-en/archive).
- Sign up: Purchase or written request to Geodetický a kartografický ústav Bratislava.
- Gotchas: Why manual: manual. archive page read: ~1,000 digital media items; study room and requests by visit or e-mail; no online download described
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/gku-archive/1990-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 数値地図25000(空間データ基盤) (Digital Map 25000, Spatial Data Framework) (Japan)

- What it adds: World census: roads data, 2001-2007, for Japan. First edition 2001-2003 per the GSI comparison page; contents (road centreline, rail, rivers, admin boundaries, place names) read from search summaries, not the CD. Released on CD-ROM; was it ever a free download? Current data are online. 1:25,000 detail, not street level.
- Page: https://www.gsi.go.jp/geoinfo/dmap/dm25ksdf/old-25k_old.html
- Steps: Order or request it from GSI (国土地理院); sold by 日本地図センター (https://www.gsi.go.jp/geoinfo/dmap/dm25ksdf/index.html).
- Sign up: Purchase or written request to GSI (国土地理院); sold by 日本地図センター.
- Gotchas: Why manual: manual. page HEAD 200; CD-ROM per prefecture, paid; online edition later
- Licence: GSI terms of use (paid CD-ROM)
- Destination: `/Volumes/mediaz/Data/GIS/manual/gsi-dm25k-sdf/2001-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 数値地図25000(地図画像) (Digital Map 25000, map image) (Japan)

- What it adds: World census: unknown data, 2009, for Japan. Raster TIFF of the 1:25,000 topographic sheets, CD-ROM and online. The 1990s CD-ROM editions are not documented on the page read: the first release year is unknown.
- Page: https://www.gsi.go.jp/MAP/CD-ROM/25000/map20/5339.html
- Steps: Order or request it from GSI (国土地理院) (https://www.gsi.go.jp/MAP/CD-ROM/25000/map20/5339.html).
- Sign up: Purchase or written request to GSI (国土地理院).
- Gotchas: Why manual: manual. page read: Tokyo CD-ROM edition dated 2009-03-01; earlier editions exist but their years are not on the page
- Licence: GSI terms of use
- Destination: `/Volumes/mediaz/Data/GIS/manual/gsi-dm25k-image/2009/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 数値地図2500(空間データ基盤) (Digital Map 2500, Spatial Data Framework) (Japan)

- What it adds: World census: street data, 2007, for Japan. Wikipedia lists the product as of March 2007 in Tokyo-datum and world-datum editions; first release year not found. Likely earlier than 2007.
- Page: https://ja.wikipedia.org/wiki/%E6%95%B0%E5%80%A4%E5%9C%B0%E5%9B%B3
- Steps: Order or request it from GSI (国土地理院); sold by 日本地図センター (https://ja.wikipedia.org/wiki/%E6%95%B0%E5%80%A4%E5%9C%B0%E5%9B%B3).
- Sign up: Purchase or written request to GSI (国土地理院); sold by 日本地図センター.
- Gotchas: Why manual: manual. Japanese Wikipedia article read (state as of March 2007); GSI sales page not reached
- Licence: GSI terms of use
- Destination: `/Volumes/mediaz/Data/GIS/manual/gsi-dm2500/2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Land Info GeoData Guyana (topographic, nautical, roads layers) (Guyana)

- What it adds: World census: roads data, 1990-2007, for Guyana. Scales appear smaller than 1:50,000; dates unknown.
- Page: https://landinfo.com/wp-content/uploads/2018/04/landinfo.com-GeoData-Guyana.pdf
- Steps: Order or request it from Land Info International (https://landinfo.com/wp-content/uploads/2018/04/landinfo.com-GeoData-Guyana.pdf).
- Sign up: Purchase or written request to Land Info International.
- Gotchas: Why manual: other. data-sheet PDF listed in search results; not read Commercial vendor data; purchase only, data sheet not read.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/landinfo-guyana/1990-2007/`

- [ ] `landinfo.com-GeoData-Guyana.pdf` (size unknown) — https://landinfo.com/wp-content/uploads/2018/04/landinfo.com-GeoData-Guyana.pdf

### Botswana 1:50,000 digital topographic data (modernisation project) (Botswana)

- What it adds: World census: roads data, 2007-2014, for Botswana. Current series 2007-2014 (1,014 sheets per a vendor); earlier digital capture years not stated.
- Page: https://sensorsandsystems.com/botswana-topographic-mapping-vector-data-and-geologic-mapping
- Steps: Order or request it from Department of Surveys and Mapping, Botswana (https://gov.bw/land-management/maps-and-geospatial-data).
- Sign up: Purchase or written request to Department of Surveys and Mapping, Botswana.
- Gotchas: Why manual: other. price list read via search results (2012) Standard maps over the counter; extracts by request.
- Licence: sold by the department
- Destination: `/Volumes/mediaz/Data/GIS/manual/dsm-1-50k-digital/2007-2014/`

- [ ] the whole folder: files matching `*` (file count unknown)

### National Cartographic Center (NCC) digital 1:25,000 base maps of Iran (Iran)

- What it adds: World census: roads data, 1995-2007, for Iran. Current NCC pages offer 1:25,000 and 1:50,000 coverage as geo-referenced PDFs and DGN files; the 1990s state of those files, and whether any were public then, is unknown. Years are start of production, not coverage dates.
- Page: https://en.ncc.gov.ir/
- Steps: Order or request it from National Cartographic Center of Iran (NCC) (https://en.ncc.gov.ir/).
- Sign up: Purchase or written request to National Cartographic Center of Iran (NCC).
- Gotchas: Why manual: manual. search-result summary of the NCC site; page not fetched
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/ncc-digital-25k/1995-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### National 1:1,000,000 digital cartographic database (国家基础地理信息中心) (China)

- What it adds: World census: roads data, 1994-2002, for China. Built 1994, updated 2002 (second edition). Layers include roads and settlements; distribution is restricted (China controls release of topographic data). 1:250,000 digitisation date not found.
- Page: https://isprs-archives.copernicus.org/articles/XLI-B2/245/2016/
- Steps: Order or request it from National Geomatics Center of China / State Bureau of Surveying and Mapping (https://isprs-archives.copernicus.org/articles/XLI-B2/245/2016/).
- Sign up: Purchase or written request to National Geomatics Center of China / State Bureau of Surveying and Mapping.
- Gotchas: Why manual: manual. paper page HEAD 200; data are not openly distributed
- Licence: restricted
- Destination: `/Volumes/mediaz/Data/GIS/manual/ngcc-1m-1994/1994-2002/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Ruututietokanta 2004 (grid database: statistics on 250 m / 1 km grid cells) (Finland)

- What it adds: World census: none data, 2004, for Finland. Population and housing statistics by grid cell, not a street map; known from search summaries. Earlier grid editions (1990s) not confirmed. Today's edition is sold; the 2004 one may be obtainable on request.
- Page: https://stat.fi/fi/palvelut/tilastodatapalvelut/paikkatietoaineistot/ruututietokanta
- Steps: Order or request it from Statistics Finland (Tilastokeskus) (https://stat.fi/fi/palvelut/tilastodatapalvelut/paikkatietoaineistot/ruututietokanta).
- Sign up: Purchase or written request to Statistics Finland (Tilastokeskus).
- Gotchas: Why manual: manual. search-result summaries only; pages and PDFs not opened (sold by Statistics Finland)
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/stat-fi-ruututietokanta-2004/2004/`

- [ ] the whole folder: files matching `*` (file count unknown)

### SGM Uruguay 1:50,000 series (vector offered on request) (Uruguay)

- What it adds: World census: unknown data, 1980-2002, for Uruguay. UN country report: complete 1:50,000 coverage since 1980 (303 sheets), paper. A Japanese library entry ends the series at 1985, so the end year is disputed.
- Page: https://www.gub.uy/tramites/solicitud-productos-servicios-cartografias-fotos-aereas-instituto-geografico-militar
- Steps: Order or request it from Servicio Geográfico Militar (https://www.gub.uy/tramites/solicitud-productos-servicios-cartografias-fotos-aereas-instituto-geografico-militar).
- Sign up: Purchase or written request to Servicio Geográfico Militar.
- Gotchas: Why manual: other. gub.uy request page answers 200; order route not tried Vector cartography is supplied on request through the SGM order form; not requested.
- Licence: unknown
- Destination: `/Volumes/mediaz/Data/GIS/manual/sgm-uruguay-1-50k/1980-2002/`

- [ ] the whole folder: files matching `*` (file count unknown)

### 1:50 000 and 1:250 000 topographic series (Chief Directorate: Surveys and Mapping, now National Geo-spatial Information) (South Africa)

- What it adds: World census: unknown data, 1979-2007, for South Africa. Series existence is documented; when a digital vector 1:50 000 product started and whether 1990s/2000s vector data can still be had is NOT established by any source I reached. The sandbox could not reach ngi.dalrrd.gov.za product pages (not fetched).
- Page: https://en.wikipedia.org/wiki/Chief_Directorate:_National_Geo-spatial_Information
- Steps: Order or request it from Chief Directorate: Surveys and Mapping / NGI (https://ngi.dalrrd.gov.za).
- Sign up: Purchase or written request to Chief Directorate: Surveys and Mapping / NGI.
- Gotchas: Why manual: other. Wikipedia page read (agency name/website); product page not fetched Product catalogue not fetched; data is sold by the agency.
- Licence: unknown (state data, sold)
- Destination: `/Volumes/mediaz/Data/GIS/manual/cdngi-1-50k/1979-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### Tracks4Africa GPS maps (Garmin) and CD maps (South Africa)

- What it adds: World census: roads data, 2005-2007, for South Africa. Community GPS tracks from c. 2000-2003; first commercial maps 2005; first CD maps 2006; Cape-to-Cairo routable 2007 or 2008 (sources disagree). Southern/Eastern Africa roads and tracks, not city street maps. Pre-2005 data was not a product.
- Page: https://blog.tracks4africa.co.za/celebrating-10-years-of-gps-mapping/
- Steps: Order or request it from Tracks4Africa (https://shop.tracks4africa.co.za/).
- Sign up: Purchase or written request to Tracks4Africa.
- Gotchas: Why manual: other. site 200; purchase only, no archived 2005-2007 editions seen Commercial purchase; ask the company for archived 2005-2007 editions.
- Licence: proprietary
- Destination: `/Volumes/mediaz/Data/GIS/manual/tracks4africa/2005-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### BDTOPO-NC: 1:10,000 reference topographic database of New Caledonia (constituted since 1992) (New Caledonia)

- What it adds: World census: street data, 1992-2007, for New Caledonia. The 1992 start is the agency's own statement; no 1992-2007 edition or CD is known to be obtainable. Same database as part of dittt-nc-bd (a later release): do not count twice in a year the other covers.
- Page: https://sig-public.gouv.nc/plateforme_telechargement/Legende_BDCARTO500-NC.pdf
- Steps: Order or request it from DITTT Service Topographique, Bureau de la Cartographie (https://sig-public.gouv.nc/plateforme_telechargement/Legende_BDCARTO500-NC.pdf).
- Sign up: Purchase or written request to DITTT Service Topographique, Bureau de la Cartographie.
- Gotchas: Why manual: manual. synthesis PDF (v1.1, Sept 2019) read in full; legend PDF fetched (290,962 B); the download platform listing returned 403 so no data file was checked
- Licence: not recorded
- Destination: `/Volumes/mediaz/Data/GIS/manual/bdtopo-nc-1992/1992-2007/`

- [ ] `Legende_BDCARTO500-NC.pdf` (284 kB, 290,962 B) — https://sig-public.gouv.nc/plateforme_telechargement/Legende_BDCARTO500-NC.pdf

### Survey of India open-series digital topographic data (1:250,000 / 1:50,000 / 1:25,000) (India)

- What it adds: World census: roads data, 1996-2007, for India. Topographic mapping larger than 1:1,000,000 was not exportable from India to the late 1990s; open-series sheets are restricted by the national map policy. Digital capture of 1:250,000 was by three digital production centres by the late 1990s (undated vendor page).
- Page: https://surveyofindia.gov.in/pages/publications
- Steps: Order or request it from Survey of India (https://surveyofindia.gov.in/pages/publications).
- Sign up: Purchase or written request to Survey of India.
- Gotchas: Why manual: manual. publications page and 2008-09 annual report cited by search; sales restricted
- Licence: restricted (national map policy)
- Destination: `/Volumes/mediaz/Data/GIS/manual/soi-open-series-digital/1996-2007/`

- [ ] the whole folder: files matching `*` (file count unknown)

### East View Geospatial: national topographic and city-plan series (35 listings)

- What it adds: World census: East View sells print, raster and vector editions of national topographic series (many 1980s–2000s, some from Soviet military mapping). The only source found for several countries' pre-2007 1:50,000 vector data. Listings: Angola: Angola 1:250,000 topographic series (IGCA) (https://geospatial.com/country_profiles/angola/); Argentina: Argentina national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/argentina/); Belize: Belize national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/belize/); Bolivia: Bolivia national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/bolivia/); Brazil: Brazil national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/brazil/); Chile: Chile national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/chile/); Colombia: Colombia national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/colombia/); Costa Rica: Costa Rica national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/costa-rica/); Ecuador: Ecuador 2001 census GIS geodatabase (East View) (https://eastview.com/ecuador_2001census_factsheet); Ecuador: Ecuador national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/ecuador/); El Salvador: El Salvador national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/el-salvador/); Eritrea: Eritrea 1:100,000 vector (EVGmap 100, from Soviet military mapping) (https://geospatial.com/country_profiles/eritrea/); Ethiopia: Ethiopian Mapping Agency 1:250,000 and 1:50,000 topographic series (vector via vendors) (https://geospatial.com/country_profiles/ethiopia/); Faroe Islands: Faroe Islands 1:20,000 topographic maps (KMS 1992, 38 sheets) in digital raster and vector from East View Geospatial (https://geospatial.com/country_profiles/faroe-islands/); Guatemala: Guatemala national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/guatemala/); Guyana: Guyana national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/guyana/); Honduras: Honduras national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/honduras/); Lebanon: Lebanon 1:10,000 topographic series of Beirut, Sidon and Tripoli, 1971-1987 (East View listing) (https://geospatial.com/country_profiles/lebanon/); Lesotho: Lesotho 1:50,000 series (DOS L50) and 1:100,000 (https://geospatial.com/country_profiles/lesotho/); Libya: Survey Department of Libya 1:10,000 city plans of Benghazi and Tripoli, 1977-1985 (https://geospatial.com/country_profiles/libya/); Malawi: Malawi 1:50,000 and 1:250,000 topographic coverage (Department of Surveys) (https://geospatial.com/country_profiles/malawi/); Malaysia: JUPEM national topographic database (CAMS) (https://geospatial.com/country_profiles/malaysia/); Mexico: Mexico national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/mexico/); Namibia: Namibia 1:50,000 and 1:250,000 topographic series, digital conversion of 1:50,000 (https://geospatial.com/country_profiles/namibia/); Nicaragua: Nicaragua national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/nicaragua/); North Yemen, South Yemen, Yemen: Sana'a and Aden 1:10,000-1:25,000 city plans, 1975-1978 (East View listing) (https://geospatial.com/country_profiles/yemen/); Panama: Panama national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/panama/); Papua New Guinea: Papua New Guinea 1:250,000 Scale Vector Data (National Mapping Bureau, 2000, 70 sheets) (https://geospatial.com/country_profiles/papua-new-guinea/); Paraguay: Paraguay national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/paraguay/); Suriname: Suriname national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/suriname/); Syria: Syria 1:50,000 topographic series 1983-1996 (East View listing) (https://geospatial.com/country_profiles/syria/); Uganda: Uganda 1:50,000 vector data (USMD) (https://geospatial.com/country_profiles/uganda/); Uruguay: Uruguay national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/uruguay/); Venezuela: Venezuela national topographic series (sold as print, raster and vector by East View Geospatial) (https://geospatial.com/country_profiles/venezuela/); Zimbabwe: Zimbabwe 1:250,000 topographic series (Surveyor-General, Zimap) (https://geospatial.com/country_profiles/zimbabwe/).
- Page: https://geospatial.com/
- Steps: Request a quote from East View for the country and series wanted; ask for vector (not scanned) editions and their survey dates.
- Sign up: Purchase from East View Geospatial (commercial; quote on request).
- Gotchas: Prices and formats are per quote; the vector editions are often recent re-digitisations of older sheets, so check each sheet's survey date.
- Licence: commercial
- Destination: `/Volumes/mediaz/Data/GIS/manual/eastview-geospatial/topographic-series/`

- [ ] the whole folder: files matching `*` (file count unknown)
