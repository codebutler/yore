# Phone-directory census: regional brief (binding)

You are adding a **phone-directory and business-directory** dimension to the
world census of 1980–2007 map data, for the entities of ONE region. Each
entity's file is `/tmp/claude/census-phonebooks/research/world-census/findings/<id>.json`.
You write ONLY its `directories` block (and `problems` entries with category
`directories`) through `/tmp/claude/pbtools/dirlib.py`. Never touch anything
else: not other files, not other regions' entities, not the map `sources`.
Do not commit, push, build the report or run seed scripts; the lead does.

The schema is `DirectorySource` / `Directories` in
`research/world-census/types.ts` (read it first) and `checkDirectories` in
`schema.ts`. The US entry (`findings/2-USA.json` → `directories`) is the worked
example. Validate each entity with `dirlib.validate("<id>")` after writing it.

## What to find, per entity, 1980–2007

Digital phone-directory and business-directory **products and data**:
national phone books on CD-ROM/DVD/floppy (e.g. D-Info, KlickTel,
DeTeMedien Telefonbuch, Tele-Info, Annuaire/France Télécom CD, BT PhoneDisc,
Infobel, CD-foon gids, Telefonbok-CD, Japanese 電話帳 CDs), business
directories (Kompass on CD, Yellow Pages / Gelbe Seiten / Pages Jaunes /
Pagine Gialle CDs, Dun & Bradstreet country discs), Minitel/videotex and early
online directories (Annuaire électronique 3611, Bildschirmtext), and
government business registers with addresses (trade registers, statistical
business registers released as data). For each: publisher, edition year,
data vintage, business / residential / mixed, record counts (only from a cited
page, else null with basis "unknown"), fields (classification, geocodes, fine
postcode, house numbers, fax), format, decode "not-decoded" (or
"not-applicable" for an online service), and whether a copy is obtainable today.

## Binding rules

1. **Business listings only.** Residential directory contents are personal
   data. Record that a residential or mixed product EXISTS (name, publisher,
   year, counts as published), but never fetch, open, print, log or store a
   residential record. **Catalogue records and file listings only: never read
   the contents of a disc image or data file, not even a byte range.** (Last
   time a byte-range read of a mixed disc printed residential fragments.)
   Never download a disc image.
2. No logins, no accounts. No OpenStreetMap.
3. Read robots.txt (User-Agent `Mozilla/5.0 (compatible)`) before the first
   request to any new host. A disallowed path is not fetched: record it as a
   `manual` item (reason `robots`) or a `problem`. Never evade a bot challenge
   (Cloudflare, CAPTCHA, JS check): record it (`bot-challenge`) and move on.
4. **archive.org only through `/tmp/claude/pbtools/ia.py`** (`ia.py search
   '<query>' [rows]`, `ia.py meta <identifier>`). It holds a global lock so
   every process shares one request at a time, ≥2.5 s apart, with backoff.
   Never call archive.org any other way. Wikipedia only through
   `/tmp/claude/pbtools/wp.py <lang> '<Title>' [maxchars | --grep <regex>]`
   (article pages; /w/ and /api/ are robots-disallowed). Other hosts: at most
   one request every 2 s, honour Crawl-delay.
5. **Web search is a shared, scarce budget: at most 8 WebSearch calls for your
   whole region.** Prefer archive.org, Wikipedia articles, national-library
   catalogues that allow robots (DNB SRU `https://services.dnb.de/sru/dnb`,
   BnF SRU `https://catalogue.bnf.fr/api/SRU`, check robots first), DataCite
   (`https://api.datacite.org/dois?query=…`).
6. **No products from memory.** Every product needs at least one evidence URL
   you fetched in this session (an IA item page/metadata, a Wikipedia article,
   a catalogue record). If you only know of it from recall and cannot find a
   page, do not record it (you may mention it in the entity note as an
   unconfirmed lead). Licences are recorded when known, never decisive.
7. Availability: `downloadable` = an archive.org item (url = details page,
   checked today, method "IA metadata: <file name>, <bytes> B"); `manual` =
   exists but a person must fetch (robots, challenge, purchase, size) with a
   `manual` item; `account` = login; `lost` = only citations survive;
   `unknown` = not confirmed. `downloadable`/`manual`/`account` need url and
   checked. Something sold today or on request → `manual` with a manual item
   whose note says "purchase" or "on request".
8. **Record every search, including empty ones** (`dirlib.search`, result
   `hit`/`none`/`blocked`; a hit names its product ids). A search that fails
   after retries also goes in `dirlib.problem` (host, query, error, attempts
   like `"2026-11-25T14:05Z HTTP 403"`).
9. Every entity ends `found` (≥1 product) or `none-found` (≥1 agent search
   that ran with no hit). Search in English AND each of the entity's
   languages (`entities.json` `langs`); use its period names (`names`). A
   dependency or small territory whose listings were in its sovereign's
   national directory (Guernsey in BT's, Réunion in France's) may be
   `none-found` with `coveredBy: ["<sovereign id>"]` and a note, but still
   record the search you made for it. A multi-country product (Infobel,
   Kompass Europe) is recorded in each country it covers, with the same
   `globalId`.

## Lessons from the pilot region (binding)

- **Sandbox:** every network command needs `allowed_domains` (archive.org,
  the Wikipedia language hosts, each catalogue host); without it the request
  is refused. ia.py and wp.py now use curl and fail fast on a refusal.
- **robots.txt first, in its own command,** and read the answer before any
  request to that host. Never fetch a page in the same command as its host's
  robots.txt; a 403 or error on robots.txt means do not fetch that host.
- Only `ia.py` for archive.org (no direct curl), only `wp.py` for Wikipedia.
- Add `AND mediatype:(software OR data)` to ia.py searches (titles alone are
  swamped by unrelated items).
- National-library SRU (DNB, BnF, then others whose robots allow it) found
  more than WebSearch: use it before WebSearch.
- A disc held only by a national library (on-site consultation) is
  `manual`, reason `other`, note "library copy, on-site".
- `wp.py` has no search; a guessed title that 404s is a `none` search, not a
  problem.

## Inputs already gathered (read these first; do not repeat them)

- `/tmp/claude/pbtools/sweep/candidates.tsv`: the deduplicated, de-junked
  candidate items from the term sweep (identifier, title, date, bytes). Start here.
- `/tmp/claude/pbtools/sweep/global.tsv`: archive.org term sweep, many
  languages. Lines: `<lang>|<term>\t<identifier>\t<title>\t<mediatype>\t<date>\t<bytes>`
  (a `numFound=` line heads each query). It may still be growing.
- `/tmp/claude/pbtools/sweep/perentity.jsonl`: one archive.org query per
  entity (its names × directory terms in its languages), still growing.
  **You record it yourself** in each of your entities as search id
  `dir-ia-entity` (where "archive.org advancedsearch (software and data
  items)", the line's query, language "en", result hit/none after you review
  its candidates). If an entity's line has not appeared by the time you reach
  it, run the equivalent query through ia.py and record that. (If the lead
  already preloaded `dir-ia-entity`, replace it after review.)
- `docs/superpowers/specs/atlas-cdrom-catalogue/*.md` in
  `/tmp/claude/census-phonebooks`: the CD-ROM catalogue, with phone-directory
  rows (grep `| H` rows and phone/telefon/annuaire …). Treat them as leads:
  confirm each with its IA item or a page before recording.
- Existing map-census sources that are really directories
  (`sources[]` ids like `canada-phone-1994`, `cat-2000-bt-phone-disc-1-0-millennium`,
  `cat-1990-cd-foon-gids-…`, `phonedisc-au-1994`): record them as products
  too, with `sameAs: "<that source id>"`.

## Python usage

```python
import os, sys; os.environ["DIR_REGION"] = "<region id>-dir"
sys.path.insert(0, "/tmp/claude/pbtools"); import dirlib as d
d.product("220-FRA", dict(id="fr-annuaire-cd-1995", name="…", publisher="…",
  medium="cd-rom", listings="mixed", edition=1995,
  years=[{"from":1995,"to":1995,"basis":"release"}],
  records=d.records(total=None, basis="unknown"),
  fields=d.fields(classification="yes", note="NAF"),
  format="disc image", decode="not-decoded",
  availability=d.avail("downloadable", "https://archive.org/details/…", "IA metadata: X.iso, 650000000 B"),
  evidence=[{"url":"https://archive.org/details/…","note":"IA item"}],
  languages=["fr"], licence="commercial"))
d.search("220-FRA", dict(id="fr-dir-wp-1", where="fr.wikipedia: Annuaire électronique",
  query="Annuaire électronique (Minitel 3611)", language="fr", result="hit", sources=["…"]))
d.state("220-FRA", "found")
d.validate("220-FRA")
```

Product ids: `<iso2 lowercase>-<short-slug>`, unique in the file and not equal
to any map source id there.

## Report back (concise)

Per entity: state and product count. Per region: products obtainable
(downloadable or manual) vs not. Top finds (with record counts if known).
Every manual item added. Searches that failed (problems). WebSearch calls used.
