# Atlas manual downloads

Generated from `docs/superpowers/specs/atlas-manual-downloads.json` by `bun scripts/atlas/manual-downloads-check.ts --write-md`. Edit the JSON, not this file.

**Check what is in place:** `bun scripts/atlas/manual-downloads-check.ts`

- Root: `/Volumes/mediaz/Data/GIS/manual/`
- One folder per source and edition: `<root>/<source-id>/<edition>/`. Each entry gives its exact folder.
- Keep the original file names. Do not unzip anything.
- Login-gated downloads go in the same structure.
- Done check: dropping a file in place is all there is to do. The script reports present, missing and wrong-size files; it compares sizes only where the size is exact, allows ±15% where it is approximate, and only looks for the file where it is unknown. `--mkdirs` creates every folder.
- 20 single files, 2.50 GB where the size is known (0 unknown), plus 12 folders of many files (12,794 tiles counted).
- URLs, sizes and robots rules checked 2026-11-24. Atlas code never fetches any of these URLs.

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

- [ ] `grnf000r05a_e.zip` (242.5 MB, 254,323,291 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r05a_e.zip

### Statistics Canada Road Network File, 2006 Census (Canada, English, ArcGIS)

- What it adds: The 2006 street edition: names, types, directions, address ranges.
- Page: https://open.canada.ca/data/en/dataset/a5f6a2ec-7135-4205-a367-d31184472b2b
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2006-09-28): https://web.archive.org/web/20170719134314id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r06a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2006/`

- [ ] `grnf000r06a_e.zip` (209.1 MB, 219,260,850 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r06a_e.zip

### Statistics Canada Road Network File 2007 (Canada, English, ArcGIS)

- What it adds: The 2007 street edition, the last before OpenStreetMap coverage.
- Page: https://open.canada.ca/data/en/dataset/1633df33-b293-4dcf-a7af-b095e4d01291
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2007-11-21): https://web.archive.org/web/20170719233218id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r07a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rnf/2007/`

- [ ] `grnf000r07a_e.zip` (204.3 MB, 214,246,348 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r07a_e.zip

### Statistics Canada Road Network and Geographic Attribute File, 2006 Census (English, ArcGIS)

- What it adds: The 2006 streets with each side's census geography (CSD, CMA, tract) attached: names and boundaries in one file.
- Page: https://open.canada.ca/data/en/dataset/d14af522-9f66-41ae-9a48-81a23b818f94
- Steps: Open the URL in a browser and let the Cloudflare check pass.
- Gotchas: Size is the Wayback copy's (Last-Modified 2012-06-29): https://web.archive.org/web/20170719094447id_/http://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grgf000r06a_e.zip
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/statcan-rngaf/2006/`

- [ ] `grgf000r06a_e.zip` (218.7 MB, 229,275,119 B) — https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grgf000r06a_e.zip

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

- [ ] `HR_rails_new.zip` (815 kB, 834,050 B)
- [ ] `hr_places_all-1.zip` (74 kB, 75,693 B)
- [ ] `transactions.zip` (80 kB, 82,227 B)
- [ ] `hr_codes.dbf.zip` (12 kB, 12,177 B)
- [ ] `Historical Railways Distribution Info.doc` (41 kB, 41,984 B)

### NRCan National Topographic Data Base 1:250,000 (shapefile, English)

- What it adds: Canada's 1:250k topographic vectors (roads by class, rail, built-up areas, names), each tile dated by its own edition, 1980s–2000s.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/250k_shp_en/
- Steps: 1,243 tile zips in <block>/<letter>/ folders (e.g. 031/g/). Keep that folder layout under the destination.
- Gotchas: robots.txt disallows /pub on ftp.maps.canada.ca and ftp.geogratis.gc.ca. Clicking 1,243 links is impractical; whether to run a download manager yourself is your call. Tile count from the archived index KML (archive_BNDT_250k_index.kml); size not known.
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-ntdb/250k/`

- [ ] the whole folder: files matching `*.zip` (1,243 files)

### NRCan National Topographic Data Base 1:50,000 (shapefile, English)

- What it adds: Canada's 1:50k topographic vectors: roads with classes (some names), rail, buildings, per-tile editions. The nearest thing to a pre-2005 Canadian street layer outside cities.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/50k_shp_en/
- Steps: 11,525 tile zips in <block>/<letter>/ folders. Keep that layout.
- Gotchas: Same robots rule as the 1:250k set. Tile count from archive_BNDT_index_50k.kml; size not known.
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

- [ ] the whole folder: files matching `*.zip` (file count unknown)

### Geoscience Australia GEODATA TOPO 250K Series 3 (shapefile)

- What it adds: Australia's national roads with names and classes, rail and places as of 2006 (GDA94).
- Page: https://ecat.ga.gov.au/geonetwork/srv/eng/catalog.search#/metadata/a05f7892-ecbd-7506-e044-00144fdd4fa6
- Steps: Click the zip link.
- Gotchas: The CloudFront host's robots.txt disallows /.
- Licence: CC BY 4.0 (GA default; not confirmed for this record)
- Destination: `/Volumes/mediaz/Data/GIS/manual/ga-geodata-topo250k/series3/`

- [ ] `64058.zip` (1.02 GB, 1,094,062,052 B) — https://d28rz98at9flks.cloudfront.net/64058/64058.zip

### VMap Level 1 libraries (NRCan copy, shapefile)

- What it adds: 1:250k military vector map (roads, rail, places) over Canada and beyond, 1990s content; fills gaps the NTDB leaves.
- Page: https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/vmap1/shp/
- Steps: Download every vmap1_lib_NNN_shp.zip on the page.
- Gotchas: robots.txt disallows /pub. 24 libraries of 32–184 MB each (world survey, 2026-11-24).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-vmap1/shp/`

- [ ] the whole folder: files matching `vmap1_lib_*_shp.zip` (24 files)

### GeoNames dump: places, alternate names with from/to dates, hierarchy

- What it adds: Dated place renames (Leningrad → Saint Petersburg), alongside the Wikidata dump.
- Page: https://download.geonames.org/export/dump/
- Steps: Click each file name on the listing.
- Gotchas: robots.txt on download.geonames.org disallows everything. The files are rebuilt daily, so sizes are approximate (from a Wayback capture of the listing, 2026-11-17).
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/geonames/2026-11/`

- [ ] `allCountries.zip` (≈ 403.0 MB) — https://download.geonames.org/export/dump/allCountries.zip
- [ ] `alternateNamesV2.zip` (≈ 196.0 MB) — https://download.geonames.org/export/dump/alternateNamesV2.zip
- [ ] `hierarchy.zip` (≈ 2.0 MB) — https://download.geonames.org/export/dump/hierarchy.zip

### Itiner-e: roads of the Roman Empire, static version 2024 (Zenodo 17122148)

- What it adds: 299,171 km of dated Roman roads (c. 300 BCE–300 CE): an antiquity overlay.
- Page: https://zenodo.org/records/17122148
- Steps: On the record page, download the GeoPackage and the field description.
- Gotchas: zenodo.org's robots.txt disallows /api; record pages are fine for a person. Sizes as the record page shows them.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/zenodo-itinere/2024-v1.3/`

- [ ] `itinere_roads.gpkg` (≈ 32.0 MB) — https://zenodo.org/records/17122148/files/itinere_roads.gpkg?download=1
- [ ] `Data field description.docx` (≈ 18 kB) — https://zenodo.org/records/17122148/files/Data%20field%20description.docx?download=1

### Atlas of Canada 1:1,000,000 roads, railways and place names (shapefile)

- What it adds: A clean national roads/rail/places layer. Published 2014 (2017 metadata), so it is not a period source; use only as a generalised base.
- Page: https://open.canada.ca/data/en/dataset/a53b65d8-f12e-52ba-b890-af12dfa6075a
- Steps: Click each zip from the dataset page (Roads, Railways, Place Names).
- Gotchas: robots.txt disallows /pub. Sizes are approximate (Wayback CDX record lengths, 2017).
- Licence: Open Government Licence – Canada
- Destination: `/Volumes/mediaz/Data/GIS/manual/nrcan-atlas-1m/2014/`

- [ ] `AC_1M_Roads.shp.zip` (≈ 7.4 MB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/transportation/AC_1M_Roads.shp.zip
- [ ] `AC_1M_Railways.shp.zip` (≈ 968 kB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/transportation/AC_1M_Railways.shp.zip
- [ ] `AC_1M_PlaceNames.shp.zip` (≈ 846 kB) — https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/framework_cadre/Atlas_of_Canada_1M/place_names/AC_1M_PlaceNames.shp.zip

### Digital Atlas of Roman and Medieval Civilizations (Harvard)

- What it adds: Roman and medieval roads and settlements; overlaps Itiner-e.
- Page: https://darmc.harvard.edu/
- Steps: From the site's data page, download whatever road and settlement layers it offers.
- Gotchas: The host answered scripted requests with 403 (world survey). File names and sizes not known.
- Licence: per the site
- Destination: `/Volumes/mediaz/Data/GIS/manual/darmc/web/`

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
- Gotchas: The live SEDAC site timed out during the world survey.
- Licence: CC BY 4.0
- Destination: `/Volumes/mediaz/Data/GIS/manual/sedac-groads/v1/`

- [ ] the whole folder: files matching `groads-v1-*.zip` (file count unknown)

### LINZ Data Service (New Zealand)

- What it adds: Nothing yet: no pre-2007 New Zealand road layer was identified. Kept so the gap is on record.
- Page: https://data.linz.govt.nz/
- Steps: Only if a historical road or boundary layer turns up: search the catalogue, export as shapefile.
- Sign up: Free LINZ account: https://id.linz.govt.nz/ (Register).
- Gotchas: Downloads need the account; only the home page was checked.
- Licence: CC BY 4.0 (LINZ default)
- Destination: `/Volumes/mediaz/Data/GIS/manual/linz/none-found/`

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
