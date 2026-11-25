# World census of digital map data, 1980–2007: research protocol

This census asks one question for every country and territory that existed
between 1 January 1980 and 31 December 2007: **what digital map data
existed for it, at what detail, and can it still be had?** It feeds Atlas's
non-US editions. The range is the pre-OpenStreetMap digital era.

There are three phases:

1. **Frame** (done): the entity list by year, this protocol, the findings
   schema and validator, seeded findings, and the report generator.
2. **Regional research**: one agent per region (the split is at the end of
   this file). Each fills in `findings/<id>.json` for its entities and
   nothing else. **This protocol is binding on those agents.**
3. **Report**: `build-report.ts` turns the findings into `report.html`.

## Files

| Path | What it is | Who writes it |
|---|---|---|
| `entities.json` | Every entity: ids, codes, names, local names, search languages, periods and status, capitals, predecessors/successors, CShapes rows, region | `build-entities.ts` (phase 1 only) |
| `years.json` | For each year: entities on 1 January, on 31 December, on any day, and the dated changes | `build-entities.ts` |
| `curation.ts` | The hand-curated half of the entity list | phase 1 |
| `types.ts`, `schema.ts` | The findings types and the strict checker | phase 1 |
| `findings/<id>.json` | One file per entity | **the region that owns the entity** |
| `search-terms.json` | Required search terms by language | phase 1; corrections go to `terms-notes/` |
| `terms-notes/<region>.md` | Corrections to search terms found while searching | the region's agent |
| `build-manual-entries.ts` | Adds the census's manual and account items and browser-resolvable problems to `docs/superpowers/specs/atlas-manual-downloads.json` | phase 3 |
| `validate.ts` | `bun research/world-census/validate.ts [ids…]` | — |
| `seed-findings.ts` | Re-seeds only files nobody has taken over | phase 1 |
| `build-report.ts` → `report.html` | The report | phase 3 only |

Regional agents **never** edit `entities.json`, `years.json`,
`curation.ts`, `search-terms.json`, another region's findings, or
`report.html`, and never run `seed-findings.ts` or `build-report.ts` for a
commit. If an entity fact is wrong (a date, a missing territory, a language),
say so in the entity's `notes` and in the final report to the phase lead.

## Where the entity list comes from

Downloaded once on 2026-11-24 with a generic User-Agent
(`Mozilla/5.0 (compatible)`), after reading each host's robots.txt. The files
are kept outside the repository:

| Source | URL | sha256 |
|---|---|---|
| CShapes 2.0 (ETH Zürich), 26,344,671 B; robots.txt `Disallow:` (empty) | `https://icr.ethz.ch/data/cshapes/CShapes-2.0.geojson` | `384b1ea90b9419f30a858d7ec237c85a22c60d1b35b5f85f215a1204f9989d42` |
| Gleditsch & Ward independent states; robots.txt absent | `http://ksgleditsch.com/data/iisystem.dat` | `c9e559020492c246d2d7b60ac5b6fbd75ba1e681136be2212ed1444b0a28e067` |
| Gleditsch & Ward microstates | `http://ksgleditsch.com/data/microstatessystem.dat` | `5a220717ca4fa27b69c4ef0670f9897438999ef5a08ee5e18dda84574e04b629` |
| Natural Earth admin-0 countries (dependency list, Wikidata ids); robots.txt absent | `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_0_countries.geojson` | `239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255` |

Rebuild with:

```sh
bun research/world-census/build-entities.ts --cshapes <CShapes-2.0.geojson> \
  --gw <dir with both .dat files> --ne <ne_10m_admin_0_countries.geojson>
```

### Rules the list follows

- **Sovereign periods are Gleditsch–Ward system dates**, which CShapes 2.0
  is built on. They differ from textbook dates in places (Croatia, Slovenia
  and Bosnia from 27 April 1992; Ukraine from 1 December 1991), and they are
  kept. `curation.ts` overrides them only with explicit periods, each with a
  note: Zimbabwe (a British colony again until 18 April 1980) and Vanuatu
  (30 July, not 30 June 1980). The Holy See, which neither list has, is
  added.
- **CShapes rows are not states.** Its 2.0 GeoJSON has no status field, and
  it also draws Puerto Rico, the French overseas departments, New Caledonia
  and French Polynesia, and pre-independence Belize, Brunei and Namibia.
  Status comes from the curation, never from the presence of a polygon.
  Several CShapes rows for one code are border or capital changes; they are
  kept as dated `border` events.
- **One Gleditsch–Ward code that spans different map worlds is split**:
  365 is `365-SUN` (to 25 Dec 1991) and `365-RUS`; 260 is `260-FRG` and
  `260-DEU` (from 3 Oct 1990); 345 is `345-YUG` (SFRY, to 26 Apr 1992) and
  `345-FRY` (to 4 Jun 2006); 678 is `678-YAR` and `678-YEM` (from 22 May
  1990).
- **Ids** are `<gwcode>-<ISO alpha-3>` (ISO 3166-3 withdrawn codes where the
  entity ended: `SUN`, `DDR`, `CSK`, `YUG`, `YMD`, `ANT`), `x-<ISO alpha-3>`
  for entities with no Gleditsch–Ward code, and `u-<NAME>` for unrecognised
  states. Ids are permanent.
- **Statuses**: `sovereign`, `dependency`, `occupied` (Namibia to 1990,
  East Timor to 1999, Western Sahara, the Palestinian territories),
  `administered` (UN: East Timor 1999–2002, Kosovo from 1999) and
  `unrecognised` (Northern Cyprus, Somaliland, the four South African
  homelands). An entity can change status (Belize: dependency → sovereign
  on 21 Sep 1981); that is a `status` event, not a new entity.
- **Dependencies** are the inhabited ones from Natural Earth's list plus the
  historical ones from ISO 3166 (Netherlands Antilles, Hong Kong and Macau
  across their handovers). `curation.ts` `EXCLUDED` lists what was left out
  and why (uninhabited or military territories, Åland, the 2007/2010 Caribbean
  splits). The builder fails if a Natural Earth unit is neither included nor
  excluded.
- **Checked invariants**: 31 December of each year equals 1 January of the
  next apart from changes dated 1 January; 1 January plus the year's
  changes equals 31 December; every reference resolves; status periods are
  contiguous.

### Tooling notes

`research/` is outside the repository's lint, format and TypeScript gates on
purpose (it is not shipped code), and `scripts/check-dom-css-boundary.mjs`
skips it like `docs/` and `blog/`. The scripts here are checked with
`bun --bun tsc -p research/world-census/tsconfig.json` (strict). Findings
files are written as two-space JSON with a final newline; do not run oxfmt
over them.

## The rules (binding)

1. **No OpenStreetMap data**, and nothing derived from it, in any year.
2. **No logins.** Never create or use an account. A source that needs one is
   recorded with availability `account`.
3. **robots.txt is respected.** Read a host's robots.txt before the first
   request to it, with the generic User-Agent `Mozilla/5.0 (compatible)`.
   A disallowed path is not fetched: it goes on the manual list (`manual`,
   reason `robots`).
4. **Never evade a bot challenge** (Cloudflare, CAPTCHA, JavaScript checks).
   Record it (`manual`, reason `bot-challenge`) and move on.
5. **Metadata and small samples only.** HEAD requests, directory listings,
   catalogue records, README files, and byte-range reads of a few MB are
   fine. Download a whole file only if it is under 5 MB and that is the only
   way to learn its detail. Large files go on the manual list (reason `size`)
   if a person must fetch them.
6. **Licences do not decide anything** but are always recorded.
7. **Record negatives.** Every search that found nothing is a `searches`
   entry with result `none` (or `blocked`). A category without a source is
   `none-found` only with at least one such search.
8. **Be honest about dates.** A product's release date is not its content
   date. Use `basis: "release"` unless the content date is documented; use
   `retro-filter` for a later database cut back by date (NWB-Wegen);
   `unknown` when nothing says. Sources with an `unknown` basis that are not
   `verified` are shown on entity pages but do not colour the coverage
   matrix.
9. **`verified: true`** only when you saw evidence for this entity
   specifically (a listing, a record, a sample), not inferred from a world
   product.
10. Name sources you could not reach as well: a product that is `lost` (only
    a citation survives) is a finding.

## Workflow for each entity

1. Open `findings/<id>.json`. Set `status` to `in-progress`, add your region
   id to `researchedBy`, and set `updated` to today. From then on
   `seed-findings.ts` leaves the file alone.
2. Read the seeded sources. Confirm or correct them for this entity
   (a seeded world source such as VMap0 is `verified: false` until you look
   at its coverage of this entity). Keep their `origin`.
3. Work through **all seven checklist categories** below, searching in
   English and in **every language in the entity's `langs`** (see
   `entities.json`), using the period names too (`names`: Zaire, Upper
   Volta, Burma, Kampuchea, the Soviet names of renamed cities).
4. Add every source found (`sources`), every search made (`searches`,
   including the empty ones), and every robots-forbidden, challenged,
   account-gated or oversized item (`manual`).
5. Set each checklist category to `found` (with its source ids) or
   `none-found` (with the ids of its searches). Put the languages you
   searched in `languagesSearched`.
6. Set `status` to `complete` when no category is `not-searched` and every
   language was searched. The validator enforces it: at `complete`, every
   category lists at least one search **you** made (`origin.kind: "agent"`;
   seeded searches never count, and seeded categories start `not-searched`
   even when a seed already holds a source or a negative), and English and
   every language in `langs` appear as the `language` of at least one of
   your searches. Run the validator on your files before each commit; it
   must pass.

### The checklist

| Key | Category | At least these |
|---|---|---|
| `global` | Global sources | VMap0 (coverage of this entity), VMap1 public libraries, ISCGM Global Map (`globalmaps/*` on GitHub, `metadata.csv`), gROADS v1 (Wayback copies), CShapes 2.0, EuroGlobalMap (Europe), DIVA-GIS (a VMap0 cut; note, don't double-count), DCW derivatives in academic repositories |
| `nma` | National mapping agency | the agency's open-data portal and archived releases; its old product names (1:250k, 1:50k vector, road network, gazetteer); digital product catalogues of the 1980s–2000s; Wayback captures of its product pages |
| `statistics` | National statistics / census | census geography and street files (TIGER-like products, enumeration-area maps, address registers), the statistics office's GIS downloads and historical boundary series |
| `historical-gis` | Historical GIS | national historical GIS projects, dated boundary and rail datasets, gazetteers with dates (Wikidata P1448 for renames is a name source, not map data) |
| `commercial` | Commercial CD-ROM / DVD | national and pan-European/continental street-map and route-planner CDs (e.g. AND, Tele Atlas, Navteq/Navigation Technologies, Michelin, Falk, Marco Polo, AutoRoute, Microsoft Streets & Trips, DeLorme, local publishers), car-navigation map discs, phone-book map CDs; publication years and coverage |
| `archive` | Internet Archive and abandonware | archive.org items (disc images, software collections, `cdbbsarchive`, national CD collections), Wayback captures of download pages, abandonware and disc-image sites; record identifiers and sizes, do not download images |
| `academic` | Academic repositories | Harvard Dataverse, Zenodo record pages (its `/api` is robots-disallowed), university GIS libraries, national research data archives, PANGAEA, figshare, ICPSR-style catalogues (metadata only; most need a login to download) |

### Searching in the local language

For each language in the entity's `langs`, search with **every** term group
in `search-terms.json` (street map, city plan, road atlas, route planner,
CD-ROM, digital map, GIS data), combined with the entity's local name and
period names. Where to search, at minimum:

- the **national library catalogue** of the entity (and, for a dependency or
  a former colony, of the sovereign power), or a metasearch over several
  (the Karlsruhe Virtual Catalog, WorldCat's public search). Their
  robots.txt was not read for this frame: read it first (rule 3).
  Catalogues that need a login are recorded as `blocked`;
- the **national-language Wikipedia** (articles on the mapping agency, the
  national road network, local map publishers and navigation products);
- the agency, statistics office and university sites in that language;
- archive.org item search (`advancedsearch.php`, `/metadata/<id>`): its
  robots.txt for `*` disallows only `/control/` and `/report/` (read in full
  2026-11-24; re-read it, rule 3).

Terms marked `"verified": false` in `search-terms.json` were written without
checking. Confirm them against that language's Wikipedia; when a term is
wrong or a better one exists, write it in `terms-notes/<region>.md`
(language, wrong term, correct term, evidence URL). Do not edit
`search-terms.json` itself.

## Problems (phase 3)

A search that still fails after retries is a `problems` entry: `{ category, language?, host, query, error, attempts[] }`. It may also stay in `searches` as `blocked` (most regions did) or live only in `problems` (w-europe did); either is valid. Blocked searches never count toward `complete`, which needs a non-blocked agent search in every category and in every listed language. The report's Problems section groups them by host and reads the reason (robots, bot challenge, 403, timeout, DNS/TLS, account) from the error.

## Phone and business directories (the `directories` block)

A second dimension, added 2026-11-25: phone-directory and business-directory
products and data, 1980–2007 (CD-ROM phone books, online and videotex
directories, business directories, business registers with addresses). It is
an optional top-level `directories` block in each findings file, outside the
map checklist: its own `state` (found / none-found / not-searched),
`products` (`DirectorySource` in `types.ts`: medium, business / residential /
mixed, edition and data vintage, record counts with a basis, fields, format,
decode status, `atlasYears` for the listing years the published
`atlas-businesses` disc takes from it, and a per-year geocoding split),
`searches`, `manual` items and an optional `coveredBy`. `schema.ts`
(`checkDirectories`) validates it. Directories never colour the map matrix;
the report has a Phone directories section and marks covered entity-years
with a ☎ underline.

Binding on top of the rules above:

- **Residential directory contents are personal data.** Record that a
  residential or mixed product exists and its published counts; never fetch,
  open, print, log or store a residential record. Catalogue records and file
  listings only: no byte-range reads of disc images or data files (the rule 5
  sample allowance does not apply here).
- **No products from memory.** Each product cites a page fetched in the
  session; an unconfirmed product is a note.
- A disc a library holds for on-site consultation is `manual`, reason
  `other`, with "library copy, on-site" in the note; the manual-downloads
  manifest files it under institution.

`directories-tools/` holds the session's clients (`ia.py`: archive.org
through one lock, 2.5 s apart, with backoff; `wp.py`: Wikipedia article
pages; `dirlib.py`: writes the block), the sweep scripts and the regional
brief. They expect to run from `/tmp/claude/pbtools` and the worktree at
`/tmp/claude/census-phonebooks`; adjust the paths at the top to reuse them.

## The findings schema

`types.ts` is the authoritative definition and `schema.ts` the checker.
Unknown keys, unknown enum values and dangling references are errors.

```jsonc
{
  "schema": 1,
  "entity": "210-NLD",                 // must match the file name
  "status": "in-progress",             // not-started | seeded | in-progress | complete
  "researchedBy": ["w-europe"],
  "updated": "2026-11-25",
  "languagesSearched": ["en", "nl"],
  "checklist": {                       // all seven keys
    "nma": { "state": "found", "sources": ["nwb-wegen"], "searches": [] },
    "commercial": { "state": "none-found", "sources": [], "searches": ["nl-cd-1"] }
    // global, statistics, historical-gis, archive, academic …
  },
  "sources": [{
    "id": "nwb-wegen",                 // unique in the file, [a-z0-9-]
    "name": "Nationaal Wegenbestand (NWB-Wegen)",
    "publisher": "Rijkswaterstaat",
    "type": "open",                    // open | commercial | historical
    "category": "nma",                 // one checklist key
    "globalId": "vmap0",               // optional, shared id of a multi-country source
    "years": [{ "from": 1997, "to": 2007, "basis": "content" }],  // content | release | retro-filter | unknown
    "detail": "street",                // street | roads (major roads) | boundaries | none | unknown
    "extent": "national",              // national | partial (+ "extentNote")
    "routing": "yes", "names": "yes", "addressRanges": "yes",     // yes | no | unknown
    "format": "shapefile", "datum": "RD New",
    "availability": {
      "state": "downloadable",         // downloadable | manual | account | local | lost | unknown
      "url": "https://…", "checked": "2026-11-25", "method": "HEAD 200, 47 MB"
    },
    "licence": "CC0",
    "evidence": [{ "url": "https://…", "note": "what this shows" }],
    "languages": ["nl"],               // the languages whose searches found it
    "verified": true,
    "caveats": "optional",
    "origin": { "kind": "agent", "region": "w-europe", "date": "2026-11-25" }
  }],
  "searches": [{
    "id": "nl-cd-1", "date": "2026-11-25",
    "where": "KB catalogue (Koninklijke Bibliotheek)",
    "query": "routeplanner cd-rom 1995", "language": "nl",
    "category": "commercial", "result": "none",          // hit | none | blocked
    "sources": [],                      // required for a hit
    "note": "optional",
    "origin": { "kind": "agent", "region": "w-europe" }   // seeds: { "kind": "seed", "ref": "…" }
  }],
  "manual": [{ "source": "…", "url": "https://…", "reason": "robots", "note": "…" }],  // robots | bot-challenge | account | size | other
  "notes": "optional"
}
```

**Detail levels** (the report colours by the best one available in a year):
`street` = every street, ideally with names (TIGER's class); `roads` = the
major road network (routing between towns); `boundaries` = administrative
boundaries only; `none` = map data without roads (rail only, relief).
Rail-only and boundary datasets still count as sources.

**Availability**: `downloadable` = a URL you confirmed serves the file today;
`manual` = it exists but a person must fetch it (robots, challenge, size);
`account` = needs a login; `lost` = only citations survive; `unknown` = not
confirmed; `local` = the file is on disk (the owner fetched it into the manual-downloads
folder) and was read, with the path in `method`. `downloadable`, `manual`, `account` and
`local` need `checked`; the first three need `url` too.

## Seeds

`seed-findings.ts` put these into every file, with `origin.kind: "seed"`:

- From **PR #2485** (`docs/superpowers/specs/2026-11-24-atlas-world-sources.md`,
  branch `atlas-world-sources`, commit `62f8ffca0`): VMap0 for every entity,
  CShapes for every entity it draws, gROADS (unverified, regional Wayback
  file), GISCO for EU/EFTA, Global Map releases for 11 countries, VMap1 for
  Russia and Central Asia, and the national sources it surveyed
  (Netherlands, France and two overseas departments, Japan, Germany,
  Australia, Brazil, Canada, Spain, Czech Republic, China). Its "looked for,
  not found or gated" table and robots findings are seeded as `searches` and
  `manual` items, including the Soviet section's (no Global Map for Russia,
  Ukraine and others; VMap0's Soviet place names; dated renames from the
  Wikidata dump).
- From the **commercial-atlases survey** (branch `atlas-commercial-atlases`,
  `docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md`, commit
  `dd505f700`, not merged): MapPoint Europe 2006 (streets in 16 countries,
  NAVTEQ 2005; the owner's NAS copy), Microsoft Automap / Streets & Trips,
  DeLorme Street Atlas USA and Rand McNally StreetFinder (USA), Streets &
  Trips' Canada and Puerto Rico, CityDisc Nederland, ROUTE 66 Benelux and
  Britain, Blaupunkt Tele Atlas Benelux, AutoRoute Express GB, Berlin
  Stadtplan CD and ROUTE 66 Deutschland, each with its archive.org
  identifier. Its European items whose countries the survey did not
  establish are **leads, not seeds**: MapPoint 2001/2002 Europe, AutoRoute
  2001–2007, AutoRoute Express Europe 1997–2000, ROUTE 66 Europe, AND
  Routeplanner, TomTom Routeplanner Europe, Palmtop Route Planner and Falk
  Navigator. The Europe regions establish each one's countries and years.
- The US carries the TIGER/Line years and 1980 GBF/DIME files Atlas already
  ships.
- Every entity also carries the negative world searches (the original DCW
  distribution is gone; Natural Earth starts in 2009).

Seeded searches carry `origin.kind: "seed"`; they record what was already
known and never settle a category.

**Seeds still to come.** These branches had no commits when the frame was
built (2026-11-24); the owning regional agent folds each in once it lands,
with `origin.kind: "seed"` and the branch and file as `ref`:

- `atlas-canada-mexico-sources` (Canada/Mexico spec): `nam-car` (Canada),
  `latam` (Mexico);
- `atlas-cdrom-catalogue` (CD-ROM catalogue): every region's `commercial`
  and `archive` categories;
- later commits on `atlas-commercial-atlases` (its Phase B).

Check with `git log --oneline origin/main..origin/<branch>` (or the local
worktrees under `/tmp/claude/`) before starting, and again before marking
an entity `complete`.

## Working in the shared worktree

All regional agents work in **one worktree** (`/tmp/claude/world-census`,
branch `atlas-world-census`). The index is shared, so:

- Stage and commit **only your own paths, explicitly**:
  `git add research/world-census/findings/<id>.json …` and then
  `git commit -m "…" -- research/world-census/findings/<id>.json …`.
  Never `git add -A`, `git add .`, `git commit -a`, or a bare `git commit`
  that would sweep up another agent's staged files.
- Commit per entity or small group, with the message
  `research(world-census): <region>: <entities>`. Run `validate.ts` on those
  ids first.
- If git reports `index.lock` exists, another agent is committing: wait a
  few seconds and retry. Never delete the lock.
- Push with plain `git push`. Every agent commits on this one branch in this
  one worktree, so the remote never moves under you. Never pull, rebase,
  stash, reset or force-push: those touch other agents' uncommitted work.
  If a push is rejected, stop and report it.
- Do not open a pull request; the phase lead does.

## Regions

Ten regions of roughly equal research effort. Weight = 1 per sovereign
state, 2.5 for a data-rich mapping nation (it has more agencies, products
and archives to search), 0.4 per dependency, 0.3 per unrecognised state.
The split follows language more than geography where it had to choose:
the Balkans are with the former USSR (Cyrillic, shared Soviet-era sources),
and the Nordic countries with Germany, Poland and Czechoslovakia.

<!-- BEGIN regions (bun research/world-census/print-regions.ts) -->
| Region | Id | Entities | Sovereign | Other | Weight | Languages (entities) |
|---|---|---:|---:|---:|---:|---|
| North America & Caribbean | `nam-car` | 29 | 15 | 14 | 23.6 | en (21), fr (7), es (4), nl (2), pap (2), ht (1), da (1), kl (1) |
| Latin America | `latam` | 22 | 20 | 2 | 25.3 | es (18), en (3), nl (1), pt (1), fr (1) |
| Western Europe | `w-europe` | 22 | 18 | 4 | 30.1 | en (7), fr (6), de (6), it (4), es (3), nl (2), ca (2), cy (1), ga (1), lb (1), eu (1), gl (1), pt (1), mt (1), el (1) |
| Northern & Central Europe | `nc-europe` | 15 | 13 | 2 | 25.8 | de (3), ru (2), sv (2), nb (2), da (2), hu (2), cs (2), sk (2), fi (1), nn (1), is (1), pl (1), fo (1) |
| Balkans & former USSR | `e-europe` | 28 | 27 | 1 | 30.4 | ru (16), sr (6), sq (4), sl (2), mk (2), hu (2), hr (2), ro (2), sh (1), bs (1), bg (1), et (1), lv (1), lt (1), uk (1), be (1), hy (1), ka (1), az (1), tk (1), tg (1), ky (1), uz (1), kk (1) |
| Middle East & North Africa | `mena` | 26 | 23 | 3 | 25.6 | ar (22), fr (6), tr (3), he (2), el (1), it (1), fa (1), ku (1), ru (1), en (1), es (1) |
| West & Central Africa | `africa-wc` | 25 | 24 | 1 | 24.4 | fr (16), en (7), pt (3), ar (2), es (1) |
| East & Southern Africa | `africa-es` | 30 | 23 | 7 | 26.8 | en (19), fr (9), af (6), ar (5), sw (2), so (2), it (2), pt (2), xh (2), am (1), ti (1), de (1), mg (1), tn (1) |
| Asia | `asia` | 27 | 25 | 2 | 31.8 | en (13), zh (5), ru (3), fr (3), ms (3), ko (2), id (2), pt (2), ps (1), fa (1), mn (1), ja (1), hi (1), dz (1), ur (1), bn (1), my (1), si (1), ta (1), dv (1), ne (1), th (1), km (1), lo (1), vi (1), tl (1), nl (1), tet (1) |
| Oceania | `oceania` | 27 | 14 | 13 | 22.2 | en (24), fr (4), tpi (1), mi (1), bi (1), to (1), sm (1) |

**North America & Caribbean** (`nam-car`, 29): `x-AIA` Anguilla, `58-ATG` Antigua and Barbuda, `x-ABW` Aruba, `31-BHS` Bahamas, `53-BRB` Barbados, `x-BMU` Bermuda, `x-VGB` British Virgin Islands, `20-CAN` Canada, `x-CYM` Cayman Islands, `40-CUB` Cuba, `54-DMA` Dominica, `42-DOM` Dominican Republic, `x-GRL` Greenland, `55-GRD` Grenada, `65-GLP` Guadeloupe, `41-HTI` Haiti, `51-JAM` Jamaica, `66-MTQ` Martinique, `x-MSR` Montserrat, `x-ANT` Netherlands Antilles, `6-PRI` Puerto Rico, `60-KNA` Saint Kitts and Nevis, `56-LCA` Saint Lucia, `x-SPM` Saint Pierre and Miquelon, `57-VCT` Saint Vincent and the Grenadines, `52-TTO` Trinidad and Tobago, `x-TCA` Turks and Caicos Islands, `2-USA` United States, `x-VIR` US Virgin Islands.

**Latin America** (`latam`, 22): `160-ARG` Argentina, `80-BLZ` Belize, `145-BOL` Bolivia, `140-BRA` Brazil, `155-CHL` Chile, `100-COL` Colombia, `94-CRI` Costa Rica, `130-ECU` Ecuador, `92-SLV` El Salvador, `x-FLK` Falkland Islands, `120-GUF` French Guiana, `90-GTM` Guatemala, `110-GUY` Guyana, `91-HND` Honduras, `70-MEX` Mexico, `93-NIC` Nicaragua, `95-PAN` Panama, `150-PRY` Paraguay, `135-PER` Peru, `115-SUR` Suriname, `165-URY` Uruguay, `101-VEN` Venezuela.

**Western Europe** (`w-europe`, 22): `232-AND` Andorra, `305-AUT` Austria, `211-BEL` Belgium, `220-FRA` France, `x-GIB` Gibraltar, `350-GRC` Greece, `x-GGY` Guernsey, `205-IRL` Ireland, `x-IMN` Isle of Man, `325-ITA` Italy, `x-JEY` Jersey, `223-LIE` Liechtenstein, `212-LUX` Luxembourg, `338-MLT` Malta, `221-MCO` Monaco, `210-NLD` Netherlands, `235-PRT` Portugal, `331-SMR` San Marino, `230-ESP` Spain, `225-CHE` Switzerland, `200-GBR` United Kingdom, `x-VAT` Vatican City.

**Northern & Central Europe** (`nc-europe`, 15): `316-CZE` Czech Republic, `315-CSK` Czechoslovakia, `390-DNK` Denmark, `265-DDR` East Germany, `x-FRO` Faroe Islands, `375-FIN` Finland, `260-DEU` Germany, `310-HUN` Hungary, `395-ISL` Iceland, `385-NOR` Norway, `290-POL` Poland, `317-SVK` Slovakia, `x-SJM` Svalbard, `380-SWE` Sweden, `260-FRG` West Germany.

**Balkans & former USSR** (`e-europe`, 28): `339-ALB` Albania, `371-ARM` Armenia, `373-AZE` Azerbaijan, `370-BLR` Belarus, `346-BIH` Bosnia and Herzegovina, `355-BGR` Bulgaria, `344-HRV` Croatia, `366-EST` Estonia, `372-GEO` Georgia, `705-KAZ` Kazakhstan, `x-XKX` Kosovo, `703-KGZ` Kyrgyzstan, `367-LVA` Latvia, `368-LTU` Lithuania, `343-MKD` Macedonia, `359-MDA` Moldova, `341-MNE` Montenegro, `360-ROU` Romania, `365-RUS` Russia, `340-SRB` Serbia, `345-FRY` Serbia and Montenegro (FR Yugoslavia), `349-SVN` Slovenia, `365-SUN` Soviet Union, `702-TJK` Tajikistan, `701-TKM` Turkmenistan, `369-UKR` Ukraine, `704-UZB` Uzbekistan, `345-YUG` Yugoslavia (SFRY).

**Middle East & North Africa** (`mena`, 26): `615-DZA` Algeria, `692-BHR` Bahrain, `352-CYP` Cyprus, `651-EGY` Egypt, `630-IRN` Iran, `645-IRQ` Iraq, `666-ISR` Israel, `663-JOR` Jordan, `690-KWT` Kuwait, `660-LBN` Lebanon, `620-LBY` Libya, `600-MAR` Morocco, `678-YAR` North Yemen, `u-TRNC` Northern Cyprus, `698-OMN` Oman, `x-PSE` Palestinian territories, `694-QAT` Qatar, `670-SAU` Saudi Arabia, `680-YMD` South Yemen, `625-SDN` Sudan, `652-SYR` Syria, `616-TUN` Tunisia, `640-TUR` Turkey, `696-ARE` United Arab Emirates, `x-ESH` Western Sahara, `678-YEM` Yemen.

**West & Central Africa** (`africa-wc`, 25): `434-BEN` Benin, `439-BFA` Burkina Faso, `471-CMR` Cameroon, `402-CPV` Cape Verde, `482-CAF` Central African Republic, `483-TCD` Chad, `437-CIV` Côte d'Ivoire, `490-COD` Democratic Republic of the Congo, `411-GNQ` Equatorial Guinea, `481-GAB` Gabon, `420-GMB` Gambia, `452-GHA` Ghana, `438-GIN` Guinea, `404-GNB` Guinea-Bissau, `450-LBR` Liberia, `432-MLI` Mali, `435-MRT` Mauritania, `436-NER` Niger, `475-NGA` Nigeria, `484-COG` Republic of the Congo, `x-SHN` Saint Helena, `403-STP` São Tomé and Príncipe, `433-SEN` Senegal, `451-SLE` Sierra Leone, `461-TGO` Togo.

**East & Southern Africa** (`africa-es`, 30): `540-AGO` Angola, `u-BOPHUTHATSWANA` Bophuthatswana, `571-BWA` Botswana, `516-BDI` Burundi, `u-CISKEI` Ciskei, `581-COM` Comoros, `522-DJI` Djibouti, `531-ERI` Eritrea, `530-ETH` Ethiopia, `501-KEN` Kenya, `570-LSO` Lesotho, `580-MDG` Madagascar, `553-MWI` Malawi, `590-MUS` Mauritius, `x-MYT` Mayotte, `541-MOZ` Mozambique, `565-NAM` Namibia, `585-REU` Réunion, `517-RWA` Rwanda, `591-SYC` Seychelles, `520-SOM` Somalia, `u-SOL` Somaliland, `560-ZAF` South Africa, `572-SWZ` Swaziland, `510-TZA` Tanzania, `u-TRANSKEI` Transkei, `500-UGA` Uganda, `u-VENDA` Venda, `551-ZMB` Zambia, `552-ZWE` Zimbabwe.

**Asia** (`asia`, 27): `700-AFG` Afghanistan, `771-BGD` Bangladesh, `760-BTN` Bhutan, `835-BRN` Brunei, `811-KHM` Cambodia, `710-CHN` China, `860-TLS` East Timor, `x-HKG` Hong Kong, `750-IND` India, `850-IDN` Indonesia, `740-JPN` Japan, `812-LAO` Laos, `x-MAC` Macau, `820-MYS` Malaysia, `781-MDV` Maldives, `712-MNG` Mongolia, `775-MMR` Myanmar, `790-NPL` Nepal, `731-PRK` North Korea, `770-PAK` Pakistan, `840-PHL` Philippines, `830-SGP` Singapore, `732-KOR` South Korea, `780-LKA` Sri Lanka, `713-TWN` Taiwan, `800-THA` Thailand, `816-VNM` Vietnam.

**Oceania** (`oceania`, 27): `x-ASM` American Samoa, `900-AUS` Australia, `x-CXR` Christmas Island, `x-CCK` Cocos (Keeling) Islands, `x-COK` Cook Islands, `950-FJI` Fiji, `960-PYF` French Polynesia, `x-GUM` Guam, `970-KIR` Kiribati, `983-MHL` Marshall Islands, `987-FSM` Micronesia, `971-NRU` Nauru, `930-NCL` New Caledonia, `920-NZL` New Zealand, `x-NIU` Niue, `x-NFK` Norfolk Island, `x-MNP` Northern Mariana Islands, `986-PLW` Palau, `910-PNG` Papua New Guinea, `x-PCN` Pitcairn Islands, `990-WSM` Samoa, `940-SLB` Solomon Islands, `x-TKL` Tokelau, `972-TON` Tonga, `973-TUV` Tuvalu, `935-VUT` Vanuatu, `x-WLF` Wallis and Futuna.
<!-- END regions -->
