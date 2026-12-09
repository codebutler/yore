# Atlas World: digital map data outside the US before OpenStreetMap

**Issues:** #2509, #2520, #2521, #2522, #2549, #2550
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
| 3 | **VMap0** (gis-lab mirror) | roads | world | mixed DCW/ONC chart currency; Soviet-era names | road/rail class only, VPF edge–node tables; place names | four world archives verified |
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

- **World source:** GIS-Lab distributes four WGS84 shapefile archives converted from VPF. The 77,685,942-byte `vmap0.7z` covers Russia. The world builder pins `eur.7z`, `noa.7z`, `sas.7z` and `soa.7z` by SHA-256. [GIS-Lab inventory](https://gis-lab.info/qa/vmap0-eng.html).
- **Currency:** The continental files have mixed chart dates. In their data-quality tables the nonzero compilation years span 1946–1995, revision years 1967–1998, and print years 1976–1996. The mirror's shapefiles are dated 2002. Ustinov at Izhevsk dates that local name to 1984–87.
- **Transport:** Roads distinguish primary, secondary and unknown route type, median, positional accuracy and existence. The conversion retains tile/edge identifiers. It supplies neither road names nor numbers. Railways have a separate line layer.
- **Licence:** GIS-Lab identifies the transport and population data as public domain. Its exceptions for boundaries and the reference library are outside this build.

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
2. **VMap0**: one world "c. 1980s" roads/rail/places edition, from the four continental
   libraries (DIVA-GIS is the same data cut per country; skip it). Label it by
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
| StatCan Road Network File 2006 (archived), 2001 skeletal RNF | Behind a Cloudflare challenge. See "Canada and Mexico" below: 2005–2007 are on the manual list, and 2017 Wayback copies exist. |
| Canadian Street Network Files 1991/1996 | Not found as open downloads; university portals (ODESI, Scholars GeoPortal) need a login. |
| NRN historical editions | Only the current files are on the FTP; no edition before 2012 was found (see "Canada and Mexico"). |
| GEODATA TOPO 250K Series 1/2, GEODATA TOPO 2.5M | Not found online. Global Map Australia (48006) returned 403. |
| EuroGlobalMap older releases | The geopf.fr `EGM` resource holds only 2022-01-31. mapsforeurope.org is a JavaScript shell (not verified). |
| INEGI (Mexico) Marco Geoestadístico 1995/2000/2005, Red de Carreteras 2000 | Found through INEGI's product API: see "Canada and Mexico" below. |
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

## Before and after the Soviet Union

This is a follow-up survey. The rules and the probe date are the same
(2026-11-24). It asks four questions:

1. Which open road data covers the former Eastern Bloc before and after
   1991?
2. What does VMap0 actually name its places?
3. Which source dates the renames, so that Atlas can show Leningrad in 1985
   and Saint Petersburg in 1995?
4. Where is that dated source reachable without breaking a rule?

### 1. Global Map in the former Eastern Bloc

The sources are `REPOS.md` and `metadata.csv` in `globalmaps/*`, plus a
GitHub contents listing of each repository. Global Map's Europe entry for
the EU states is EuroGlobalMap (`gmeu80`, "at the eurogeographics site").
No national Global Map exists for any EU member.

**Releases.** All are on GitHub and listable today (2026-11-24). "v1
layers" is the set of shapefiles in the v1.0 repository.

| Country | Global Map release(s) | v1 layers |
|---|---|---|
| Kazakhstan | `gmkz10` v1.0, 2003-07-12 | roadl, railrdl, transtrl, builtupa/p, polbnda/l, inwatera, watrcrsl, aerofacp, miscl, plus elevation, land cover, land use and vegetation rasters |
| Kyrgyzstan | `gmkg10` v1.0, 2003-07-12; `gmkg20` v2.0, 2016-02-08 | roadl, railrdl, transtrl, builtupa/p, mispopp, polbnda/l, inwatera, watrcrsl, plus rasters. Built from national paper topographic maps, supplemented by VMap0 |
| Georgia | `gmge10` v1.0, 2008-01-18; `gmge20` v2.1, 2013-02-15 | roadl, railrdl, transtrl, builtupa/p, polbnda/l, coastl, inwatera, watrcrsl, aquecanl, aerofacp, el256, lc |
| Azerbaijan | `gmaz10` v1.0, 2008-10-20; `gmaz20` v2.1, 2012-10-05 | roadl, railrdl, traill, transtrl, rryardp, builtupa/p, mispopp, polbnda/l, coastl, inwatera, watercrsl, aquecanl, aerofacp, misc |
| Latvia | `gmlv10` v1.0, 2006-08-22; `gmlv20` v2.0, 2012-11-22 | roadl, railrdl, polbnda/l, coastl, inwatera, watrcrsl, aerofacp, plus rasters. 1:500k accuracy, generalised from a 1:200k digital map |
| Moldova | `gmmd10` v1.0, 2008-06-03 | roadl, railrdl, builtupa/p, polbnda/l, watrcrsl, aerofacp |
| Bulgaria | `gmbg10` v1.0, 2009-12-25. `gmbg20` 2010 is a raster ("bil only") | roadl, railrdl, builtupa/p, mispopp, polbnda/l, coastl. From 1:50k topographic source |
| Romania | `gmro10` v1.0, 2008-02-18; `gmro20` v2.0, 2013-02-09 | roadl, railrdl, transtrl, builtupa/p, polbnda/l, coastl, inwatera, watrcrsl, aquecanl, aerofacp. From a 1:500k national dataset |
| North Macedonia | `gmmk10` v1.0, 2006-03-08; `gmmk20` v2.0, 2011-11-01 | roadl, railrdl, builtupa/p, mispopp, miscp, polbnda/l, inwatera, watrcrsl, aerofacp, plus rasters |
| Serbia | `gmrs20` v2.0, 2013-05-07 (no v1) | v2: roadl, raill, rstatp, builtupa/p, polbnda/l, inwatera, riverl, airp, misc, el, lc |
| Kosovo | `gmxk20` v2.0, 2011-08-19 (no v1) | v2: roadl, raill, rstatp, builtupa/p, polbnda/l, inwatera, riverl, airp, miscp |
| Albania | `gmal20` v2.0, 2016-07-14, listed in `metadata.csv` | repository returns 404 on GitHub (not found) |

**No Global Map release** was found for:

- Russia, Ukraine, Belarus, Estonia, Lithuania, Armenia, Uzbekistan,
  Turkmenistan and Tajikistan;
- Poland, Germany (East or reunified), Czechia, Slovakia and Hungary;
- Croatia, Slovenia, Bosnia and Herzegovina, and Montenegro.

**Sample.** Twelve road layers were range-read: 200–300 kB of each
`roadl.dbf` / `roadl_<iso3>.dbf` through `raw.githubusercontent.com`. All
are real road networks:

| Repository | Segments | Repository | Segments |
|---|---:|---|---:|
| gmkz10 | 4,272 | gmmd10 | 316 |
| gmro10 | 5,658 | gmbg10 | 246 |
| gmlv10 | 4,845 | gmro20 | 4,827 |
| gmaz10 | 3,829 | gmrs20 | 1,683 |
| gmge10 | 1,918 | gmge20 | 1,066 |
| gmkg10 | 1,731 | | |

- **They carry no road names or route numbers.** The fields are the
  VMap-style class codes `f_code`, `acc`, `exs`, `med`, `rst`, `rsu`,
  `rtt`, `soc`, `loc`, `edg_id`, with `rtt` 14/15 for primary/secondary
  and 999 for unknown.
- **Names are on the places.** `builtupa`/`builtupp` carry `nam`.
- **Kazakhstan's 2003 release still uses Soviet names.** Its built-up
  areas read `TSELINOGRAD`, `ALMA-ATA`, `SEMIPALATINSK`, `UST-KAMENOGORSK`,
  `KOKCHETAV`, `CHIMKENT`, `DZHAMBUL`, `AKTYUBINSK`, `URAL'SK`, and points
  read `KRASNOARMEISK`.
  - Akmola had been renamed in 1992, and became the capital Astana in 1998.
  - So a 2003 release date does not mean 2003 names; the content looks
    VMap0-derived.
- **Georgia, Azerbaijan and Moldova use post-Soviet forms.** Georgia 2008
  reads TBILISI and BATUMI; Azerbaijan 2008 BAKU and GANJA (not Kirovabad);
  Moldova 2008 Chisinau, Balti, Tighina and Bender.

### 2. Other open road data for these countries from 2007 or earlier

| Country | Post-1991 road source, 2007 or earlier, open | Notes |
|---|---|---|
| Russia | VMap0 (1997 edition, pre-1991 content). **VMap1** public libraries cover Siberia, the Urals, the Arctic and the Far East: gis-lab mirror, 56 libraries, e.g. `v1001.7z` 26 MB; Pulkovo-1942 copies for Russia | VMap1 is 1:250k. It does not cover European Russia (see the extent list below) |
| Kazakhstan, Uzbekistan, Turkmenistan, Tajikistan, Kyrgyzstan | Global Map KZ/KG (2003); **VMap1** public libraries over 36–54°N, 45–80°E | the only 1:250k open data found |
| Ukraine, Belarus, Moldova, the Caucasus | VMap0; Global Map MD/GE/AZ (2008) | nothing national found |
| Estonia, Lithuania | VMap0; GISCO boundaries (communes 2001, 2004, 2006; NUTS 2003, 2006) | no open archived national roads found |
| Latvia | Global Map LV v1 (2006) | |
| Poland, Czechia, Slovakia, Hungary, Slovenia | VMap0; GISCO boundaries 2001/2006 | ArcČR 500 v2.0 (2003, ARCDATA PRAHA, 1996 base) is a licensed product, not free. GUGiK has no open archive |
| Germany (ex-GDR) | BKG VG250 (31 Dec 1997 onward); VG-Hist (reunification-era boundaries with the GDR); DLM250 2007 | DLM250 is the first open national roads, in 2007 |
| Romania, Bulgaria, North Macedonia | Global Map v1 (2006–2009) | |
| Serbia, Kosovo, Albania | VMap0 only (Global Map is v2, 2011–2016) | |
| Croatia, Bosnia and Herzegovina, Montenegro | VMap0 only | |
| Every country | **gROADS v1** (Wayback copies of `groads-v1-europe/asia-*.zip`, 2014 capture), a compilation that is VMap0-based in most of this region; **CShapes 2.0** state borders by year (USSR, Yugoslavia and Czechoslovakia dissolutions dated) | |

Sources ruled out for this region:

- **Natural Earth** begins in 2009.
- **EuroGlobalMap** is open only in recent releases. The geopf.fr `EGM`
  resource is 2022-01-31 only.
- **VMap1** coverage was read from gis-lab's `vmap1-avail-bounds.zip`
  (10 kB; 56 libraries, record extents). The Eastern Europe and Russia
  tiles that exist are all east of 45°E. There is nothing open over
  Ukraine, Belarus, the Baltics or Central Europe.

### 3. What VMap0 holds: Soviet names

- **The file read.** gis-lab's `population.7z` (917,356 B, the one small
  file read whole) is VMap0's populated places clipped to Russia. It
  covers longitude −179 to 178 and latitude 41.7–69.6, with 6,783
  built-up areas (`NAM`) and 14,816 settlement points (all unnamed).
- **The built-up area names are Soviet.**
  - Cities: `LENINGRAD`, `SVERDLOVSK`, `KUYBYSHEV`, `GORKIY`, `KALININ`,
    `ZAGORSK` and `ORDZHONIKIDZE`.
  - None of the 1991–93 replacements appear: no Sankt-Peterburg,
    Yekaterinburg, Nizhniy Novgorod, Tver, Sergiyev Posad or Vladikavkaz.
  - **`USTINOV`** appears. That is Izhevsk's name only from 1984 to 1987,
    which dates the source to the mid-1980s.
  - `SAMARA` and `TOLYATTI` also appear. "Samara" may be a different
    settlement from Kuybyshev; this was not checked.
- **Continental libraries checked for #2516.** The Europe library has `MOSKVA`, `LENINGRAD`, `SVERDLOVSK` in the Urals, and `DNEPROPETROVSK` on the Dnipro. The southern Asia library has `FRUNZE` near 74.6°E, 42.9°N. There are other places named Frunze and Sverdlovsk, so these checks use the geometry as well as the name.
- **Atlas label:** World c. 1980s. Place-name evidence dates individual Soviet labels. The world backdrop uses Atlas's existing borders.

### 4. A dated source for renamed places

| Candidate | Dates on names? | Reachable under the rules | Sample |
|---|---|---|---|
| **Wikidata** P1448 (official name) with P580/P582 qualifiers | yes, to the day | `dumps.wikimedia.org` is allowed (no `*` disallows). `query.wikidata.org` disallows `/sparql`, and `www.wikidata.org` disallows `/w/` and `/api/`, so **only the dump**: `latest-all.json.gz`, 157,184,992,349 B, HEAD 200 | see below |
| GeoNames `alternateNamesV2` | yes: `isHistoric`, `from`, `to` columns (from `readme.txt`) | **robots.txt disallows `/` for all agents.** The readme was fetched in the same command that fetched robots.txt; nothing further was requested. Per-country `alternatenames/RU.zip` (12.6 MB) and `UA.zip` (2.4 MB) exist (HEAD only), so a person could download them by hand | not sampled (robots) |
| World Historical Gazetteer | legacy `/api/db/?name=Leningrad` answered 4 records with **no** `when` on names. The endpoint is deprecated; its replacement needs an API token (login) | gated | 0 dated in 4 |
| Pleiades | name attestations by period (classical antiquity) | dumps at `atlantides.org/downloads/pleiades/dumps/` (allowed); site pages `/names/`, `/features/` disallowed | not relevant after AD 640 |

**Wikidata sample.**

- **What was read.** The first 50,000,000 bytes of `latest-all.json.gz`
  (an HTTP range; it decompresses to 345 MB). That is 6,794 entities, of
  which 2,753 have coordinates (P625).
- **Counts:**
  - 1,521 have an official name (P1448).
  - 104 have a P1448 with a start or end date.
  - **94 have a dated former name** (a P1448 with an end date): 3.4% of
    the located entities in the sample.
- **The sample is biased** towards well-known items, since the dump's
  first chunk holds low Q-ids, so the real rate across all villages is
  lower.
- **Records in the sample (selected):**
  - Nizhny Novgorod: Нижний Новгород to 1932-10-06, Горький 1932-10-07 to
    1990-10-21, Нижний Новгород from 1990-10-22. It is in ru, be, uk and
    hu.
  - Novosibirsk: Александровский 1894, Ново-Николаевский 1895, Ново-Николаевск 1903-12-28, Новосибирск 1926-02-12.
  - Stavropol: Ворошиловск 1935–1943.
  - Ulan-Ude: Верхнеудинск to 1934-07-26.
  - Komi Republic: Коми АССР, Коми ССР, Республика Коми 1993-01-12.
  - Kaliningrad Oblast: Кёнигсбергская область 1946-04-07 to 1946-07-03.
  - Also Helsinki, Oslo/Christiania, Kinshasa/Léopoldville and Uttaranchal.
- **Not in the sample.** Saint Petersburg (Q656) falls later in the dump,
  so the 1991 Leningrad date was not read here.

**Recommendation.**

- **Primary: Wikidata's P1448 history from the JSON dump.** Its dates go
  to the day, and it names countries and regions as well as cities. A
  build would stream the 157 GB dump once, keep only items with
  coordinates and a dated P1448, and write a small `renames` table keyed
  by the Wikidata id and by coordinates. VMap0's and Global Map's
  settlement names join to it by name and location.
- **Secondary: GeoNames historic names**, downloaded by a person (robots
  forbids automated fetches). It covers more villages but has weaker date
  coverage. Both sets of counts are to be measured in the build, not
  assumed.

**robots.txt additions (2026-11-24):**

| Host | `User-agent: *` rules |
|---|---|
| download.geonames.org | `/` |
| query.wikidata.org | `/sparql`, `/bigdata` |
| www.wikidata.org | `/w/`, `/api/`, `/wiki/Special:` and others |
| dumps.wikimedia.org | none |
| whgazetteer.org | none |
| pleiades.stoa.org | `/names/`, `/features/`, `/browse_names` and others |
| atlantides.org | none |

## Canada and Mexico

A follow-up survey with the same rules, probed on 2026-11-24. The first
pass found little for these two countries; this one lists what each
national agency actually published up to 2007. Every file that a person
must fetch by hand (robots-forbidden, challenged or gated) is on the
manual-download checklist,
[`2026-11-24-atlas-manual-downloads.md`](2026-11-24-atlas-manual-downloads.md).
That checklist is generated from `atlas-manual-downloads.json`, and
`bun scripts/atlas/manual-downloads-check.ts` reports what is in place on the
NAS.

**How it was measured.**

- Canada:
  - the open.canada.ca CKAN API (`package_search`, `package_show`);
  - the Wayback CDX index and `id_` HEADs for files and listings on hosts
    that refuse scripts. Wayback sizes are exact only from a HEAD's
    `Content-Length`; a CDX `length` is the WARC record and is quoted as
    approximate.
- Mexico:
  - INEGI's own product API, which its JavaScript pages call:
    `POST https://www.inegi.org.mx/app/api/productos/interna_v2/componente/mapas/lista/resultados/`
    and `…/mapas/total/`, with a JSON body whose `busc` field is the search
    text. It was found by driving the Topografía page once with
    agent-browser;
  - ranged GETs of INEGI zips (a HEAD returns an HTML page; a GET returns
    the zip);
  - three whole samples (Aguascalientes, 1.2–4.9 MB each) and one 1:50k
    sheet (Guadalajara Oeste, 6.5 MB), opened to read their layers and DBF
    fields.

### Ranked table

| # | Source | Class | Years ≤ 2007 | Detail (measured) | Format / datum | Size | Reachable |
|---|---|---|---|---|---|---|---|
| 1 | StatCan **Road Network File** (RNF) | street | 2005, 2006, 2007 (yearly to 2015 after) | every street; names, types, directions, address ranges per side; 2006 also as the Road Network and Geographic Attribute File, with each side's census areas | shapefile (ArcGIS), GML, MapInfo; NAD83 | 2005 242.5 MB, 2006 209.1 MB, 2007 204.3 MB (Canada, English) | **Cloudflare challenge** (403, `cf-mitigated: challenge`) on every `www12.statcan.gc.ca` page and file; 2017 Wayback copies exist (below) |
| 2 | INEGI **Conjunto de datos vectoriales de información topográfica 1:50 000, serie II** | street-ish | 2,328 sheets, editions 1991–2007 (1995–2004 most); later editions to 2021 | `calle50_l`: every urban street as a centreline with a class (`CALLE DE PRIMER/SEGUNDO ORDEN`), **no names** (0 of 33,574 in Guadalajara Oeste); `carretera50_l`: road numbers, surface, lanes, federal/state; `camino`, rail, built-up areas, places, toponyms | shapefile per sheet, UTM, ITRF92 | ≈ 12 GB (≤ 2007) | direct (`/contenidos/productos/…`, allowed) |
| 3 | StatCan **2001 Census RNF** and **Skeletal RNF** | street (RNF) / roads (SRNF) | 2001 | RNF per the reference guide (92F0157G): streets with names and address ranges. SRNF: selected streets with names, no ranges, four levels | ArcInfo `.e00`, MapInfo | not known | challenged page; no Wayback copy of the files |
| 4 | INEGI **Cartografía censal urbana 2000**, **Cartografía geoestadística urbana 2004 / 2005** | street-ish (cities) | 2000, 2004 (32 states), 2005 | the 4,028 (2000) and 4,201 (2005) urban localities. Blocks (manzanas) and AGEB polygons with keys. Street names are **text labels**, not attributes: 2005 has a `t` layer of placed labels (6,872 in Aguascalientes city, e.g. `ANTONIO OROZCO`, with angle and size) and an unattributed line layer; 2000 has them only in per-locality DXF | shapefile (+DXF in 2000); NAD27 (2000), ITRF92 (2004–05) | 2000: 2,475 municipal zips, 1.7 GB; 2004: 520 MB; 2005: 2,453 zips, 1.9 GB | direct |
| 5 | INEGI **Conjunto de datos vectoriales de información topográfica 1:250 000** | roads | 2004 (32 state files) | `carretera` (number, surface, lanes, jurisdiction), `calle` with **names** in big towns (102 in Aguascalientes, e.g. `AV. SAN LORENZO`), `camino`, rail, localities with population, toponyms | shapefile, LCC, ITRF92 | 479 MB | direct |
| 6 | NRCan **National Topographic Data Base** (NTDB) 1:250k / 1:50k | roads (50k near street) | per-tile editions, 1980s–2000s | road classes, some names, rail, built-up areas | shapefile, NAD83 | 1,243 / 11,525 tiles; size unknown | **robots disallows `/pub`** on `ftp.maps.canada.ca` and `ftp.geogratis.gc.ca` |
| 7 | NRCan **CanVec 1:50k archive 2013-05-15** | roads | tiles dated 1944–2013 | NTDB's successor, frozen; tile source dates carried | GML, shapefile | unknown | robots disallows `/pub` |
| 8 | INEGI **serie topográfica 1:1 000 000** | roads | 2000 | `carretera` 8 MB, `vía férrea`, `localidad urbana`, toponyms (22 layers) | shapefile, ITRF92 | 101 MB | direct |
| 9 | **Historical Canadian Railroads** (U of T / GEORIA, Borealis) | overlay | lines with dates of activity, 1836 on | rail lines, change points, transactions | shapefile | 1.0 MB | robots on `borealisdata.ca` allows only dataset pages: by hand |
| 10 | INEGI **Marco Geoestadístico municipal** | overlay | 1995, 2000, 2005, 2007 | state, municipal and urban-locality boundaries (`mge`, `mgm`, `mgau`); no streets | shapefile | 35, 35, 63, 136 MB | direct |
| 11 | **Global Map Mexico 1.0** (`gmmx10`) | roads | released 2003-07-12 | `roadl` 19,117 segments, class only (VMap attributes `rtt`, `med`, `rst`, `rsu`), rail, built-up areas with names | shapefile, WGS84 | ≈ 140 MB of files | GitHub |
| 12 | StatCan census **street files 1991, 1996** | street (cities) | 1991, 1996 | not inspected | — | — | institution-only portals |

Not period sources, recorded so they are not looked for again:

- **NRN** (National Road Network, GeoBase): the earliest edition found is
  what the 2018 release notes list: validity dates 2012–2017. Older
  editions existed (Prince Edward Island is at edition 17), but the
  2004–2007 GeoBase pages archived by the Wayback hold specifications, not
  data, and no older NRN file is archived anywhere found.
- **Atlas of Canada 1:1M**: published 2014 with 2017 metadata. Its roads
  are a generalised modern layer. The 1985 1:7.5M "Canada" map is a raster
  (JPG/PDF), as are the 4th–6th edition atlas plates (e.g. "Road Network,
  2006", plate 6338).
- **INEGI Red Nacional de Caminos**: 12 editions, 2014–2025 (152 MB in 2014,
  910 MB GeoPackage in 2025). It starts in 2014.
- **INEGI 1:50k serie I** (1970–1992): 2,119 sheets, PDF scans only. There
  are no vectors.
- **Global Map Canada**. The archived GeoGratis product is v2.2, published 1 February 2013 under Open Government Licence – Canada. Its transportation file is `gm_can_trans.zip`. The ISCGM catalogue records only `gmca22`. The final inventory lists a 2007 first release with v2 vector layers. The 2007 v1 road files and their terms remain unverified. [GeoGratis product](https://web.archive.org/web/20160313134425/http://geogratis.gc.ca/api/en/nrcan-rncan/ess-sst/28a7cfa1-b995-5a3c-b850-a6df2a6403b5) · [ISCGM release table](https://www.gsi.go.jp/common/000186728.pdf#page=2)

### Canada: the details

- **RNF file names:**
  - Canada files are
    `https://www12.statcan.gc.ca/census-recensement/2011/geo/RNF-FRR/files-fichiers/grnf000r<YY>a_e.zip`
    (`a` ArcGIS shapefile, `g` GML, `m` MapInfo; `_f` French).
  - Province files use the province code in place of `000`, e.g. `grnf035r05a_e.zip`
    for Ontario 2005.
  - The 2006 attribute file is `grgf000r06a_e.zip`.
- **Catalogue:** open.canada.ca lists every edition, 2005 and 2007–2010 per
  province and for Canada (`Road Network File - 2005 - Canada`,
  `0bf53138-…`).
- **Sizes:**
  - CKAN gives 254,323,291 B for 2005. A HEAD of the Wayback copy returns
    exactly that.
  - 2006 is 219,260,850 B (`Last-Modified` 2006-09-28), the 2006 attribute
    file 229,275,119 B, and 2007 214,246,348 B. These are HEADs of the 2017
    Wayback copies.
- **The challenge, and what the owner must decide:**
  - Every StatCan URL, HTML included, returns the Cloudflare challenge to a
    scripted client. It was not attempted.
  - The Internet Archive captured the 2005–2011 RNF zips in July 2017, and
    `web.archive.org` serves them to scripts with no challenge. Whether a
    build may take the archived copies is a ruling for the owner, so the
    checklist gives both URLs.
- **RNF 2001:** the archived form page
  (`index-2011-eng.cfm?year=01`) offers the 2001 Census Road Network File
  and the Skeletal RNF, each as ArcInfo or MapInfo (form values
  `rnf000r01a`, `srn000r01a`). No capture of the files exists, so their
  names and sizes are unknown.
- **Mirrors:** Laval's census portal (`ivt.bibl.ulaval.ca`) did not answer.
  The Saskatchewan data library mirror (`datalib.usask.ca`) is a
  maintenance page whose robots.txt disallows everything.
- **NTDB and CanVec:**
  - The tile counts come from the archived index KMLs
    (`archive_BNDT_250k_index.kml`: 1,243 placemarks;
    `archive_BNDT_index_50k.kml`: 11,525).
  - Each tile's edition date is in its own metadata, which was not read.
  - The live listing was not requested.
- **Railways:** "Historical Canadian Railroads" (DOI 10.5683/SP2/UCCFVQ,
  CC BY-NC-SA 4.0) has 8 files and none is restricted: `HR_rails_new.zip`
  834,050 B, places, transactions, codes. One request was sent to
  Borealis's `/api/datasets/` before its robots.txt (which allows only
  dataset pages) was read. It should not be repeated.
- **CCRI:** the 1911–1951 reconstructed census geography (CSD and CD
  boundaries) is described on its University of Alberta page with no open
  link.
- **Licence:** all federal data above is OGL-Canada.

### Mexico: the details

- **Product URLs** follow
  `https://www.inegi.org.mx/contenidos/productos/prod_serv/contenidos/espanol/bvinegi/productos/geografia/<path>/<UPC>_s.zip`:
  - 1:50k: `imagen_cartografica/1_50_000/`, e.g. `702825628321_s.zip`,
    Guadalajara Oeste 1995, 6,509,743 B;
  - 1:250k: `topo_1-250/ent/2004/`;
  - 1:1M: `TOPO_1_MILLON/`;
  - Marco Geoestadístico: `marc_geo/702825292836` (1995), `…92843` (2000),
    `…92850` (2005), `…92867` (2007);
  - urban cartography: `censal/<Estado>/` (2000) and `cgu/SHP_2005/<Estado>/`.
- **Listing:** the API returns each product's UPC, edition, datum and
  per-format size. A build can list everything without scraping.
- **Two gotchas:**
  - the 2004 1:250k URLs come back from the API with backslashes, which
    must be turned into slashes;
  - a HEAD returns `text/html` 200, so check with a ranged GET.
- **Datums:** serie II 1:50k is ITRF92 (época 1988.0), UTM per zone. The
  2000 urban cartography is NAD27.
- **robots.txt:** `www.inegi.org.mx` allows `/app` and
  `/contenidos/productos`. Its only disallows are `/catalog/…` and
  `/rnm/…` paths.
- **Licence:** INEGI "Términos de Libre Uso de la Información", which allows
  any use with attribution.
- **What Mexico cannot have:** no source in the period has named,
  addressed street centrelines. The best a period edition can do is:
  - the 1:50k serie II centrelines (unnamed);
  - the 2005 urban labels, placed over the same streets and joined by
    position;
  - 1:250k names where a town is big enough to carry them.

  That is a "streets, with names drawn" edition, not a geocodable one.

### Recommended plan

1. **Canada 2005–2007 street editions** from the RNF, once the owner
   either downloads the three national zips by hand (checklist items 1–3)
   or rules the Wayback copies acceptable. The RNF is TIGER-shaped
   (centrelines, names, address ranges per side), so it should fit
   Atlas's street pipeline with a new reader. Add 2008–2011 later from the
   same catalogue if the timeline wants them.
2. **Mexico 1995–2007 street-drawing editions** from INEGI 1:50k serie II,
   assembled from each sheet's latest edition up to the target year:
   - names from the 2005 urban labels and the 2004 1:250k `calle` layer;
   - roads, rail and places from the 1:250k 2004 set;
   - boundaries from Marco Geoestadístico 1995/2000/2005.

   All of it is directly downloadable, about 15 GB.
3. **Canada before 2005:**
   - the 2001 RNF if a person can fetch it;
   - otherwise the NTDB 1:50k and 1:250k by tile edition (by hand);
   - the Historical Canadian Railroads overlay for every year.
4. Keep VMap0, and Global Map Mexico for 2003, as the small-scale
   fallbacks the first phase already plans.

### robots.txt additions (2026-11-24)

| Host | `User-agent: *` rules | Effect |
|---|---|---|
| ftp.geogratis.gc.ca | `/pub` (same file as ftp.maps.canada.ca) | disallowed: by hand |
| www12.statcan.gc.ca | `/gl/`, `/en/`, `/fr/`, `/cf/`, `/cl/` and others | `/census-recensement/` allowed, but Cloudflare-challenged |
| www150.statcan.gc.ca | named crawlers, then `/c1996-r1996/`, `/census-recensement2006/` and others for `*` | challenged |
| open.canada.ca | site-internal paths only, `Crawl-delay: 20` | CKAN API allowed |
| www.inegi.org.mx | allows `/app`, `/contenidos/productos` …; disallows `/catalog/…`, `/rnm/…` | allowed |
| borealisdata.ca | allowlist of dataset pages, then `Disallow: /` | files by hand |
| mdl-data.library.utoronto.ca | `/files/` | item pages only |
| datalib.usask.ca | `/` (standby server) | disallowed |
