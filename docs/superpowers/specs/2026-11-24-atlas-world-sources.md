# Atlas World: digital map data outside the US before OpenStreetMap

Status: survey only. Nothing is built or downloaded in bulk. It lists the
vector map data for countries other than the US that predates real
OpenStreetMap coverage (about 2007 and earlier), so a later phase can add
non-US editions to Atlas's timeline. The owner's rulings are binding:

- no OpenStreetMap data;
- no logins;
- only easy downloads (a no-account click-through is noted, not refused);
- licences recorded but not decisive;
- as far back as possible, any country.

Every reachability claim below was *measured* on **2026-11-24**. Each was
a `HEAD` request, a directory listing, catalogue metadata, or a byte-range
read of a few MB of a DBF header, sent with a generic User-Agent
(`Mozilla/5.0 (compatible)`). Nothing was downloaded whole except DIVA-GIS's
0.9 MB `FRA_rds.zip`, kept as a field sample. "200" in this document means a
binary content-type with a length. An HTML 200 from a JavaScript app is
reported as *not verified*.

Atlas's terms, used in the ranking:

- **street**: every street, with names, and ideally address ranges and
  junction topology. This is TIGER's class.
- **roads**: the major road network, rail and places, drawn. Routing works
  between towns.
- **overlay**: boundaries, rail or roads as history lines over another
  edition's basemap.

## Ranked table

Each rank weighs the class of edition (street > roads > overlay), then
countries × years, then how easy the source is to reach.

| # | Source | Class | Countries | Years with data | Names / ranges / topology | Reachable 2026-11-24 |
|---|---|---|---|---|---|---|
| 1 | Rijkswaterstaat **NWB-Wegen** | street | Netherlands | yearly peildatum 1982–2026; real content ≈1997 on (see notes) | street names, place names, house-number ranges per side, junction ids | listing + DBF range-read |
| 2 | IGN **BD TOPO Histo** | street | France (102 départements + DOM) | 1993–2009, per département | v2 road layer per IGN spec (not sampled) | HEAD 200, 888 MB (1993–96 FXX) |
| 3 | **VMap0** (gis-lab mirror) | roads | world | Ed. 5 (1997); content mostly DCW/ONC, 1960s–80s | road/rail class only, VPF edge–node tables; place names | HEAD 200, 77.7 MB |
| 4 | **CShapes 2.0** | overlay | world | yearly 1886–2019 (Europe from 1816) | country borders and capitals, with valid-from/to dates | HEAD 200, 26.3 MB GeoJSON |
| 5 | IGN **ROUTE 500** (+ GEOFLA) | roads | France | 16 editions 1999–2021; GEOFLA communes 1997–2015 | routable national network, road numbers | HEAD 200, 73 MB (1999) |
| 6 | MLIT **国土数値情報** N05 / N06 / N03 | overlay (rail, expressways, boundaries) | Japan | rail lines and stations 1950–2025 (open/close years); expressways (time series); municipal boundaries 1920, 1950…1985, 1995, 2000, 2005–2023 | line and station names, operators; time attributes | HEAD 200 (N05-22 32 MB; N03 1920 Tokyo 1.9 MB) |
| 7 | **ISCGM Global Map** v1 (GitHub) | roads | 71 national v1.0 releases + v2; Japan/Canada/Australia on national sites | releases dated 2000–2009 (v1), 2011–16 (v2) | road/rail class, transport points, built-up names | GitHub API listing |
| 8 | **DIVA-GIS** country roads / rail | roads | 244 country files | DCW/VMap0 vintage (zip dated 2007) | class only (`RTT_DESCRI`, `MED_DESCRI`) | HEAD 200 |
| 9 | BKG **VG250** + **DLM250** | overlay + roads | Germany | VG250 31 Dec 1997–2025; DLM250 2007–2025 | DLM250 roads with numbers; boundaries with AGS keys | listing |
| 10 | GA **GEODATA TOPO 250K Series 3** | roads | Australia (mainland, no Tasmania) | 2006 | roads with names and classes, rail, places (per GA spec) | HEAD 200, 1.09 GB; robots disallows (below) |
| 11 | IBGE **malhas municipais** | overlay | Brazil | 1872, 1900, 1911, 1920, 1933, 1940, 1950, 1960, 1970, 1980, 1991, 2000, 2001, 2005, 2007, 2010, 2013–2025 | municipality names and codes | listing |
| 12 | Eurostat **GISCO** | overlay | EU/EFTA (countries: world) | countries 2001, 2006; NUTS 2003, 2006; communes 2001, 2004, 2006, 2008; coastline 2006 | unit names and codes | `datasets.json` |
| 13 | **gROADS v1** (Wayback copy) | roads | world, uneven | compiled about 1980–2010 from many national sources | class, some names | Wayback HEAD 200, 65 MB (Americas) |
| 14 | NRCan **NTDB** 1:50k / 1:250k, **VMap1** | roads (50k near street) | Canada | NTDB tiles dated by edition, 1980s–2000s; VMap1 24 libraries | NTDB road classes, names on some | listing; robots disallows `/pub` |
| 15 | **historical-basemaps** (aourednik) | overlay | world | 53 snapshots, 123000 BCE to 2010 (1800, 1815, 1880, 1900, 1914, 1920, 1930, 1938, 1945, 1960, 1994, 2000, 2010…) | polity names | GitHub API listing |
| 16 | CHGIS **V6 time series** | overlay | China | 222 BCE–1911 (prefectures, counties, with dates) | names, with begin/end years | Dataverse API, files unrestricted |
| 17 | UK ReShare **1851 rail lines** (CAMPOP/Lleida) | overlay | Great Britain | 1851 (open); 1861 and 1881 registered | none (lines) | HEAD 200, 352 kB |
| 18 | **Railways of Spain GIS** (CORA, Lleida) | overlay | Spain | 1848–2023 (lines and stations, dated) | station names; electrification, double track | landing page 200 (files not HEADed) |
| 19 | AWMC **geodata**; Itiner-e | overlay | Roman world | antiquity | road names on some | AWMC GitHub listing; Itiner-e site is a JS app |
| 20 | NOAA **GLOBE** 30″ DEM | relief | world | 1999 | n/a | HEAD 200, 322 MB (`all10g.zip`) |

### Year × country coverage (what would be drawable)

`S` street, `R` roads, `O` overlay only, `·` nothing found.

| Region | before 1900 | 1900–1949 | 1950–1979 | 1980–1989 | 1990–1999 | 2000–2007 |
|---|---|---|---|---|---|---|
| Netherlands | O (CShapes) | O | O | R/S retro-filter (NWB, see notes) | S (NWB from ≈1997) | S yearly |
| France | O | O | O | R (VMap0) | S (BD TOPO 1993–) + R (ROUTE 500 1999) | S + R yearly |
| Japan | O (N03 1920 only from 1920) | O (N03 1920, 1950) | O rail 1950– (N05), N03 every 5 yrs | O + R (VMap0) | O + R | O yearly + R (Global Map JP, national site) |
| Germany | O | O | O | R (VMap0) | O VG250 1997– | O + R (DLM250 2007) |
| Australia | O | O | O | R (VMap0) | R (VMap0) | R (TOPO 250K 2006) |
| Brazil | O (1872, 1900) | O (1911–1940) | O (1950–1970) | O 1980 + R (VMap0) | O 1991 | O 2000/01/05/07 + R (Global Map BR) |
| Canada | O | O | O | R (VMap0; NTDB tiles) | R (NTDB) | R (NTDB, VMap1) |
| Great Britain | O (1851 rail) | O | O | R (VMap0) | R | R (GISCO boundaries) |
| Spain | O (rail 1848–) | O (rail) | O (rail) | O + R | O + R | O + R |
| China | O (CHGIS to 1911) | O | O | R (VMap0) | R | R |
| ~70 Global Map countries | O | O | O | R (VMap0) | R | R (Global Map v1, 2000–2009) |
| rest of world | O (CShapes) | O | O | R (VMap0 / DIVA) | R | R (gROADS mix) |

## Sources in detail

### 1. NWB-Wegen (Netherlands): the TIGER of the Netherlands

- **URL:** `https://downloads.rijkswaterstaatdata.nl/nwb-wegen/geogegevens/shapefile/Nederland_totaal/01-01-<YYYY>/Wegvakken/Wegvakken.{shp,dbf,shx,prj}` (also `Hectopunten/`, and a `geopackage/` tree).
- **Years:** one folder for each 1 January from **1982 through 2026** (listing read). The folders were produced in 2020–2023: `Definitie.txt` reads `Aanvraagdatum 24-08-2020`, `Peildatum 01-01-1982`. So each is a retro-filter of the current database by date, not an archived edition.
- **What the early years really are:**
  - The 1982 file has 401,161 segments; 2006 has 891,290.
  - In a 3,146-record sample of 1982, every `WVK_BEGDAT` is 1982, the floor date. The geometry source years (`BRONJAAR`) are 1994–1995.
  - The 2006 sample's begin dates are mostly 1997–1999, and its source years 1992–1996.
  - Reading: the database began in the mid-1990s, and anything already present then was stamped 1982. So 1982–1996 shows the mid-1990s network less its later additions, and roads removed before about 1997 are missing.
  - Treat **≈1997 onward as genuine**. Earlier folders could still serve, honestly labelled, as "roads present at the start of the record".
- **Detail:** every road, municipal streets included (`WEGBEHSRT` G/P/R/W).
  - `STT_NAAM` (street), `WPSNAAM` (place), `GME_NAAM`.
  - House-number ranges per side: `E_HNR_LNKS/RHTS`, `L_HNR_LNKS/RHTS` and `HNRSTRLNKS`. About half the sampled segments have them: 1,703 of 3,146 in 1982 and 1,220 of 3,669 in 2006.
  - `JTE_ID_BEG/END` junction ids give routable topology, and `RIJRICHTNG` gives driving direction.
  - Route numbers.
- **Format/datum:** shapefile, RD New (Amersfoort / Bessel, `.prj` read).
- **Size:** 1982 is 47 MB `.shp` + 365 MB `.dbf`; 2006 has a 694 MB `.dbf`.
- **Licence:** CC0 (Rijkswaterstaat open data, per its product info; the licence text was not read in this survey).
- **robots.txt:** none (404).

### 2. BD TOPO Histo (France)

- **URL:** `https://data.geopf.fr/telechargement/resource/BDTOPOHisto`. Downloads are `…/download/BDTOPOHisto/<name>/<name>.7z`.
- **Years:** 264 resources over 27 catalogue pages. All of metropolitan France (FXX) has files for 1993–1996 (one resource, 888 MB) and for each year 1994–2002. 102 département codes have resources per year: 2002 (6), 2003 (30), 2004 (15), 2005 (68), 2006 (57), 2007 (50), 2008 (23), 2009 (4). Overseas: Martinique 1995 and 2001, Réunion 2002…
- **Coverage note:** the FXX files are probably the départements completed in each production year, not all of France each year. The 2000 file is 334 MB. Confirm before relying on it.
- **Detail:** BD TOPO is 1:10,000-class, with every road, rail, building and place. By IGN's specification the v2 `ROUTE` layer carries street names and address bounds per side. This was not sampled.
- **Format/datum:** shapefile in 7z, Lambert-93 (RGAF09/RGR92 UTM overseas).
- **Licence:** Etalab Licence Ouverte 2.0 (IGN open data since 2021).
- **robots.txt:** none (404 JSON).

### 3. VMap0 (world, 1:1M)

- **URL:** `https://gis-lab.info/data/vmap0/vmap0.7z` (77,685,942 B), or per theme, e.g. `transport.7z` (3,476,231 B) or `eur.7z` (115 MB, per library, VPF). Index page: `https://gis-lab.info/qa/vmap0-eng.html`. gis-lab also documents VMap1 (`/qa/vmap1.html`).
- **Years:** published as Edition 5 in 1997. The content is the Digital Chart of the World (1992), compiled from Operational Navigation Charts drawn mainly in the 1960s–80s. Label any edition built from it by **source currency (≈1975–1990)**, not by 1997.
- **Detail:** roads (class: primary/secondary, median, surface), railroads, trails, boundaries, populated places (names), hydrography, airports.
- **Topology:** VPF edge–node tables. No road names or numbers.
- **Format/datum:** VPF (gis-lab also has a shapefile conversion); WGS84.
- **Licence:** US NGA public domain.
- **robots.txt:** `*` disallows only `/wp-admin/`. A long list of named AI crawlers is disallowed, which a generic User-Agent is not.

### 4. CShapes 2.0 (world borders by year)

- **URL:** `https://icr.ethz.ch/data/cshapes/CShapes-2.0.geojson` (26,344,671 B).
- **Years:** 1886–2019; the Europe variant runs from 1816. Each polygon carries `gwsdate`/`gwedate`.
- **Detail:** independent states and dependent territories, and capitals.
- **Licence:** CC BY-NC-SA 4.0 (page read).
- **robots.txt:** empty `Disallow:`.

### 5. ROUTE 500 and GEOFLA (France)

- **URL:** `https://data.geopf.fr/telechargement/resource/ROUTE500` and `/GEOFLA`.
- **Years:**
  - ROUTE 500: 1999, 2000, 2001, 2003, 2006, 2007, 2010, 2011, 2012, 2015, 2016, 2017, 2018, 2019, 2020, 2021.
  - GEOFLA: every year 1997–2010, 2011–2015.
  - ROUTE 120 returned 404 (not offered).
  - BD CARTO goes back only to 2021 (pages 1, 2, 10, 20, 30 and 37 read).
- **Detail:**
  - ROUTE 500: about 500,000 km of classified roads (autoroutes to departmental), as a routable node–edge network with road numbers, plus rail and the communes.
  - GEOFLA: commune boundaries, names and INSEE codes.
- **Size:** ROUTE 500 1999 is a 73,024,166 B 7z.
- **Licence:** Etalab 2.0.

### 6. 国土数値情報 (Japan, MLIT)

- **URL:** `https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N05-2025.html` (rail time series), `-N06-2025` (expressways), `-N03-2026` (boundaries), `-N02-2025` (rail, current). Files are `https://nlftp.mlit.go.jp/ksj/gml/data/N05/N05-22/N05-22_GML.zip` (32,008,472 B).
- **Years:**
  - **N05** releases 2011–2025. Each release holds every passenger line and station that ran from **1 Jan 1950**, with opening and closing years.
  - **N06**: expressways as a time series, releases 2011–2025.
  - **N03**: administrative boundaries 1920, 1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1995, 2000, 2005–2023, per prefecture.
  - N02: 2005–2025 (state in each year).
  - N04 is road density meshes only (1978, 2002–2004, 2010), not lines.
- **Detail:** line, operator and station names; municipality names and codes.
- **Format/datum:** GML/shapefile in zip, JGD2000/2011.
- **Licence:** per dataset. Most are CC BY 4.0 compatible; some are "non-commercial". The page mentions an optional questionnaire (アンケート) and terms of use (利用規約); no account is needed.
- **robots.txt:** none (404).

### 7. ISCGM Global Map (about 140 countries and regions, 1:1M)

- **URL:** `https://github.com/globalmaps/gm<iso><ver>`; the repository list is `https://raw.githubusercontent.com/globalmaps/projectmanagement/master/REPOS.md` (133 entries) and the dates are in `https://raw.githubusercontent.com/globalmaps/metadata/master/metadata.csv`.
- **Years:** release years in `metadata.csv`:

  | Year | 2000 | 2001 | 2002 | 2003 | 2004 | 2005 | 2006 | 2007 | 2008 | 2009 | 2010 | 2011 | 2012 | 2013 | 2014 | 2015 | 2016 |
  |---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
  | Releases | 6 | 4 | 2 | 6 | 2 | 2 | 6 | 22 | 25 | 2 | 1 | 6 | 14 | 21 | 3 | 3 | 17 |

  71 v1.0 releases. Some were built from Landsat ETM+ and VMap0 rather than national maps.
- **Coverage:** Africa, Asia, Latin America, Eastern Europe. Japan is on GSI, Canada on GeoGratis, and Australia is GA catalogue 48006, whose CloudFront zip returned 403.
- **Detail** (Thailand repository listed): `roadl`, `railrdl`, `transtrl`, `aerofacp`, `builtupa/p` (names), `polbnda/l`, `coastl`, `inwatera`, `watrcrsl`, and rasters. `roadl` has 2,697 records with fields `rtt`, `med`, `rst`, `rsu`, `exs`, `acc`, `soc`, `edg_id`: class only, no names.
- **Licence:** each country's own. Thailand's README reads "non-commercial use: attribution; commercial use: not usable".

### 8. DIVA-GIS country files

- **URL:** `https://geodata.ucdavis.edu/diva/rds/<ISO3>_rds.zip` and `/rrd/<ISO3>_rrd.zip`; listings give 244 and 244. The old `biogeo.ucdavis.edu` host times out.
- **Detail:** France roads has 5,506 segments with fields `MED_DESCRI`, `RTT_DESCRI`, `F_CODE_DES`, `ISO`. These are VMap0 attributes, so it is VMap0 cut per country, with the zip dated 2007-02-14. It adds convenience, not data.

### 9. BKG VG250 / DLM250 (Germany)

- **URL:** `https://daten.gdz.bkg.bund.de/produkte/vg/vg250_ebenen_1231/<YYYY>/` (1997–2025; 1997 is about 40 MB per projection) and `https://daten.gdz.bkg.bund.de/produkte/dlm/dlm250/<YYYY>/` (2007–2025; 2007 is 232–241 MB).
- **VG-Hist:** `produkte/vg/vg-hist/2026/` holds `…jahresscheiben.zip` (136–143 MB) and `…zeitscheiben.zip` (about 600 MB). Its documentation calls it a reunification-era edition. The first year was not confirmed.
- **Licence:** dl-de/by-2-0.
- **robots.txt:** none.

### 10. GEODATA TOPO 250K Series 3 (Australia)

- **URL:** `https://d28rz98at9flks.cloudfront.net/64058/64058.zip` (1,094,062,052 B, shapefile). The eCat record is `a05f7892-ecbd-7506-e044-00144fdd4fa6`. Released 26 June 2006, GDA94.
- **robots.txt:** the CloudFront host's robots.txt disallows `/` for every agent. Its download links are made for a person to click, so a build would take the file by hand. Series 1 (about 1994) and Series 2 (2003) were not found online.
- **Licence:** CC BY 4.0 (GA default; not confirmed for this record).

### 11–20 (shorter)

- **IBGE (Brazil):**
  - Sources:
    - `https://geoftp.ibge.gov.br/organizacao_do_territorio/estrutura_territorial/evolucao_da_divisao_territorial_do_brasil/evolucao_da_divisao_territorial_do_brasil_1872_2010/municipios_1872_1991/divisao_territorial_1872_1991/<year>/`
    - `…/malhas_territoriais/malhas_municipais/municipio_<year>/<uf>/`
  - Licence: open (the page says "Todos os arquivos aqui disponíveis são públicos").
  - BC250 runs only from 2013 and BCIM from 2010, so there are no older national roads.
- **GISCO:** `https://gisco-services.ec.europa.eu/distribution/v2/{countries,nuts,communes,coas}/datasets.json`. Licence: Eurostat's (free with attribution; EuroGeographics for administrative units).
- **gROADS v1:**
  - The live SEDAC site timed out and needs an Earthdata login.
  - Wayback CDX lists `groads-v1-{africa,americas,asia,europe,…}-{shp,gdb}.zip` captured 2014-05-10. Example: `https://web.archive.org/web/20140510094012id_/http://sedac.ciesin.columbia.edu/downloads/data/groads/groads-global-roads-open-access-v1/groads-v1-americas-shp.zip` (65 MB, HEAD 200).
  - Mixed vintages (DCW gap-filled with national data) give it no single date.
  - Licence: CC BY 4.0.
- **NRCan (Canada):**
  - `https://ftp.maps.canada.ca/pub/nrcan_rncan/vector/ntdb_bndt/{50k,250k}_shp_{en,fr}/`. The tile listing timed out after 110 s, so the per-tile edition dates are unverified.
  - `…/vector/vmap1/shp/vmap1_lib_NNN_shp.zip`: 24 libraries of 32–184 MB.
  - `…/geobase_nrn_rrn/<prov>/` holds the current NRN only (2019 files).
  - **robots.txt disallows `/pub`**: listings were read once for this survey, and a build would fetch by hand from open.canada.ca. Licence: OGL-Canada.
- **historical-basemaps:** `https://github.com/aourednik/historical-basemaps` (`geojson/world_<year>.geojson`). The licence is GPL-3.0 according to the repository, not re-read here.
- **CHGIS V6:**
  - Harvard Dataverse `doi:10.7910/DVN/I0Q7SM` (prefecture polygons, `v6_time_pref_pgn_utf_wgs84.zip` 31 MB, `restricted: false`), `…/WW1PD6`, `…/Q9VOF5`.
  - Its terms say "communicate with the contact before use". The browser download may show a guestbook; the API needs no login.
  - Harvard also holds "DCW Datasets for China" (`doi:10.7910/DVN/25413`).
- **UK rail:** `https://reshare.ukdataservice.ac.uk/852991/1/1851EnglandWalesandScotlandraillines.zip` (351,661 B, "Anyone (open access data)"). 1861 (852992) and 1881 stations (852996) are "safeguarded", which means a registered login.
- **Spain rail:** `https://doi.org/10.34810/data917` redirects to `dataverse.csuc.cat`. CC BY 4.0 per B2FIND. The Dataverse API JSON did not parse, so the files were not listed.
- **AWMC:** `https://github.com/AWMC/geodata` holds `Cultural Shapefiles Apr 2024.zip` (Roman roads, aqueducts…), CC BY 4.0. Itiner-e (`https://itiner-e.org/`) is a JavaScript app; derived Zenodo records (CC BY 4.0) exist. The Zenodo API was queried once before its robots.txt (which disallows `/api`) was read; that should not be repeated.
- **GLOBE:** `https://www.ngdc.noaa.gov/mgg/topo/DATATILES/elev/all10g.zip`, public domain, relief only.
- **Natural Earth:** the GitHub tags run v3.3.0…v5.1.0, and v1 dates from 2009. The content is ≈2009 and generalised, so it adds no pre-2007 years.

## Recommended first phase

Five sources give every country at least one year and add whole series
where the data is richest:

1. **CShapes 2.0**: national borders for every country, every year
   1886–2019, from one 26 MB file. Every non-US edition gets correct
   borders for its year from day one.
2. **VMap0**: one world "c. 1980s" roads/rail/places edition, from one 78 MB
   file (DIVA-GIS is the same data cut per country; skip it). Label it by
   source currency.
3. **NWB-Wegen**: the Netherlands as a true street edition with names,
   address ranges and routing, every year ≈1997–2026. The pre-1997 folders
   are optional and labelled as retro-filtered. It is Atlas's existing
   TIGER pipeline in another country.
4. **ROUTE 500 + GEOFLA**: France's routable national network, 1999–2021,
   with communes 1997–2015. BD TOPO Histo (street level, 1993–2009 by
   département) is the follow-up once a département-by-year mosaic is
   designed.
5. **MLIT N05 + N06 + N03**: Japan's railways 1950–2025, expressways and
   municipal boundaries from 1920, as overlays on the VMap0 basemap.

Second phase: BKG VG250/DLM250 (Germany 1997–/2007–), IBGE boundaries (Brazil
1872–), Global Map v1 (about 70 countries, 2000–2009), GISCO 2001/2006,
GEODATA TOPO 250K 2006 (fetched by hand), and gROADS from the Wayback copy.

## Looked for, not found, or gated

| Wanted | Result |
|---|---|
| DCW original (Penn State server) | Gone. The Wayback has its pages from 1999–2006, not the data. VMap0 and DIVA carry its content. |
| OS Meridian 2, Strategi, old Boundary-Line (UK) | Withdrawn: Meridian 2 in March 2017 and Strategi's last update January 2016 (removed from Data Hub December 2022). Old releases are only on Digimap (login). Wayback CDX for `opendatadownload/` shows page assets, not zips; the deeper CDX query timed out. |
| OS Address-Point, OSCAR (old) | Commercial; no open copies found. |
| CAMPOP time-dynamic rail 1807–1994, turnpikes 1695–1896, waterways 1600–1948, Ogilby roads 1675 | The project pages describe them but offer no download links. Only ReShare snapshots exist, mostly "safeguarded" (login). 1851 lines is open. |
| StatCan Road Network File 2006 (archived), 2001 skeletal RNF | The catalogue pages are behind a Cloudflare JavaScript challenge for scripted clients. A browser may pass; unverified. |
| Canadian Street Network Files 1991/1996 | Not found as open downloads; university portals (ODESI, Scholars GeoPortal) need a login. |
| NRN historical editions | Only the current (2019) files are on the FTP. |
| GEODATA TOPO 250K Series 1/2, GEODATA TOPO 2.5M | Not found online. Global Map Australia (48006) returned 403. |
| EuroGlobalMap older releases | The geopf.fr `EGM` resource holds only 2022-01-31. mapsforeurope.org is a JavaScript shell (not verified). |
| INEGI (Mexico) Marco Geoestadístico 1995/2000/2005, Red de Carreteras 2000 | The site is a JavaScript app; a guessed product zip returned an HTML soft 404. Mexico is covered by Global Map (`gmmx10`) and VMap0 only. |
| DARMC (Roman Empire) | 403 to scripted requests. |
| Euratlas | Paid shop. |
| HGIS Germany | Host timed out. |
| UN SALB | The data page lists per-country "Historic Table" and "Download" entries (mostly Africa); the files were not HEADed. |
| Japan GSI 数値地図 / 基盤地図情報 | The fundamental geospatial data needs a login; older numeric maps were on paid CD-ROMs. |
| LINZ (New Zealand) | Downloads need an account (only the home page was HEADed). |

### Not probed (no request sent)

Nordic national mapping agencies, EuroRegionalMap, GTOPO30 (USGS
EarthExplorer needs a login; GLOBE substitutes), Great Britain Historical
GIS (UK Data Service), the Canadian Century Research Infrastructure, Dutch
postcode/street tables, and the ESRI Data & Maps 2004/2007 entries on
Harvard Dataverse (seen in a search result, not opened).

## robots.txt by host (2026-11-24)

| Host | `User-agent: *` | Effect |
|---|---|---|
| gis-lab.info | `/wp-admin/` | allowed |
| icr.ethz.ch, gisco-services.ec.europa.eu, dataverse.harvard.edu | nothing / empty | allowed |
| www.ngdc.noaa.gov | `/cgi-bin`, `/dmsp/*`, `/geomag/*`… | `/mgg/topo/` allowed |
| reshare.ukdataservice.ac.uk | `/cgi/` | allowed |
| geodata.ucdavis.edu, nlftp.mlit.go.jp, geoftp.ibge.gov.br, downloads.rijkswaterstaatdata.nl, data.geopf.fr, daten.gdz.bkg.bund.de, raw.githubusercontent.com, web.archive.org | 404 (none) | allowed |
| **ftp.maps.canada.ca** | `/pub` | **disallowed**: fetch by hand |
| **d28rz98at9flks.cloudfront.net** (GA) | `/` | **disallowed**: fetch by hand |
| **zenodo.org** | `/api`, `/search`… | API disallowed; record pages are fine |
