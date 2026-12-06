# Atlas: catalogue of digital map products on disc, 1984–2008

**Issues:** #2509, #2510
Status: research (2026-11-24; second pass the same day). The initial survey used catalogue records. Later disc investigations are linked in the ranking. The catalogue lists street atlases, route planners, car-navigation discs, digital topographic series, GIS data and map-bearing directories released on CD-ROM, DVD, floppy or cassette, worldwide. Its purpose is to find street-level data for years and countries the open data cannot give Atlas. Licences are not a criterion; obtainability without an account is.

Two related documents cover parts of this ground and are cross-referenced rather than repeated:

- [`blog/2026-11-24-the-1996-map-that-wasnt.md`](../../../blog/2026-11-24-the-1996-map-that-wasnt.md): the discs on the owner's NAS, including ABI's 1996 street disc (decoded);
- [`2026-11-22-atlas-phonebook-sources.md`](2026-11-22-atlas-phonebook-sources.md): phone and business directories on disc.

## Contents

| File | Region | Rows | Confirmed (IA, Cat, Src) | Recall only (R) | Verified IA image |
|---|---|---|---|---|---|
| [us.md](atlas-cdrom-catalogue/us.md) | United States | 104 | 95 | 9 | 90 |
| [canada-latam.md](atlas-cdrom-catalogue/canada-latam.md) | Canada, Mexico, Central and South America | 21 | 14 | 7 | 3 |
| [uk-ireland.md](atlas-cdrom-catalogue/uk-ireland.md) | United Kingdom and Ireland | 32 | 23 | 9 | 14 |
| [dach.md](atlas-cdrom-catalogue/dach.md) | Germany, Austria, Switzerland | 122 | 115 | 7 | 20 |
| [france.md](atlas-cdrom-catalogue/france.md) | France | 53 | 48 | 5 | 5 |
| [benelux.md](atlas-cdrom-catalogue/benelux.md) | Netherlands, Belgium, Luxembourg (and the Dutch pan-European planners) | 62 | 58 | 4 | 36 |
| [nordic.md](atlas-cdrom-catalogue/nordic.md) | Denmark, Finland, Norway, Sweden | 26 | 21 | 5 | 2 |
| [southern-europe.md](atlas-cdrom-catalogue/southern-europe.md) | Italy, Spain, Portugal, Greece, Turkey | 22 | 12 | 10 | 9 |
| [central-eastern-europe.md](atlas-cdrom-catalogue/central-eastern-europe.md) | Poland, Czech Republic, Hungary, Russia/CIS, Ukraine, Turkey, Israel, Arab states | 26 | 22 | 4 | 5 |
| [japan.md](atlas-cdrom-catalogue/japan.md) | Japan | 41 | 38 | 3 | 5 |
| [east-asia.md](atlas-cdrom-catalogue/east-asia.md) | Korea, China, Taiwan, Hong Kong, Singapore | 18 | 12 | 6 | 1 |
| [oceania-africa.md](atlas-cdrom-catalogue/oceania-africa.md) | Australia, New Zealand, South Africa | 15 | 9 | 6 | 3 |
| [car-navigation.md](atlas-cdrom-catalogue/car-navigation.md) | Car-navigation map discs, all regions | 38 | 32 | 6 | 21 |
| [topo-gis.md](atlas-cdrom-catalogue/topo-gis.md) | National topographic and GIS series (cross-cut) | 15 | 9 | 6 | 1 |
| | **Total** | **595** | **508** | **87** | **215** |

A few confirmed rows are not products (two magazine reviews, two company histories, Perth's 1996 print directory). A row may stand for a series: one row covers the ~380 BnF records of IGN's département CDs, another the 20 Dutch CityDisc city discs of 1994, another Sweden's county-by-county *Gröna kartan*. About 35 rows appear twice (car-navigation discs also listed in their region; the topographic cross-cut; a few second-pass rows that confirm a first-pass one), so the count of distinct products is roughly 560, of which about 205 have a verified image.

Each regional file has the first pass's tables and, at the end, a **second pass** table (library catalogues, magazine full text, more Internet Archive items), each ordered by year.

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
- **BnF:** first pass: title searches failed. Second pass: SRU `bib.anywhere all "<term> disque optique"` (the BnF's carrier term for CD-ROM/DVD) for *itinéraire(s)*, *plans de ville*, *carte routière*, *IGN carte*, *carte topographique*, *Michelin*, *Navtech*, *Route 66*, *Visual Gis*, *calcul itinéraires* and others; about 60 French products and the ~380 IGN/Bayo département CDs came from this.
- **KB (Netherlands):** SRU on the GGC catalogue for *routeplanner*, *citydisc*, *navigatie*, *stratenatlas*, *telefoongids*, *Travelmanager*, *Falkplan*, *ANWB*.
- **LIBRIS (Sweden):** Xsearch for *vägkarta cd-rom*, *kartor cd-rom*, *stadskartan*, *Eniro*, *Krak*, *Kartcentrum* and others. Lantmäteriet's CD-ROM map series came from here.
- **Biblioteka Narodowa (Poland):** the `data.bn.org.pl` JSON API, titles *atlas samochodowy*, *plan miasta*, *mapa Polski*, *AutoMapa*, *Demart*, *atlas drogowy*; only a few electronic-document records.
- **Royal Danish Library:** not searched.
- **Internet Archive full text** (the `page_production` search service with the `fts` backend, metadata and text only): German (*Routenplaner* with *Marco Polo*, *AutoRoute*, *Test*; *Straßenatlas CD-ROM*), French (*itinéraires CD-ROM*, *plan de ville CD-ROM*), Dutch (*routeplanner*, *stratengids*, *CityDisc*), Spanish/Italian/Portuguese (*callejero*, *stradario*, *guia de ruas*), Japanese (地図ソフト, ゼンリン 電子地図, プロアトラス, MapFan). The searches were by keyword across the whole index, not scoped to particular magazines. Hits came mainly from PC Magazin (1993–98), DOS International (1993), PC Joker, PC Spiel, Motorrad, Computer!Totaal (1999), Micro-Systèmes (1991), Info Exame and Japanese device manuals. **c't, CHIP, PC Welt, SVM, PC Expert, ASCII, 日経パソコン and Byte were not searched individually**, and no English-language full-text query was run.
- **Wikipedia, second pass:** article pages (the API is disallowed by robots.txt) in de (Routenplaner, Falk, Tele Atlas, Navteq, D-Info, Das Telefonbuch, Navigationssystem), fr (Mappy), nl (TomTom, Tele Atlas), it (Tuttocittà), es (Guía Campsa, Guía Roji), pt, sv (Eniro), fi (Karttakeskus), ru (2ГИС), ko (팅크웨어, 아이나비), zh (高德地图), ja (インクリメントP, カーナビゲーションシステム). Many guessed titles did not exist (pl AutoMapa, cs SHOCart, uk Візіком, tr Başarsoft, he מפה, el Road Editions, zh 凯立德/灵图/四维图新). Yield was small: Wikipedia articles rarely mention disc editions.
- **Japanese titles on the Internet Archive** (Japanese retro and abandonware sites outside the Internet Archive were not searched): ゼンリン, 電子地図, マップル, プロアトラス, MapFan, Navin' You, 地図ソフト, カーナビ. This found the Zenrin discs bundled with a Fujitsu PC, Sony's Navin' You, Zenrin's PSP titles and a Toyota Japan navigation DVD.
- discmaster.textfiles.com: one page was fetched (it pointed to the UBD Sydney 2001 item) before its robots.txt, which disallows all automated access, was read; it was not used further.
- **Wikipedia** (English and Japanese) and period trade press reached through web search: Impress Watch, etnews (Korea), Térinformatika (Hungary), Auto Świat (Poland), auto.cz, Ingeniøren, Commercial Motor, Xataka and Chilango (Mexico), ESRI conference proceedings.
- WinWorld's search is disabled (`/search/` is disallowed in its robots.txt), so WinWorld was not searched. No downloads were made; no bot challenge was met.

## Ranked: what would add most to Atlas

The ranking favours, in order: street-level data with address ranges or house numbers; a country or year with no open street data before OpenStreetMap (anything outside the US, and the US only where the data is not TIGER); the earliest vintage; and an image verified on the Internet Archive. Formats with public documentation (Garmin IMG, Navteq SDAL) rank above unknown ones of similar content. Every item below had a verified open image at the time of the survey.

| # | Product | Item year | Coverage | Why | Image | Format notes |
|---|---|---|---|---|---|---|
| 1 | ZENRIN Digital Map, Japan East and Japan West (bundled with Fujitsu FMV-DESKPOWER ME3/505P) | 2000 | Japan (detail unknown: 1.3 GB for the whole country may be a reduced OEM edition) | The earliest Japanese street-map data found with an image; Zenrin is Japan's residential-map publisher | `me3505p` (3 of its 7 ISOs, 1.3 GB) | unknown Zenrin format |
| 2 | Garmin MapSource European City Select | 2001 | Western Europe, street-level, address search | Navigation Technologies B.V. and regional licensors | `euro-cs` (777 MB) | [v4.00 readback](atlas-cdrom-catalogue/mapsource.md): readable overview, locked street detail |
| 3 | Blaupunkt *Navi Deutschland Plus 1998* | 1998 | all of Germany | Earliest obtainable German street-level navigation data | `deu-plus-1998` (556 MB) | Blaupunkt non-DX nav CD |
| 4 | CityDisc Nederland | 1996 | Netherlands, "100,000+ streets, 333 town plans" | National street guide from 1996 (TIM Software / CityDisc, Den Haag) | `citydisc-nl` (687 MB) | unknown |
| 5 | Toyota Navigation Maps Data Japan 464210-0410 | 2004 | all of Japan | Factory street-level navigation data for Japan | `464210-0410` (7.5 GB) | Toyota DVD format |
| 6 | Falk Plan CityGuide Stadtpläne auf PC (CIS) | 1994 | German cities | Earliest German city plans found; may be scanned | `cg-102010100` (647 MB) | check raster vs vector first |
| 7 | Microsoft MapPoint 2001 Europe; MapPoint 2002 European Maps | 2000; 2001 | Western Europe (R: street-level for the major countries) | Two consecutive vintages of European streets with address search | `X05-77751` (712 MB); `X08-90757` + `X08-90758` (919 MB) | Microsoft map format, undocumented |
| 8 | UBD Sydney Street Directory on CD-ROM 2001; UBD Sydney v3 2006 | 2001; 2006 | Sydney | Two raster directories with geolocated street indexes | `Sydney37` (448 MB); `ubdsydneycd` (431 MB) | [Both decoded; no public build](atlas-cdrom-catalogue/oceania-africa.md#ubd-sydney-disc-investigation-2534) |
| 9 | Zenrin みんなの地図 1, 2 (+ 地域版), 3; みんなのナビ (PSP) | 2006–08 (R) | Japan | Several Zenrin vintages, all with images | `minna-no-chizu-psp` … `minna-no-navi-psp` (0.6–3.6 GB each) | PSP UMD; unknown |
| 10 | TomTom Citymaps 3.0 | 2001 | several European countries | Street maps with routing | `tomtom-citymaps-2001` (682 MB) | TomTom's pre-GO format |
| 11 | Blaupunkt Tele Atlas Benelux 2001 DX K1 | 2001 | Benelux | Tele Atlas data from its home market | `cd-1-1151-v-2` (1.2 GB) | Blaupunkt DX nav CD |
| 12 | Route 66 Europe 2000 | 2000 | Europe | ROUTE 66 engine, AND data | `route-66_20230716` (631 MB) | [PDL vectors verified](atlas-cdrom-catalogue/benelux.md#route-66-disc-readback-2532) |
| 13 | Карты ДубльГИС (2GIS), October 2007 | 2007 | 15 cities, mostly Urals and Siberia | Streets, buildings and addresses where no open data exists | `2gis-102007` (170 MB) | `.dgdat` |
| 14 | Blaupunkt Navi Deutschland Süd 2004; Blaupunkt Tele Atlas Navigation CD Deutschland 2004/2005; Destinator Germany 2004.Q1 | 2004 | Germany | A second German vintage, from two suppliers | `deu-sued-2004`; `Blaupunkt_TeleAtlas_NavigationCD_Deutschland_2004_2005` (732 MB); `destinator_2577` | nav CDs |
| 15 | DaimlerChrysler navigation DVD (NavTech on board); Garmin City Select NA v4.01; NAVTECH DVD NA 2002-1 | 2002–03 | US, Canada | NavTech streets independent of TIGER, between Atlas's 2000 and 2006 editions | `daimler-chrysler-navigation-dvd-2003` (7.2 GB); `Garmin_MapSource_City_Select_North_America_v4.01`; `navtech-navmapsdvd-2002-1` | [SDAL (2002-1) and Alpine APNHALDB (2003) readbacks](atlas-cdrom-catalogue/navtech.md); [Garmin IMG readback](atlas-cdrom-catalogue/mapsource.md) |

Next in line: Sierra Streets 1998 (`sierra-stre`; GeoSystems, MapQuest's parent), the Thomas Guide 2005/2006 discs, Singapore Street Directory 2004 (`my-disc_202201`), Sony Navin' You 5 (`navinyou5-2001edition-sony-pcq-nyh55`, Zenrin; software only, the map DVD item has no image), the Mercedes-Benz COMAND CD set 2002 (`Mercedes-Benz_COMAND_CD_2002`, 11 CD, 4.1 GB; the item does not say whether it is the European or North American set), Tele Atlas/Clarion France 2004 *Sud* (one of three discs; `teleatlasclarionnavigpsfrance2004cd3sudimagealcohol120testedok`), the Helsinki *Kaupunkikartta* 1997 and 1998 (`991005-1007`, `kaupunkikartta`; the 1998 item calls itself a raster map browser, so these are probably scans), Medion GoPal 2006 (`medion-gopal-2006-navteq-2-cd-set`), Nokia 500 Auto Navigation (`nokia-500-auto-navigation-0751022-maps-and-user-guide`), Berlin Stadtplan CD Routing 2001 (`berlin_routing_cd`), ANTEL's Montevideo street guide 2008 (`cd-guia-antel-2007-guia-calles-pc-2008`), *Mapa Multimedialna Włocławek* 2003, the *Guía informatizada de calles de Palma* 1995 floppy, Microsoft AutoRoute Express Europe 1995 (`microsoft-autoroute-express-europe`; major roads only, but the earliest Europe-wide network obtainable), the AND Route Europa series 1996–2003, and the Guía Campsa series 2000–2007.

The catalogue identifies several well-preserved US consumer products as TIGER-based (DeLorme, Microsoft Streets & Trips, Precision Mapping, Cosmi). StreetFinder’s metro MAP headers identify Etak, and Rand McNally names Etak as its licensed electronic street-data supplier. See the [StreetFinder media checks and build decision](2026-11-24-atlas-commercial-atlases.md#streetfinder-media-and-build-decision-2536).

## What was looked for and not confirmed

After the second pass. **Sources not searched:** the named magazines individually (c't, CHIP, PC Welt, SVM, PC Expert, ASCII, 日経パソコン, Byte), English-language magazine full text, Usenet, the Royal Danish Library, Japanese and other abandonware sites outside the Internet Archive, and "list of map software" articles on any Wikipedia; Wikipedia was read only where a guessed article title existed, and its extracts kept only sentences naming both a year and a disc.


- **Found in catalogues but with no image anywhere:** almost all of France (≈60 products plus the ≈380 IGN/Bayo département discs, from the BnF), the Netherlands' 1993–95 CityDisc city discs (KB), Sweden's Lantmäteriet CD-ROM series 1991–2008 (*Röda*, *Blå*, *Gröna kartan*, *Stadskartan*, *vägkarta*; LIBRIS), Germany's ≈80 DNB *Routenplaner* discs and the 1993–99 products named in PC Magazin, and Japan's Zenrin Z/Zi, MapFan, ProAtlas, Mapple (NDL). Only a handful of each has an image.
- **Japan:** partly closed: Zenrin's 2000 Digital Map (Fujitsu bundle), a Toyota Japan 2004 navigation DVD and Zenrin's PSP titles have images. Retail Zenrin Z/Zi, MapFan, ProAtlas and Super Mapple Digital still have none on the Internet Archive; Japanese retro archives outside it were not searched.
- **Car navigation before 2002:** Philips CARiN, BMW's 1994 system, Blaupunkt TravelPilot RGS, VDO Dayton, Pioneer AVIC-1, Toyota's 1987 system: confirmed by sources, no images. The earliest nav images are Blaupunkt's 1998 Germany CD and Toyota's North America data 2001.
- **Korea:** nothing beyond the eight 1999 products named by etnews; no Korean Wikipedia article mentions disc editions, no images.
- **China, Taiwan, Hong Kong:** only company histories (Lingtu 1999, Kingwaytek 1998) and the HK By-census 96 CD; no products or images.
- **Australia:** UBD Sydney 2001 and 2006 have images; UBD Refidex and Australian Cities CDs, Gregory's, and Melway (whose first digital product, eWay, is 2007) have none. No NZ or South African disc was confirmed except Terralink's 2002 CD.
- **Krak (Denmark):** Krak's own 1997 statement that it made CD-ROMs is the only evidence; the Royal Danish Library was not searched, and LIBRIS has only Krak's business directories.
- **Budapest CD-Atlasz (1997):** confirmed by Térinformatika only; no catalogue record or image.
- **Guía Roji:** 1993 (Wikipedia es) and 2003 (TAMU) confirmed; no image.
- **Poland, Czech Republic, Russia:** Polish BN gives Cartall (2004) and Piętka (2002–04) electronic atlases; Ingit's Moscow CD-ROM atlas is cited in a bibliography; AutoMapa's early editions, Demart, SHOCart and Автоспутник remain unconfirmed.
- **Arabic, Greek, Turkish and Hebrew markets:** one native-language web search each in the first pass; the second pass added only a BMW CCC Middle East navigation disc (undated) from the Internet Archive. No Wikipedia article in tr, he, el or ar was read (guessed titles did not exist; ar was not tried). These markets remain lightly searched.
- **Magazine archives:** c't, CHIP, PC Welt, SVM, PC Expert, ASCII, 日経パソコン and Byte were **not searched individually**, and no English full-text query was run; the useful German roundups came from keyword hits in PC Magazin and DOS International. A page-by-page read of PC Magazin 06/1997 (a test of nine route planners) and Computer!Totaal 07–08/1999 would add versions and suppliers.
- **Not verified for any row:** disc contents (vector or raster, data supplier) are from titles, descriptions, catalogue records and recall; nothing was opened.
