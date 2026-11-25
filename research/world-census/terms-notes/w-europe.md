# Search-term notes: w-europe (2026-11-24)

Confirmed against Wikipedia (English page `/wiki/<title>` interlanguage links, read 2026-11-24; `/w/api.php` is robots-disallowed and was not used after one early probe):

| Concept (en page) | de | es | fr | it | nl | other |
|---|---|---|---|---|---|---|
| Road map / Street map / Road atlas | Straßenkarte | Callejero | Carte routière | Carta stradale | Wegenkaart | none for ca, cy, ga, lb, eu, gl, mt, el |
| Journey planner | Routenplaner | Planificador de rutas | none | none | Routeplanner | |
| City map | Stadtplan | none | none | none | Stadsplattegrond | |
| Geographic information system | Geoinformationssystem | Sistema de información geográfica | Système d'information géographique | none (title left in English) | Geografisch informatiesysteem | ca Sistema d'informació geogràfica; el Σύστημα Γεωγραφικών Πληροφοριών; eu GIS; gl Sistema de información xeográfica; pt Sistema de informação geográfica |
| CD-ROM | CD-ROM | CD-ROM | CD-ROM | CD-ROM | Cd-rom | ga Dlúthdhiosca cuimhne inléite amháin; ca, gl, pt CD-ROM |

So the listed de, es, fr, it, nl terms are right; ca/gl (`SIG`/`SIX`) and eu (`GIS`) abbreviate the confirmed titles; el `δεδομένα GIS` is acceptable beside the full title. **Not confirmable** (the Wikipedias have no article for these concepts): Welsh (cy), Luxembourgish (lb), Maltese (mt) and the Irish street/route terms; searches with them returned nothing and prove nothing.

Corrections and additions:

- **de `Straßenverzeichnis`** matches mostly printed street indexes; `Routenplaner` with `CD-ROM` is the productive pair in the DNB catalogue (SRU, `WOE=` index).
- **fr `calculateur d'itinéraire`** returned 0 to 7 BnF records per country. The catalogue's own words for the disc products are `Navigation` (ViaMichelin) and `planificateur de voyages` (Map&guide, 2008): add them to the `route` group.
- **A `brand` group would find more than any language group**: the products that matter for 1995-2007 are named `AutoRoute`, `MapPoint`, `Route 66`, `Falk`, `Map&guide`/`Map & Travel` (PTV), `Tele Atlas`, `Navteq`, `Navigation mapsonic` (ViaMichelin), `KlickTel` and `PowerRoute`. The census searched them as brand terms under `commercial`.
- **Combining every term of a language into one OR query** (what the reduced Archive pass had to do) returns mostly noise on archive.org (CIA reading-room documents, software dumps); title-restricted queries are better.

## Retry pass 2026-11-25

- **BnF SRU**: `catalogue.bnf.fr` robots.txt gives `Crawl-delay: 5` to `*`. The first pass's disconnects came from sending faster than that; at one request per 6 s, and over plain `http://` when `https://` closed the connection, all 21 blocked queries answered.
- **KB**: `jsru.kb.nl` is `Disallow: /`, but the library's linked-data endpoint `data.bibliotheken.nl/sparql` (robots: `Allow: /`, `Crawl-delay: 2`) answers title searches with `schema:name`. It slowed to timeouts late in the session (joins on a record's predicates did not finish), so record dates could not be read from it.
- **SBN**: `opac.sbn.it` robots.txt is empty (allow all). Result pages render client-side, so one agent-browser session was driven on `/risultati-ricerca-avanzata?fieldstruct[1]=ricerca.parole_tutte:4=6&…&fieldvalue[1]=<query>` and the page text read. "Nessun risultato trovato" is a real zero.
- **Europeana**: `www.europeana.eu` is behind a Cloudflare challenge (not evaded), but `api.europeana.eu` has no robots rules (its `/robots.txt` serves an HTML page) and answered the public demo key; every Western Europe query returned 0 records except one unrelated.
- **Still closed**: WorldCat (`/search` disallowed), HathiTrust (`/Search` disallowed), the British Library (`/primaws`, `/discovery/search`, `/nde/search` disallowed), `jsru.kb.nl` (all disallowed), Jisc Library Hub (HTTP 403 for a generic User-Agent), BNE (`datos.bne.es/find` HTTP 403; `catalogo.bne.es` search disallowed), PORBASE (HTTP 403 on robots.txt).
- **Leads not attached to one entity** (Europe-wide, per-country coverage not read; for the Europe regional or a later pass): Internet Archive `microsoft_autoroute_2006_from_msdn` (AutoRoute Europe 2006, English/French/German installers), `tucows_218471_RoutePlanner_Europe` (RoutePlanner Europe, Pocket PC, 2001), `medion-gopal-2006-navteq-2-cd-set` (Medion GoPal 2006, Navteq, 2 CDs), `X05-77753` (MapPoint 2001 Euro, Italian language edition), `pcfsite-espana-en-cd-rom` (Dinamic Multimedia, 12 regional ISOs of Spain; a multimedia guide, its map content was not examined), and for Belgium the KB records 'Vlaanderen en Brussel' / 'Wallonië en Brussel: de stafkaarten van België op CD-ROM' (publisher and year not retrieved).
- **Archive title queries** per term group (`title:(<name>) AND title:(<group terms>)`) found real products where the combined-OR query found noise: Routeplanner Nederland cd-rom (2000), Coca-Cola Routeplanner Nederland 99, Atlas van Nederland cd-rom (1997), andRoute Europe incl. Turkey, VisualMap (Olivetti Lexikon).
