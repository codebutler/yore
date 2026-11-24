# Atlas: catalogue of digital map products on disc, 1984–2008

Status: research (2026-11-24). Nothing here was downloaded or decoded. The catalogue lists street atlases, route planners, car-navigation discs, digital topographic series, GIS data and map-bearing directories released on CD-ROM, DVD, floppy or cassette, worldwide. Its purpose is to find street-level data for years and countries the open data cannot give Atlas. Licences are not a criterion; obtainability without an account is.

Two related documents cover parts of this ground and are cross-referenced rather than repeated:

- [`2026-11-24-atlas-nas-maps.md`](2026-11-24-atlas-nas-maps.md): the discs on the owner's NAS, including ABI's 1996 street disc (decoded);
- [`2026-11-22-atlas-phonebook-sources.md`](2026-11-22-atlas-phonebook-sources.md): phone and business directories on disc.

## Contents

| File | Region | Rows | Confirmed (IA, Cat, Src) | Recall only (R) | Verified IA image |
|---|---|---|---|---|---|
| [us.md](atlas-cdrom-catalogue/us.md) | United States | 102 | 93 | 9 | 88 |
| [canada-latam.md](atlas-cdrom-catalogue/canada-latam.md) | Canada, Mexico, Central and South America | 18 | 11 | 7 | 3 |
| [uk-ireland.md](atlas-cdrom-catalogue/uk-ireland.md) | United Kingdom and Ireland | 29 | 20 | 9 | 14 |
| [dach.md](atlas-cdrom-catalogue/dach.md) | Germany, Austria, Switzerland | 105 | 98 | 7 | 19 |
| [france.md](atlas-cdrom-catalogue/france.md) | France | 17 | 10 | 7 | 5 |
| [benelux.md](atlas-cdrom-catalogue/benelux.md) | Netherlands, Belgium, Luxembourg (and the Dutch pan-European planners) | 41 | 37 | 4 | 36 |
| [nordic.md](atlas-cdrom-catalogue/nordic.md) | Denmark, Finland, Norway, Sweden | 10 | 4 | 6 | 2 |
| [southern-europe.md](atlas-cdrom-catalogue/southern-europe.md) | Italy, Spain, Portugal, Greece, Turkey | 22 | 12 | 10 | 9 |
| [central-eastern-europe.md](atlas-cdrom-catalogue/central-eastern-europe.md) | Poland, Czech Republic, Hungary, Russia/CIS, Ukraine, Turkey, Israel, Arab states | 22 | 17 | 5 | 5 |
| [japan.md](atlas-cdrom-catalogue/japan.md) | Japan | 33 | 30 | 3 | 0 |
| [east-asia.md](atlas-cdrom-catalogue/east-asia.md) | Korea, China, Taiwan, Hong Kong, Singapore | 16 | 10 | 6 | 1 |
| [oceania-africa.md](atlas-cdrom-catalogue/oceania-africa.md) | Australia, New Zealand, South Africa | 11 | 4 | 7 | 2 |
| [car-navigation.md](atlas-cdrom-catalogue/car-navigation.md) | Car-navigation map discs, all regions | 28 | 22 | 6 | 16 |
| [topo-gis.md](atlas-cdrom-catalogue/topo-gis.md) | National topographic and GIS series (cross-cut) | 15 | 9 | 6 | 1 |
| | **Total** | **469** | **377** | **92** | **201** |

About 25 rows appear twice (a car-navigation disc also listed in its region; the topographic cross-cut repeating regional rows), so the count of distinct products is roughly 445, of which about 195 have a verified image.

Within each table rows are ordered by year, grouped by publisher where a publisher has a long run.

## Legend

**Detail** codes:

| Code | Meaning |
|---|---|
| S | street-level (every street, not just highways) |
| M | major roads only (highways, main roads, towns) |
| A | address or house-number search |
| R | routing |
| P | points of interest |
| H | phone or business directory |
| T | topographic raster (scanned or rendered sheets) |
| V | vector topographic or GIS data |

The Detail and Data columns are a first reading, from the product's own description where a source gave one and otherwise from recall. A value followed by **(R)** is recalled and unconfirmed. Before any disc is decoded its contents must be checked: several "street" products may turn out to be raster scans of paper maps.

**Prov** (provenance of the row):

| Tag | Meaning |
|---|---|
| IA | an Internet Archive item; the Availability cell says whether a disc image was verified |
| IA? | an Internet Archive item that was found by search but not checked, or that is a scan or demo only |
| Cat | a national library catalogue record (Deutsche Nationalbibliothek, National Diet Library, BnF); year and title as catalogued |
| Src | a cited web source (Wikipedia, period trade press, library or museum record); the link is in the row or the section's prose |
| R | recall only; the product is believed to exist but nothing was found to confirm it. Unknown cells are left blank |

**Availability** cells were generated from Internet Archive metadata (`archive.org/metadata/<id>`), never typed by hand:

- `IA <id> ✓ 646 MB`: the item is open (not access-restricted) and holds original files with disc-image or archive extensions (`.iso .bin/.cue .img/.ccd .mdf/.mds .nrg .7z .zip .rar .dsk .ima`) totalling that size;
- `(no disc image)`: the item exists but holds no image (scans, a tiny file, or metadata only);
- `(listed; metadata unverified)`: the search API listed the item but its metadata request failed repeatedly;
- `not found`: no item was found on the Internet Archive.

## Method

- **Internet Archive:** the `advancedsearch` API, title and description queries restricted to `mediatype:software`, in English and in German, French, Dutch, Spanish, Italian, Portuguese, Swedish, Finnish, Polish, Czech, Hungarian, Russian, Japanese, Korean and Chinese terms (e.g. *Routenplaner*, *Stadtplan*, *itinéraire*, *routeplanner*, *callejero*, *stradario*, *guia de ruas*, *vägatlas*, *kaupunkikartta*, *atlas samochodowy*, *térkép*, *атлас дорог*, *ДубльГИС*, *地図*, *ゼンリン*, *전자지도*, *电子地图*). Prefix sweeps of the `kultcds_*`, `cdrinc_*` and `Nova_*` collections. About 260 candidate items were then checked one by one with the metadata API, and the title, creator, date and description of the ranked items and the doubtful ones were read; four title collisions (a file utility, a game, a cover disc, a CD-launcher) were removed.
- **Deutsche Nationalbibliothek:** SRU (`services.dnb.de/sru/dnb`), titles containing *Routenplaner*, *Stadtpläne*, *Telefonbuch*, *Top50*, *Map&Guide* and others, filtered to records whose carrier is a CD-ROM, DVD or diskette. This produced most of the German rows.
- **National Diet Library:** NDL Search OpenSearch, titles プロアトラス, マップルライフ, 数値地図, 地図ソフト, ゼンリン電子地図帳 and others, filtered to CD-ROM/DVD carriers.
- **BnF:** the SRU interface rejected most multi-word title queries; only a handful of records were obtained.
- **Wikipedia** (English and Japanese) and period trade press reached through web search: Impress Watch, etnews (Korea), Térinformatika (Hungary), Auto Świat (Poland), auto.cz, Ingeniøren, Commercial Motor, Xataka and Chilango (Mexico), ESRI conference proceedings.
- WinWorld's search is disabled (`/search/` is disallowed in its robots.txt), so WinWorld was not searched. No downloads were made; no bot challenge was met.

## Ranked: what would add most to Atlas

The ranking favours, in order: street-level data with address ranges or house numbers; a country or year with no open street data before OpenStreetMap (anything outside the US, and the US only where the data is not TIGER); the earliest vintage; and an image verified on the Internet Archive. Formats with public documentation (Garmin IMG, Navteq SDAL) rank above unknown ones of similar content. Every item below has a verified open image; none has been opened.

| # | Product | Item year | Coverage | Why | Image | Format notes |
|---|---|---|---|---|---|---|
| 1 | Garmin MapSource European City Select | 2001 | Western Europe, street-level, address search | Navteq (R) streets for most of Western Europe, years before OpenStreetMap covered it | `euro-cs` (2 CD, 777 MB; shipped with the NavTalk GSM phone) | Garmin IMG, third-party documented (R); unlock codes may gate the tiles |
| 2 | Blaupunkt *Navi Deutschland Plus 1998* | 1998 | all of Germany | Earliest obtainable German street-level navigation data; the item says it serves TravelPilot RG/RGS/RGN, RNS and OEM units | `deu-plus-1998` (556 MB) | Blaupunkt non-DX nav CD; undocumented |
| 3 | CityDisc Nederland (Windows) | 1996 | Netherlands: "100,000+ streets, 333 town plans" (box text) | National street guide from 1996 | `citydisc-nl` (687 MB) | unknown |
| 4 | Falk Plan CityGuide Stadtpläne auf PC (CIS City Information System) | 1994 | German cities | Earliest German city plans found; may be scanned paper plans | `cg-102010100` (647 MB) | unknown; check raster vs vector first |
| 5 | Microsoft MapPoint 2001 Europe (German edition); MapPoint 2002 European Maps | 2000; 2001 | Western Europe, street-level for the major countries (R) | Two consecutive vintages of European streets with address search | `X05-77751` (712 MB); `X08-90757` + `X08-90758` (919 MB) | Microsoft's map format (shared with Streets & Trips and AutoRoute); undocumented |
| 6 | TomTom Citymaps 3.0 | 2001 | several European countries | Street maps with routing for Psion, Palm and Pocket PC | `tomtom-citymaps-2001` (682 MB) | TomTom's pre-GO format |
| 7 | Blaupunkt Tele Atlas Benelux 2001 DX K1 | 2001 | Belgium, Netherlands, Luxembourg | Tele Atlas data from its home market | `cd-1-1151-v-2` (1.2 GB) | Blaupunkt DX nav CD |
| 8 | Route 66 Europe 2000 | 2000 | Europe | Dutch engine and data, pan-European | `route-66_20230716` (631 MB) | unknown |
| 9 | Карты ДубльГИС (2GIS), October 2007 | 2007 | 15 cities, mostly Urals and Siberia | Streets, buildings and addresses where no open data exists | `2gis-102007` (170 MB) | `.dgdat` (R: community tooling exists for later versions) |
| 10 | UBD Sydney (and Blue Mountains) Street Directory for PC v3 | 2006 | Sydney | UBD's own street data (Universal Software / Manly Multimedia) | `ubdsydneycd` (431 MB) | unknown |
| 11 | Easy Computing RoutePlanner Benelux en Europa | 1999 | Benelux, Europe | Late-1990s Benelux routing | `routeplannerec` (623 MB) | unknown |
| 12 | Blaupunkt *Navi Deutschland Süd 2004*; Destinator Map Germany 2004.Q1 (Tele Atlas) | 2004 | southern Germany; Germany | A second German vintage, from two suppliers | `deu-sued-2004` (577 MB); `destinator_2577` (172 MB) | Blaupunkt nav CD; Destinator map files |
| 13 | Garmin MapSource City Select North America v4.01; NAVTECH map DVD North America 2002-1 | 2002 | US, Canada | Navteq streets independent of TIGER, between Atlas's 2000 and 2006 editions | `Garmin_MapSource_City_Select_North_America_v4.01` (1.2 GB); `navtech-navmapsdvd-2002-1` (4.9 GB, all `.sdl` files) | Garmin IMG; SDAL (spec distributed to licensees, R) |
| 14 | Thomas Guide Street Guide 2005 Los Angeles & Orange; 2006 San Bernardino & Riverside | 2004–05 | Southern California | Thomas Bros. street data with address ranges (R: not TIGER-derived) | `Rand_McNally_Thomas_Guide_Street_Guide_2005_Los_Angeles_Orange_Counties_Win95_20` (126 MB); `thomas-guide-2006-…` (311 MB) | unknown |
| 15 | Singapore Street Directory (Mighty Minds Publishing) | 2004 | Singapore | City-state street directory | `my-disc_202201` (102 MB) | unknown |

Next in line: the Mercedes-Benz COMAND CD set 2002 (`Mercedes-Benz_COMAND_CD_2002`, 11 CD, 4.1 GB; the item does not say whether it is the European or North American set), Tele Atlas/Clarion France 2004 *Sud* (one of three discs; `teleatlasclarionnavigpsfrance2004cd3sudimagealcohol120testedok`), the Helsinki *Kaupunkikartta* 1997 and 1998 (`991005-1007`, `kaupunkikartta`; the 1998 item calls itself a raster map browser, so these are probably scans), Medion GoPal 2006 (`medion-gopal-2006-navteq-2-cd-set`), Nokia 500 Auto Navigation (`nokia-500-auto-navigation-0751022-maps-and-user-guide`), Berlin Stadtplan CD Routing 2001 (`berlin_routing_cd`), ANTEL's Montevideo street guide 2008 (`cd-guia-antel-2007-guia-calles-pc-2008`), *Mapa Multimedialna Włocławek* 2003, the *Guía informatizada de calles de Palma* 1995 floppy, Microsoft AutoRoute Express Europe 1995 (`microsoft-autoroute-express-europe`; major roads only, but the earliest Europe-wide network obtainable), the AND Route Europa series 1996–2003, and the Guía Campsa series 2000–2007.

The US consumer products (DeLorme, Rand McNally StreetFinder, Microsoft Streets & Trips, Precision Mapping, Cosmi) are well preserved but built on TIGER; they add vintages between Atlas's Census editions, not new data.

## What was looked for and not confirmed

**Products believed to exist, with no image or record found:**

- **US:** Klynas Engineering *Streets on a Disk* (1987); Etak MapBase; GDT Dynamap; Wessex First Street; the Thomas Guide Digital Edition before 2005; DeLorme Street Atlas USA 7.0; Rand McNally TripMaker's first edition (1994); Magellan MapSend. "Lucent" (named in the brief) could not be tied to any map product.
- **Canada:** DMTI CanMap; the NTDB on CD; Statistics Canada road network files; Garmin MetroGuide Canada.
- **UK and Ireland:** NextBase's original AutoRoute and AutoRoute Plus floppies (WinWorld has pages but its search is closed); the AA Route Planner and Streetwise; Philip's; Geographers' A–Z on disc; Bartholomew Euroroute; Ordnance Survey Strategi/Meridian/Landranger on CD; Map Maker; OSi/OSNI discs. Multimap's item holds no image.
- **Germany, Austria, Switzerland:** nearly all DNB-catalogued *Routenplaner* and *Stadtplan* discs (Marco Polo, Map&Guide, Navigon StreetPilot, KlickRoute, *Das Telefonbuch Map & Route*, Polyglott 60 cities, Infomedia *Städterouting*) exist only as catalogue records; Top50 state discs; Swiss Map; Austrian Map; Klett; ADAC.
- **France:** Michelin's route-planner CDs; IGN's *Carte de France* and early TOP25 discs; Route 66 Géo; Mappy; PagesJaunes. The BnF SRU interface could not be queried usefully.
- **Benelux and Nordic:** the Tele Atlas consumer route planner; Falk Netherlands; Infobel; the Krak CD (1997, documented by Krak itself); Eniro/Kartcentrum; Lantmäteriet and Statens kartverk discs; Karttakeskus's Finnish road map.
- **Southern Europe:** Touring Club Italiano's atlas CD; Seat's TuttoCittà; De Agostini's Italian route planner; Anaya; Madrid and Lisbon street guides; Road Editions (Greece); Başarsoft (Turkey).
- **Central and Eastern Europe, Russia, Middle East:** Cartographia/Vision-X *Budapest és Magyarország CD-Atlasz* (1997, documented); DIMAP; Demart; SHOCart; early AutoMapa; the 1999 ДубльГИС; Ингит; Автоспутник; the Škoda/Tele Atlas Czech nav CD. Mapa (Israel) published road atlases from 1994 but no CD edition was found; Başarsoft (Turkey) dates from 1997 and its digital Turkey data from 2006.
- **Arabic, Greek, Turkish and Hebrew markets:** one native-language web search each (e.g. *خريطة إلكترونية قرص مدمج … دليل شوارع*, *ψηφιακός χάρτης CD-ROM … Road Editions*, *dijital harita CD … kent rehberi*, *מפה … אטלס דרכים תקליטור*) plus Internet Archive title queries. They found *Riyadh Explorer* and LeadDog's Saudi city maps (both undated), Garmin's City Navigator Middle East, Istanbul municipality's 1995 promotional CD, and Road Editions' print maps of Greece; no pre-2008 street-level disc from these markets was confirmed. These markets were searched only lightly; "not found" here means one query per language, not an exhaustive search.
- **Japan:** every consumer disc (Zenrin Z and Zi series, MapFan I–IV, ProAtlas, Mapple Life, Super Mapple Digital, GSI 数値地図) is confirmed by the NDL or Wikipedia but none has an image on the Internet Archive. MapFan's first release year (I–III) and Super Mapple Digital's versions 1–5 were not established.
- **Korea, China, Taiwan, Hong Kong:** the eight 1999 Korean products named by etnews; Thinkware iNavi; Lingtu's 天行者; Careland (凯立德); 城市通 and 图行天下; Taiwan and Hong Kong discs. "Crystal Map (Korea)" has an image but its content is unknown.
- **Latin America:** Guía Roji's 1993 and 2003 Mexico City discs (documented, not obtainable); Quatro Rodas before 2007; Mapograf digital; Filcar and Lumi (Buenos Aires); INEGI.
- **Oceania and Africa:** early UBD, Gregory's and Melway CDs; GEODATA TOPO-250K; NZ street CDs; MapStudio (South Africa).
- **Car navigation:** Philips CARiN, BMW's 1994 system, Blaupunkt TravelPilot RGS, VDO Dayton, Pioneer AVIC-1, Toyota's 1987 system, and factory DVDs for Japanese and German makes before 2002.

**Sources not searched in this pass:** full-text magazine archives (c't, CHIP, PC Welt, SVM, PC Magazin, ASCII, 日経パソコン) on the Internet Archive, Usenet archives, and abandonware sites other than the Internet Archive. A second pass through those would most likely fill the German, French and Japanese gaps.

**Not verified for any row:** disc counts and file formats come from the item's file list, not from opening the image; whether a "street" product is vector or scanned raster; and which data supplier a product licensed, except where a source states it.
