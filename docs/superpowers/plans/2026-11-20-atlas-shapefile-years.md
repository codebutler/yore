# Atlas: Shapefile TIGER/Line Years (2007–2025) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add one routable, CD-sized Atlas edition for every TIGER/Line Shapefile year from 2007 to 2025. Build 2010 and 2020 first. Read the shapefiles with our own strict reader into the chain model the street build already uses.

**Architecture:** A new per-county reader (`county-shp.ts`) turns a county's EDGES, FEATNAMES, ADDR and FACES layers into the same `AssembledCounty` value that `assembleCounty` makes from RT records. Everything after that point is shared and unchanged: buckets, the street pass, the graph, addresses, places and highways. Per-year differences live in one data table (`shp-years.ts`): the tree shape, the file prefix, the field names and the TNID presence. They never live in a branch on the year. MTFCC codes go through a new class table next to the CFCC one. One build-time lever (`dpMeters`) and a hard 650 MiB gate keep every disc on a CD.

**Tech Stack:** Bun and TypeScript (strict, `.ts` import extensions), `bun test`, the shared DBF/SHP/PRJ readers in `scripts/atlas/shp/`, `unzip`, `curl` and `xorriso`. CI runs GitHub Actions `workflow_dispatch` on the self-hosted lima `heavy` runner. Browser checks use agent-browser.

**Spec:** `docs/superpowers/specs/2026-11-18-atlas-complete-the-years-design.md`, Roadmap item 3. Its "Decisions on the open questions (2026-11-18)" section is binding. The disc format is `docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md` ("street", FORMAT_VERSION 3). Operational rules are in `.claude/rules/disc-packages.md`.

**Base.** This branch (`atlas-shp-years`) is cut from **`origin/atlas-history` at 274f37f3c**, because PR #2450 (the history disc, which adds `scripts/atlas/shp/`) had not merged when this plan was written. `origin/atlas-history` already contains `main` through #2448, the memory-bounded graph build. Rebase onto `origin/main` once #2450 merges, before Task 1's first commit if that is possible.

## Global Constraints

- **Every year fits a 650 MiB CD [O]:** the ISO must be ≤ **681,574,400** bytes. The build exits 1 above it unless `--allow-oversize` is given, and that flag is for measurement only. A disc built with that flag is never published.
- **No logins [O].** Skip anything that is not easily downloadable [O]. **Respect each site's robots.txt and use a generic User-Agent [O]**: the existing `USER_AGENT` (`uchicago.ts`) for UChicago, and the existing Census `CURL` arguments.
- **Nothing is published without the owner's go-ahead, edition by edition [O].** The first publish subset is 2010 and 2020 (with 2000 and the fixed-width years from earlier phases).
- **Existing discs must not change.** After every change to a shared module, the statewide CT 1992, 2000 and 2006 street builds reproduce `test-fixtures/tiger/pins/atlas-{1992,2000,2006}-ct-street.json` (`compare-pin` prints `identical`), and the pmtiles pins and `test-fixtures/atlas-1992-ct.iso` still reproduce.
- **No change to `scripts/lib/iso-builder.ts`** (spec, "iso-builder auto-publish").
- **Strict readers.** A malformed record, an unknown MTFCC on a road edge, a `.prj` other than the exact NAD83 GEOGCS above, a deleted DBF record, a shape type other than PolyLine in EDGES, a multipart road edge, or a coordinate off the microdegree grid fails the build, naming the file and record. A national build lists every unknown MTFCC once at the end, as `unknownCfcc` does today.
- **Per-year differences are table rows** (`SHP_YEARS`), never `if (year === …)`. A year with no row does not build: lookup throws.
- **Paths only from listings**, never constructed. UChicago is read first, at no more than 4 requests in parallel. Census is the sampled sha256 oracle: 10 files per year, sequential, with backoff. 2025 is Census-only and sequential.
- **Mirror** for these years: `/Volumes/mediaz/Data/GIS/tiger-sources` (`NAS_MIRROR`), passed as `--mirror`. An unmounted volume is refused before anything is written.
- **Do not probe `/Volumes` or run `find /` in an agent shell**: both hung while this plan was being written. Use the mirror tool's own mount check.
- **Datum:** NAD83 on file and on the disc, with no shift. A shapefile year's `datumFor` is NAD83.
- **Environment.** Run targeted tests only (`bun test <paths>`). Before each commit run `bun run lint` and `bun run format:check`, and run `bun run typecheck` before each task's last commit. Stage files by explicit path. End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use at most one agent-browser session and close it afterwards. Open URLs with `?user=X&saver=0&welcome=0`. Do not commit `blog/feed.xml` or `apps/help/sdk-index.json`. Builds and dev servers may need an unsandboxed shell.

### Rulings (spec conflicts this plan settles)

1. **Node identity stays the coordinate.** The shared model joins chains by microdegree endpoint. TNID is 1:1 with that endpoint in both measured years, so TNID becomes an assertion: a county where one TNID has two endpoints, or one endpoint has two TNIDs, counts each case in `quirks["tnid-coordinate"]` and does not fail. A year without TNID (2007 FE) skips the check. This replaces the spec's "the build uses TNID".
2. **The code system is per build, not per chain.** `TigerChain.cfcc` keeps its name and holds the code: a CFCC (`A41`) or an MTFCC (`S1400`). A disc never mixes the two. `codeClass(code, route)` dispatches on the code's shape: `^S\d{4}$` is MTFCC, anything else is CFCC. `mergeDuplicate` uses it. `meta.tiger.codes = "mtfcc"` is written **only** on shapefile discs; absent means CFCC, so RT discs keep their sha256. `<iso>.json` writes the code counts as `byMtfcc` on shapefile discs and `byCfcc` on RT discs. Renaming the field in every module would be churn with no change in behaviour.
3. **The MTFCC class table is the spec's, with three corrections:**
   - S1640 maps to class `A6`. There is no `A64` class; A64 is a CFCC code whose class is A6.
   - S1750 ("Internal Census Bureau use") is drawn-only.
   - S1720, S1730, S1820 and S1830 are drawn-only.
   - Full table: S1100 → A1; S1200 → A2 when the route kind is I or US, else A3; S1400 → A4; S1630 → `ramp`; S1640 → A6; S1500, S1710, S1720, S1730, S1740, S1750, S1780, S1820, S1830 → null (drawn, not routed). S1740 stays drawn per decision 7.
4. **What counts as a road edge.** An edge is a road when `ROADFLG = Y`. Its code is the edge's MTFCC when that is `S1…`; otherwise the primary FEATNAMES row's MTFCC when that is `S1…`; otherwise it is counted in `quirks["road-without-s-code"]` and left out. In Middlesex the first case covers every road edge.
5. **No ferries on shapefile editions.** The ferry crossing is `L4165`, not a road (`ROADFLG = N`), and is not read. Help says so.
6. **Field names differ by year,** so `SHP_YEARS` carries a field map per year. `DIVROAD` and `DECKEDROAD` are not read, so their absence (DIVROAD is gone in 2020) never fails a build. The required fields are exactly those `county-shp.ts` reads.
7. **County names come from the national COUNTY layer** (`tl_<y>_us_county*`, `NAME`), and place and cousub names from the per-state layers (`NAME`, which has no legal suffix). **Shapefile discs carry no landmarks** in this phase: the spec's layers have no landmark source, and POINTLM is Point-typed, which `shp.ts` does not read. Find still lists towns, counties and ZIPs.
8. **Side geography comes from FACES.** A side whose `TFID` is not in this county's FACES belongs to the neighbouring county: its state, place and cousub stay blank, and `mergeDuplicate` fills them from that county's copy, as it already does for RT boundary chains. The order of ADDR ranges is all L rows, then all R rows, each in file order.
9. **Missing layer files.** EDGES and FACES are required for every county the EDGES listing names. A county absent from the FEATNAMES or ADDR listing has zero names or ranges, and the build logs `(0 records)`. A listed file that cannot be fetched or read fails the build.
10. **The tree shape is code; the year values are data.** Task 2 writes both tree readers: nested (2007–2009) and flat (2010–2024, including 2010's `2010/` subdirectory). Task 9 then adds years as rows only. 2025 uses the existing `--source census` path.
11. **One size lever, in a fixed order; then stop and report.** `dpMeters` defaults to the shared `STREET_DP_METERS` (4), so the pins hold.
    - A year over the cap at 4 m is rebuilt at 8 m. The measured point reduction for 2010 is 0.84×.
    - A year still over at 8 m is not shipped. Its measured part sizes go to the owner. The owner's options are leaving S1740 out of drawing (reverses decision 7), address-alternate references (a format change) or a 700 MB CD-R.
    - The chosen `dpMeters` is a `SHP_YEARS` row value, recorded in `<iso>.json` as `levers`.
12. **The fixture clip is the town of Haddam** (COUSUB 35230), the same in every year. In 2022 and later it lies in county 09130. The clip holds 1,805 edges in 2010 and 1,606 in 2020. It contains CT 9 (S1100) with its ramps, so limited access is in the fixture.
13. **Encoding comes from each file's `.cpg`.** No `.cpg` means Latin-1 (2010 has none); `UTF-8` means UTF-8 (2020). This is `encodingFromCpg`, unchanged. The spec's "character data in Latin-1" holds only for the early years.
14. **Two PRs.** PR A is Tasks 1–8 (2010 and 2020). PR B is Tasks 9–10 (the other 17 years and the workflow). Each carries its own blog post. Catalog rows for unpublished discs read "Not published yet" (the phase 0–1 ruling 10), so either PR can merge before publishing.

## Review Focus

1. **Text encoding by year.** 2010 has no `.cpg` (Latin-1) and 2020 is UTF-8. A name with a non-ASCII letter (Puerto Rico is out of scope, but New Mexico's and Louisiana's names are not) must read the same as the source in both. Test in Task 5: a hand-built DBF with "Peñasco" in each encoding.
2. **Listings at the 1,000-entry cap.** A flat layer directory lists about 3,234 files, over the UChicago API's cap. Listing must use per-state prefixes (`EDGES/tl_2010_48`; Texas has 254). A listing that returns exactly 1,000 entries must throw, never be truncated silently. Test in Task 2.
3. **Malformed geometry.** A road edge with two parts, a coordinate off the microdegree grid, or a record whose `.shp` and `.dbf` counts disagree fails with the file and record named. Tests in Task 5.
4. **The largest counties in memory.** The DBF and SHP are read whole. Los Angeles (06037) or Cook (17031) EDGES and FACES, with `ATLAS_POOL` counties in flight, must stay inside the 4,500 MiB container. Measured in Task 8; the build's `[atlas-mem]` worst-county line names the county.
5. **An unknown or undocumented code nationally.** An S code outside the 14 (such as S1810 or S2000), or a `ROADFLG = Y` edge with a non-S code and no S-coded primary name, must be listed once at the end of a national build, never dropped silently. Tests in Tasks 1 and 5; the national survey in Task 8 reports them.

---

## Measurements taken for this plan (2026-11-20)

These were taken from the network and from files downloaded into `$TMPDIR`. Nothing is committed.

**National download sizes.** These are sums of the Census Apache listings' rounded sizes (`www2.census.gov/geo/tiger/TIGER<y>/<LAYER>/`, one listing per layer, fetched sequentially). The file counts include Puerto Rico and the Island Areas (91 files in EDGES), so the 50 states plus DC hold 3,143 counties in both years. Expect the real totals to be within about 1% of these.

| Year | EDGES | FACES | FEATNAMES | ADDR | Total | CT (8 counties) |
|---|---|---|---|---|---|---|
| 2010 | 11.68 GB (3,234 files) | 11.59 GB (3,234) | 1.30 GB (3,233) | 0.60 GB (3,221) | **25.2 GB** | 111 MB |
| 2020 | 11.38 GB (3,234) | 10.78 GB (3,234) | 1.16 GB (3,234) | 0.56 GB (3,221) | **23.9 GB** | 101 MB |

- FACES is about 46% of each year, almost all of it polygon `.shp` that this build never reads. The owner ruled that FACES is kept.
- 19 years at roughly this size come to **about 450–480 GB on the NAS**, at the top of the spec's 200–475 GB estimate.
- The per-state PLACE and COUSUB files and the one national COUNTY file are extra; Task 2 measures them.

**Trees** (UChicago listing API, `tiger/TIGER<y>/`):
- 2007FE, 2008 and 2009 are nested: `<ss>_<STATE>/<ssccc>_<Name>/`. 2007's county directories are `09007_Middlesex/` with the prefix `fe_2007_`; 2008's and 2009's are `09007_Middlesex_County/` with the prefix `tl_<y>_`.
- 2010–2024 are flat: `EDGES/`, `FEATNAMES/`, `ADDR/`, `FACES/`, `PLACE/`, `COUSUB/` and `COUNTY/`. 2010 alone puts the place, cousub and county files under a `2010/` subdirectory.
- **UChicago has no 2025**, so 2025 comes from Census, sequentially.
- **From 2022, Connecticut's counties are planning regions 09110–09190.** 09007 is gone, and Haddam lies in 09130.

**robots.txt.** `www2.census.gov/robots.txt` has no `User-agent: *` group: it only names specific crawlers. `datamirror.lib.uchicago.edu` and the r2.dev host serve no robots.txt (404). So both allow us, with a generic User-Agent and the existing rate limits.

**Schemas** (Middlesex CT 09007, read with `scripts/atlas/shp/dbf.ts`):

| Layer | 2010 (no `.cpg`, so Latin-1) | 2020 (`.cpg` = `UTF-8`) |
|---|---|---|
| edges, 25,111 / 21,068 records | `STATEFP COUNTYFP TLID TFIDL TFIDR MTFCC FULLNAME SMID LFROMADD LTOADD RFROMADD RTOADD ZIPL ZIPR FEATCAT HYDROFLG RAILFLG ROADFLG OLFFLG PASSFLG DIVROAD EXTTYP TTYP DECKEDROAD ARTPATH PERSIST GCSEFLG OFFSETL OFFSETR TNIDF TNIDT` | the same **without `DIVROAD`** |
| featnames | `TLID FULLNAME NAME PREDIRABRV PRETYPABRV PREQUALABR SUFDIRABRV SUFTYPABRV SUFQUALABR PREDIR PRETYP PREQUAL SUFDIR SUFTYP SUFQUAL LINEARID MTFCC PAFLAG` (**no `RTTYP`**) | the same |
| addr | `TLID FROMHN TOHN SIDE ZIP PLUS4 FROMTYP TOTYP ARID MTFCC` | the same |
| faces | `TFID … STATEFP10 COUNTYFP10 … COUSUBFP10 … PLACEFP10 …` (the 2010 geography is suffixed `10`; the `00` columns are 2000's) | `TFID … STATEFP COUNTYFP … COUSUBFP … PLACEFP …` (unsuffixed) |
| place (per state) | `tl_2010_09_place10`: `STATEFP10 PLACEFP10 NAME10 NAMELSAD10 LSAD10 …` | `tl_2020_09_place`: `STATEFP PLACEFP NAME NAMELSAD LSAD …` |
| cousub (per state) | `tl_2010_09_cousub10`: `STATEFP10 COUNTYFP10 COUSUBFP10 NAME10 …` | `tl_2020_09_cousub`: `STATEFP COUNTYFP COUSUBFP NAME …` |
| `.prj` (both years) | `GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["Degree",0.017453292519943295]]` | identical |

**Road edges** (`ROADFLG = Y`; in both years this matched exactly the edges with an `S1…` MTFCC):

| MTFCC | 2010 | 2020 |
|---|---|---|
| S1400 | 13,481 | 12,121 |
| S1200 | 2,244 | 2,152 |
| S1740 | 1,285 | 944 |
| S1500 | 524 | 427 |
| S1100 | 362 | 412 |
| S1750 | 242 | 145 |
| S1630 | 171 | 229 |
| S1710 | 14 | 14 |
| S1640 | 10 | 9 |
| S1780 | 9 | 13 |
| **Total** | **18,342** | **16,466** |

More measured facts from the same county:
- ADDR TLIDs: 0 of 20,131 (2010) and 0 of 17,045 (2020) are missing from EDGES or sit on a `ROADFLG ≠ Y` edge.
- FEATNAMES `PAFLAG`: 2010 has P 20,579 and A 3,305; 2020 has P 18,586 and A 3,303. In 2020, 3,942 P rows have a blank `NAME`: every unnamed edge has one. A blank P row means "no name".
- ADDR `FROMTYP`/`TOTYP` = `I`: 2010 has 4,892/5,197 of 20,131 rows; 2020 has 3,831/4,115 of 17,045. `FROMHN` is not always digits: TLID 113904524 has `GA00`–`GA98`.
- **Coordinates are exact microdegrees**: 0 of 519,724 (2010) and 0 of 466,828 (2020) coordinate values are off the 1e-6 grid. **TNID and microdegree endpoint are 1:1**: in both years, no TNID has two coordinates and no coordinate has two TNIDs (18,703 and 15,822 nodes).
- **Against 2006 RT Middlesex** (14,665 road chains, 63,099 points; after Douglas–Peucker at 4 m, 47,033):
  - edges: 2010 has 1.25×, 2020 1.12×;
  - points after DP 4 m: 2010 1.31×, 2020 1.21×; after DP 8 m, 2010 has 0.84× its DP-4 m points;
  - address ranges: 2010 1.07×, 2020 0.90×.
- **Names.** The FEATNAMES → `Feature` mapping in Task 5 gives the same `displayName` as 2006's RT primary for 9,331 of 9,857 shared TLIDs (2010) and 7,810 of 8,276 (2020). The route agrees for 185/186 (2010) and 133/142 (2020). The 2020 misses are real data changes: CT 17 ramps that are unnamed in 2020, and TLID 113905307 renamed Meriden Rd.

**Size forecast** (not a measurement). The CT 2006 street pin's parts (`streetsNames` is inside `streets`) split roughly 32% geometry, 45% address, 15% names and 7% graph and lines. Scaling each part by the ratios above, and starting from the owner's 2006 national street disc of 611 MB:
- 2010 comes to about 710 MB at DP 4 m and about 670 MB at DP 8 m;
- 2020 comes to about 630 MB at DP 4 m.

The one lever (DP) acts on about a third of the disc, so 2010 at 8 m has little margin.

The cap is 650 MiB = **681,574,400 bytes**. **2010 is expected to be over at the default**, so Task 8's lever ladder is the expected path, not a contingency.

**Documentation retrieved** (Census, sequential, generic UA):

| Year | Document | Size | sha256 | MTFCC S1 table | Imputed ranges |
|---|---|---|---|---|---|
| 2020 | `https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2020/TGRSHP2020_TechDoc.pdf` | 3,690,200 B | `33b68469cc654b3e4470adb8a30017436d1601c02b742b050919241af8884821` | PDF page index 130 (printed 119, Appendix E) | page index 61 |
| 2010 | `https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2010/TGRSHP10SF1.pdf` | 4,889,610 B | `5b8f9e3cbd9e0403c12b381bd53115c169baeacceba5838d1fadb8e2e5c34c88` | page index 214 | page index 117 |

- Both list the same 14 road codes: S1100, S1200, S1400, S1500, S1630, S1640, S1710, S1720, S1730, S1740, S1750, S1780, S1820, S1830.
- 2020 defines S1100 as "limited-access highways that connect to other roads only at interchanges and not at at-grade intersections"; 2010 says "generally".
- Both say an imputed range end has its FROMTYP/TOTYP "set to imputed value", and the 2020 doc gives that value as `"I"`.
- The ferry crossing is `L4165`, a Miscellaneous linear feature and not a road. Middlesex has none in either year.

## File map

**New:**
- `scripts/atlas/tiger/shp-years.ts` (+ `.test.ts`): `ShpYear`, `ShpYearSpec`, `SHP_YEARS` and `shpYear()`. Pure.
- `scripts/atlas/tiger/shp-paths.ts` (+ `.test.ts`): parses a year's listings into per-county layer paths, nested and flat. Pure.
- `scripts/atlas/tiger/county-shp.ts` (+ `.test.ts`): `assembleShpCounty` and `readShpNames`. Pure.
- `scripts/atlas/tiger/shp-fixture.ts`: reads the committed Haddam clip for tests.
- `scripts/atlas/tiger/fetch-shp-fixture.mjs`: writes the clip from a mirror.
- `scripts/atlas/tiger/dictionaries/mtfcc-2010.json` and `mtfcc-2020.json`: the transcribed S1 tables and the ADDR type codes, each with its source URL, sha256 and pages.
- `test-fixtures/tiger/09007-shp/<year>/`: gzipped clipped layers.
- `test-fixtures/tiger/pins/atlas-{2010,2020}-ct-street.json`.

**Modified:**
- `apps/atlas/tiger/classes.ts`: `mtfccClass`, `codeClass` and `UnknownMtfccError`.
- `scripts/atlas/tiger/county.ts`: exports `AssembledCounty`, `SideGeo` and `placeLocalities` (geography passed in); `mergeDuplicate` uses `codeClass`.
- `scripts/atlas/tiger/disc.ts`: `addAssembled`, `codes`, `dpMeters`, `CD_BYTES` and `discMeta({ codes })`.
- `scripts/atlas/tiger/quantize.ts` and `street-pass.ts`: `dpMeters` threaded through, defaulting to `STREET_DP_METERS`.
- `scripts/atlas/tiger/sources.ts`, `archive.mjs`, `mirror.mjs`, `expected-counties.ts` and `uchicago.ts`: shapefile years.
- `scripts/atlas/build-tiger-edition.mjs`: shapefile years.
- `scripts/atlas/tiger/sanity-report.ts`: `byMtfcc`.
- `apps/atlas/catalog.ts`, `sdk/system/packages/internal/registry.ts` and `apps/atlas/help.md`.
- `.github/workflows/atlas-vintage-disc.yml` and `.claude/rules/disc-packages.md`.

---

### Task 1: Shapefile year table and MTFCC classes, from the documentation

**Files:**
- Create: `scripts/atlas/tiger/shp-years.ts`, `scripts/atlas/tiger/shp-years.test.ts`, `scripts/atlas/tiger/dictionaries/mtfcc-2010.json`, `scripts/atlas/tiger/dictionaries/mtfcc-2020.json`
- Modify: `apps/atlas/tiger/classes.ts`, `apps/atlas/tiger/classes.test.ts`, `scripts/atlas/tiger/dictionaries.test.ts`

**Interfaces:**
- Produces, in `apps/atlas/tiger/classes.ts`:
  - `class UnknownMtfccError extends Error { readonly mtfcc: string }`
  - `const MTFCC_ROADS: Readonly<Record<string, "routed" | "drawn">>`: the 14 codes;
  - `function mtfccClass(mtfcc: string, route: Route | null): TigerClass | null`: throws `UnknownMtfccError` on an `S1…` code that is not in the table, and on any code that does not match `^S1\d{3}$`;
  - `function codeClass(code: string, route: Route | null): TigerClass | null`: `^S\d{4}$` goes to `mtfccClass`, anything else to `effectiveClass`.
- Produces, in `scripts/atlas/tiger/shp-years.ts`:
  ```ts
  export type ShpYear = 2007 | 2008 | 2009 | 2010 | 2011 | 2012 | 2013 | 2014 | 2015 | 2016 | 2017 | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025;
  export type ShpLayer = "edges" | "featnames" | "addr" | "faces";
  export interface ShpFields {
    faces: { tfid: string; state: string; county: string; place: string; cousub: string };
    place: { state: string; code: string; name: string };
    cousub: { state: string; county: string; code: string; name: string };
    county: { state: string; county: string; name: string };
  }
  export interface ShpYearSpec {
    year: ShpYear;
    root: string;                 // "TIGER2010/"
    tree: "flat" | "nested";
    prefix: string;               // "tl_2010" | "fe_2007"
    stateDirs?: { place: string; cousub: string; county: string }; // flat: "PLACE/2010/", "COUSUB/2010/", "COUNTY/2010/"
    uchicago: boolean;            // false for 2025
    tnid: boolean;
    fields: ShpFields;
    dpMeters: number;             // the shipped lever (ruling 11); 4 until Task 8 measures
    released: string | null;
  }
  export const SHP_YEARS: Partial<Record<ShpYear, ShpYearSpec>>;
  export function isShpYear(y: number): y is ShpYear;
  export function shpYear(y: number): ShpYearSpec;  // throws `TIGER/Line <y> shapefiles have no year row`
  export const TIGER_PRJ: string;                   // the exact GEOGCS string above
  ```
- The rows are 2010 and 2020 only, with the field names in the schema table above:
  - 2010 faces: `TFID STATEFP10 COUNTYFP10 PLACEFP10 COUSUBFP10`. Place: `STATEFP10 PLACEFP10 NAME10`. Cousub: `STATEFP10 COUNTYFP10 COUSUBFP10 NAME10`. County: `STATEFP10 COUNTYFP10 NAME10`.
  - 2020 uses the same names unsuffixed.
  - `stateDirs`: 2010 `PLACE/2010/`, `COUSUB/2010/`, `COUNTY/2010/`; 2020 `PLACE/`, `COUSUB/`, `COUNTY/`.
  - Both have `tnid: true`, `uchicago: true` and `dpMeters: 4`.

- [ ] **Step 1: Transcribe the dictionaries.** Download both PDFs (URLs above), check each sha256 against the table, and write `mtfcc-<year>.json`:
  - `{ year, source: { title, url, sha256 }, pagesAre: "PDF page index", pages: { mtfccS1, imputed } }`;
  - `roads: [{ code, name, definition }]`, verbatim, all 14;
  - `addrTypes: { "I": "<verbatim sentence>", "": "actual" }`.

  Do not commit the PDFs.
- [ ] **Step 2: Write the failing tests.**
  - `classes.test.ts`:
    - `mtfccClass("S1100", null)` is `"A1"`;
    - `S1200` with `{kind:"US"}` is `"A2"`, with `{kind:"S"}` is `"A3"`, and with null is `"A3"`;
    - `S1400` is `"A4"`, `S1630` is `"ramp"` and `S1640` is `"A6"`;
    - each of the nine drawn codes is null;
    - `S1810`, `S2000` and `s1400` throw `UnknownMtfccError`;
    - `codeClass("A41", null)` is `"A4"` and `codeClass("S1400", null)` is `"A4"`;
    - `MTFCC_ROADS` keys equal the `roads[].code` of both dictionaries, and the 2010 and 2020 code sets are equal.
  - `shp-years.test.ts`:
    - `shpYear(2011)` throws;
    - `shpYear(2010).fields.faces.place === "PLACEFP10"` and `shpYear(2020).fields.faces.place === "PLACEFP"`;
    - `TIGER_PRJ` equals the string in this plan, byte for byte.
  - `dictionaries.test.ts`: each `mtfcc-*.json` has a 64-hex sha256 and 14 roads.
- [ ] **Step 3: Run** `bun test apps/atlas/tiger/classes.test.ts scripts/atlas/tiger/shp-years.test.ts scripts/atlas/tiger/dictionaries.test.ts`. Expected: FAIL (missing exports).
- [ ] **Step 4: Implement** the exports above.
- [ ] **Step 5: Run** the same tests. Expected: PASS. Commit: `feat(atlas): MTFCC road classes and the shapefile year table`.

### Task 2: Shapefile listings, archive and mirror

**Files:**
- Create: `scripts/atlas/tiger/shp-paths.ts`, `scripts/atlas/tiger/shp-paths.test.ts`, `scripts/atlas/tiger/testdata/shp-listing-2010-ct.json`, `scripts/atlas/tiger/testdata/shp-listing-2007-ct.json`
- Modify: `scripts/atlas/tiger/sources.ts` (+ test), `scripts/atlas/tiger/archive.mjs`, `scripts/atlas/tiger/mirror.mjs`, `scripts/atlas/tiger/expected-counties.ts` (+ test), `scripts/atlas/tiger/uchicago.ts` (+ test)

**Interfaces:**
- Consumes: `ShpYearSpec`, `shpYear` and `isShpYear` (Task 1).
- Produces, in `shp-paths.ts`:
  ```ts
  export interface ShpCountyPaths { edges: string; faces: string; featnames: string | null; addr: string | null }
  export interface ShpStatePaths { place: string; cousub: string }
  /** The listing prefixes to ask for one state: flat → `<root><LAYER>/<prefix>_<ss>` per layer, each under the 1,000 cap; nested → `<root>` then the state dir, then each county dir. */
  export function shpListPrefixes(spec: ShpYearSpec, st: string): string[];
  /** Joins one state's listed names (full paths below `tiger/`) into county → layer paths and the state files; throws on a county with EDGES but no FACES, or a state with no place/cousub file. */
  export function shpStateFiles(spec: ShpYearSpec, st: string, paths: readonly string[]): { counties: Map<string, ShpCountyPaths>; state: ShpStatePaths };
  /** "tl_2010_09007_edges.zip" → { county: "09007", layer: "edges" }; null for any other name. */
  export function shpFileOf(spec: ShpYearSpec, name: string): { county: string; layer: ShpLayer } | null;
  export function shpCountyListPath(spec: ShpYearSpec, paths: readonly string[]): string; // the national tl_<y>_us_county*.zip
  ```
- Also produced:
  - `SourceYear` widens to include `ShpYear`, and `isSourceYear` follows it. `oracleSample` puts the Haddam county's EDGES file first (09007 before 2022, 09130 from 2022) by `shpFileOf`, falling back to the existing `countyOf` for RT names.
  - `archive.mjs` gains:
    - `memberBytes(zip: string, name: string): Promise<Uint8Array | undefined>`: `unzip -p`, raw bytes;
    - `openShpArchive({ source, year, net, log })`, returning `{ counties(st): Promise<string[]>, layers(st, c): ShpCountyPaths, state(st): ShpStatePaths, countyFile(): Promise<string>, get(path, file, check): Promise<string>, inPlace, manifest() }`. `get` is the existing function, shared.
  - `COUNTY_CHANGES` gains rows for 2010 and 2020 (below).

- [ ] **Step 1: Record two real listings as test data.**
  - `shp-listing-2010-ct.json`: the UChicago answers for `TIGER2010/{EDGES,FEATNAMES,ADDR,FACES}/tl_2010_09`, `TIGER2010/PLACE/2010/tl_2010_09`, `TIGER2010/COUSUB/2010/tl_2010_09` and `TIGER2010/COUNTY/2010/`.
  - `shp-listing-2007-ct.json`: `TIGER2007FE/09_CONNECTICUT/` and `…/09007_Middlesex/`.

  Use the existing curl and USER_AGENT, one request at a time.
- [ ] **Step 2: Write the failing tests.**
  - `shp-paths.test.ts`:
    - the 2010 CT listing gives 8 counties, and 09007's paths are `TIGER2010/EDGES/tl_2010_09007_edges.zip` and so on;
    - the state place path is `TIGER2010/PLACE/2010/tl_2010_09_place10.zip`, and the cousub path is the per-state `tl_2010_09_cousub10.zip`, not a per-county one;
    - a listing that drops 09007's FACES throws, naming 09007;
    - a county with no ADDR gives `addr: null`;
    - `shpListPrefixes(shpYear(2010), "48")` has one prefix per layer, each ending `_48`;
    - with a temporary 2007 row (`tree: "nested"`, `prefix: "fe_2007"`) the 2007 listing gives `TIGER2007FE/09_CONNECTICUT/09007_Middlesex/fe_2007_09007_edges.zip`.
  - `uchicago.test.ts`: a listing of exactly 1,000 entries for a shapefile prefix throws "may be truncated". This exists for RT; add the shapefile prefix case.
  - `expected-counties.test.ts`: `expectedCounties(2010, "02")` includes 02105, 02195, 02198, 02230 and 02275, and lacks 02201, 02232 and 02280; 2020 lacks 46113, 51515, 02270 and 02261 and has 46102, 02158, 02063 and 02066; both years total 3,143 over `ALL_STATES`.
  - `sources.test.ts`: `oracleSample` puts `TIGER2010/EDGES/tl_2010_09007_edges.zip` first.
- [ ] **Step 3: Run** `bun test scripts/atlas/tiger/shp-paths.test.ts scripts/atlas/tiger/uchicago.test.ts scripts/atlas/tiger/expected-counties.test.ts scripts/atlas/tiger/sources.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
  - The county changes against the 2002–2006 baseline, each with its date and reason, are:
    - 2010: AK −02201, −02232, −02280; +02105, +02230 (2007); +02195, +02198, +02275 (2008).
    - 2020: those, plus VA −51515 (2013); SD −46113 +46102 (2015); AK −02270 +02158 (2015); AK −02261 +02063 +02066 (2019).

    These were checked against the 2010 and 2020 EDGES listings while writing this plan (AK, 46113/46102, 51515 present or absent as listed; 91 non-state files in each). A listing that disagrees fails the guard. Fix the row, never the guard.
  - `RELEASE_ROOT` and `COUNTY_CHANGES` become `Partial<Record<SourceYear, …>>` with a throwing lookup (`releaseRoot(y)`, `countyChanges(y)`), because PR A has rows for 2010 and 2020 only. The RT years' values are unchanged.
  - `mirror.mjs --year 2010|2020` lists through `shpListPrefixes` and fetches all four layers per county, plus the state and national name files. The manifest uses the same layout and keys. A present-but-unlisted file is accepted once `unzip -l` shows its `.dbf`.
  - The mirror's oracle reads 10 sampled files from Census, one at a time.
- [ ] **Step 5: Run** the tests. Expected: PASS.
- [ ] **Step 6: Live check (local, NAS mounted).** Run `bun scripts/atlas/tiger/mirror.mjs --year 2010 --states 09 --mirror /Volumes/mediaz/Data/GIS/tiger-sources`, then the same for 2020.
  - Expected: exit 0, a manifest with 8 counties × 4 layers plus 2 state files plus 1 county file, and `censusChecked` set on the samples.
  - Record in the task report the bytes of the CT state files and of the national COUNTY file. These complete the mirror table.
  - Then rerun one CT 1992 build (Task 4's pin command). Expected: `identical`.
- [ ] **Step 7: Commit:** `feat(atlas): list and mirror TIGER/Line shapefile years`.

### Task 3: The Haddam fixture

**Files:**
- Create: `scripts/atlas/tiger/fetch-shp-fixture.mjs`, `scripts/atlas/tiger/shp-fixture.ts`, `scripts/atlas/tiger/county-shp.ts` (types only: `DbfInput`, `ShpCountyFiles`, as Task 5 lists them), `test-fixtures/tiger/09007-shp/{2010,2020}/{edges.shp,edges.dbf,edges.prj,featnames.dbf,addr.dbf,faces.dbf,place.dbf,cousub.dbf,county.dbf}.gz` (plus `.cpg` for 2020)
- Modify: `scripts/atlas/shp/testing.ts` (add `clipShp`)

**Interfaces:**
- Consumes: `clipDbf` (shp/testing.ts), `memberBytes` (Task 2) and `shpYear`.
- Produces:
  - `clipShp(bytes: Uint8Array, rows: readonly number[]): Uint8Array`: a valid PolyLine `.shp` of those records, renumbered from 1, with the bbox recomputed and the record bytes copied unchanged.
  - In `shp-fixture.ts`: `ctShpFiles(year: 2010 | 2020): ShpCountyFiles` and `ctShpNames(year): { place: DbfInput; cousub: DbfInput; county: DbfInput }`.
  - This task creates `county-shp.ts` holding only the `DbfInput` and `ShpCountyFiles` types (Task 5's Interfaces block gives them); Task 5 adds the functions.

- [ ] **Step 1: Write the failing test** in `shp/shapefile.test.ts`: `clipShp` of rows `[2, 0]` from a 3-record `writeShp` fixture reads back with `readShp` as 2 records (the third, then the first) with the bbox of those two.
- [ ] **Step 2: Run** `bun test scripts/atlas/shp/shapefile.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `clipShp`, then `fetch-shp-fixture.mjs --year <y> --mirror <root>`:
  - The clip is the edges whose `TFIDL` or `TFIDR` face has the cousub field (`fields.faces.cousub`) equal to `35230`.
  - The faces kept are those the clipped edges reference.
  - The FEATNAMES and ADDR rows kept are those whose TLID is clipped.
  - The place and cousub tables are the state's, unclipped. The county table is clipped to `STATEFP = 09`.
  - Everything is written gzipped.
- [ ] **Step 4: Run** the fetch for 2010 and 2020 against the NAS mirror. Expected record counts:

  | Year | edges | road edges | featnames | addr | faces |
  |---|---|---|---|---|---|
  | 2010 | 1,805 | 1,173 | 1,640 | 1,388 | 610 |
  | 2020 | 1,606 | 1,109 | 1,577 | 1,088 | 512 |

  Road edges by MTFCC:
  - 2010: S1100 46, S1200 128, S1400 915, S1500 29, S1630 21, S1740 29, S1750 5;
  - 2020: S1100 47, S1200 131, S1400 858, S1500 23, S1630 19, S1740 26, S1750 5.

  Each year's gzipped total must stay under 1.5 MB. If it does not, stop and report rather than committing.
- [ ] **Step 5: Run** the clip test (PASS). Commit the script, the readers and the fixture files: `test(atlas): Haddam CT shapefile fixtures for 2010 and 2020`.

### Task 4: Shared seams, no disc changes

**Files:**
- Modify: `scripts/atlas/tiger/county.ts`, `scripts/atlas/tiger/disc.ts`, `scripts/atlas/tiger/quantize.ts`, `scripts/atlas/tiger/street-pass.ts`, `scripts/atlas/tiger/datum.ts`, plus their tests

**Interfaces:**
- Consumes: `codeClass` (Task 1) and `ShpYear` (Task 1).
- Produces, in `county.ts`:
  ```ts
  export type AssembledCounty = ReturnType<typeof assembleCounty>;
  export interface SideGeo { stateL: string; stateR: string; countyL: string; countyR: string; placeL: string; placeR: string; cousubL: string; cousubR: string }
  export function placeLocalities(chains: TigerChain[], geo: ReadonlyMap<number, SideGeo>, places: ReadonlyMap<string, string>, cousubs: ReadonlyMap<string, string>, state: string, county: string, stats: CountyStats): Locality[];
  ```
  RT builds `geo` from RT1; the logic is unchanged.
- `mergeDuplicate` recomputes `cls` with `codeClass`. `sameClassCode(a, b)` is `a === b` for MTFCC codes, and `majorClassCode` returns null for them, so a disagreement throws.
- In `disc.ts`:
  - `type EditionYear = Vintage | ShpYear`;
  - `TigerDiscBuild` options gain `codes?: "cfcc" | "mtfcc"` (default `"cfcc"`) and `dpMeters?: number` (default `STREET_DP_METERS`);
  - `addAssembled(state: string, county: string, a: AssembledCounty): void`. `addCounty` becomes `assembleCounty` followed by `addAssembled`;
  - `discMeta({ …, codes?: "mtfcc" })` writes `tiger.codes` only when given;
  - `export const CD_BYTES = 681_574_400`.
- `StreetPassOptions.dpMeters?: number` reaches `finalPoints`/`planNudges` (`quantize.ts`, which uses `STREET_DP_METERS` today).
- `datumFor(year: EditionYear)` is NAD83 for every shapefile year.

- [ ] **Step 1: Pin first.** On this commit, before any edit, rebuild CT statewide 1992, 2000 and 2006 in street format: `bun scripts/atlas/build-tiger-edition.mjs --year <y> --states 09 --source dir:~/Library/Caches/pc/tiger-sources --out $TMPDIR/pins/atlas-<y>-ct-street.iso`. Run `bun scripts/atlas/tiger/compare-pin.ts $TMPDIR/pins/atlas-<y>-ct-street.iso.json test-fixtures/tiger/pins/atlas-<y>-ct-street.json`. Expected: `identical` three times. If not, stop: the pins are stale on this base.
- [ ] **Step 2: Write the failing tests.**
  - `county.test.ts`: `placeLocalities` with a hand-built `geo` (two chains inside place 47500, one boundary chain) gives one locality with `roads: 2`.
  - `disc.test.ts`:
    - `discMeta({ format: "street", …, codes: "mtfcc" }).tiger.codes === "mtfcc"`, and without `codes` the key is absent;
    - a street pass over `street-fixture.ts` with `dpMeters: 8` gives fewer geometry points than with the default, and with the default gives the same block bytes as before.
  - `county.test.ts`: `mergeDuplicate` of two `S1400` copies keeps `cls: "A4"`; `S1400` against `S1200` throws `duplicate copies differ in cfcc`.
- [ ] **Step 3: Run** `bun test scripts/atlas/tiger/county.test.ts scripts/atlas/tiger/disc.test.ts scripts/atlas/tiger/street-pass.test.ts scripts/atlas/tiger/datum.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the seams.
- [ ] **Step 5: Run** the tests plus `bun test scripts/atlas/tiger apps/atlas/tiger`. Expected: PASS. Rebuild the three CT street pins and the three pmtiles pins (`--format pmtiles --max-zoom 12`, compared with `atlas-<y>-ct.json`). Expected: `identical` six times.
- [ ] **Step 6: Commit:** `refactor(atlas): side geography, code classes and a DP lever as shared seams`.

### Task 5: The shapefile county reader

**Files:**
- Create: `scripts/atlas/tiger/county-shp.ts`, `scripts/atlas/tiger/county-shp.test.ts`

**Interfaces:**
- Consumes: `readShapefile`, `readDbf` and `encodingFromCpg` (`scripts/atlas/shp/`); `codeClass` and `UnknownMtfccError`; `chainRoute` and `parseRoute` (`apps/atlas/tiger/names.ts`); `placeLocalities`, `SideGeo`, `AssembledCounty`, `stripLsad` and `AssembleOptions` (Task 4); `ShpYearSpec` and `TIGER_PRJ` (Task 1); the fixture readers (Task 3).
- Produces:
  ```ts
  export interface DbfInput { dbf: Uint8Array; cpg: string | null }
  export interface ShpCountyFiles {
    edges: DbfInput & { shp: Uint8Array; prj: string };
    faces: DbfInput;
    featnames: DbfInput | null;
    addr: DbfInput | null;
  }
  export interface ShpNames {
    places: Map<string, string>;   // PLACEFP → NAME, this state
    cousubs: Map<string, string>;  // COUNTYFP + COUSUBFP → NAME, this state
    counties: Record<string, string>; // COUNTYFP → NAME, this state
  }
  export function readShpNames(spec: ShpYearSpec, state: string, files: { place: DbfInput; cousub: DbfInput; county: DbfInput }): ShpNames;
  export function assembleShpCounty(files: ShpCountyFiles, spec: ShpYearSpec, state: string, county: string, names: ShpNames, opts?: AssembleOptions): AssembledCounty;
  ```
- `AssembleOptions.unknownCfcc` collects unknown MTFCCs too: code → edges.
- The chain mapping:
  - `tlid` = `TLID`; `cfcc` = the road code (ruling 4); `cls` = `codeClass(code, chainRoute(primary, alts, { sc }))`.
  - `pts` = the one part's points as `[Math.round(x * 1e6), Math.round(y * 1e6)]`, in file order. The check: every `|v·1e6 − round(v·1e6)| ≤ 1e-6`, or the build throws.
  - **Features** come from FEATNAMES rows with a non-blank `NAME`: `dirp` = `PREDIRABRV`; `name` = `PREQUALABR`, `PRETYPABRV` and `NAME` joined by single spaces with blanks dropped; `type` = `SUFTYPABRV` and `SUFQUALABR` joined the same way; `dirs` = `SUFDIRABRV`. The `PAFLAG = P` row is the primary and `A` rows are alternates, in file order. A blank-name P row means `primary: null`.
  - `stateL`/`stateR` and the place and cousub codes per side come from FACES by `TFIDL`/`TFIDR` (ruling 8).
  - `ranges` come from ADDR rows by TLID, L rows then R rows, each in file order:
    - `from` = `FROMHN` and `to` = `TOHN` when both are all digits; otherwise the row counts in `skippedRanges`;
    - `imputed` = `FROMTYP === "I" || TOTYP === "I"`;
    - `zip` = `ZIP`; `place`/`cousub` = that side's FACES codes;
    - any `FROMTYP`/`TOTYP` value other than `""` or `"I"` throws.
- Stats:
  - `chains` = every EDGES record; `roads` = road edges; `routable` = road edges whose class is not null;
  - `byCfcc` = every EDGES record by MTFCC;
  - `quirks["tnid-coordinate"]` and `quirks["road-without-s-code"]` as in rulings 1 and 4;
  - `unnamedCodes` as in RT.
- Landmarks are `[]`. `counties` = `{ [county]: names.counties[county] }`.

- [ ] **Step 1: Write the failing tests** (`county-shp.test.ts`, on the Haddam clip).
  - 2010 `assembleShpCounty(ctShpFiles(2010), shpYear(2010), "09", "007", names)`:
    - `stats.roads === 1173`;
    - `stats.byCfcc.S1100 === 46`, and so on for the Task 3 table;
    - `stats.routable === 1173 − (29 + 29 + 5)`, which is `1110`;
    - no TNID quirks.
  - **Known chain, TLID 113902940:**
    - `cfcc: "S1400"`, `cls: "A4"`;
    - `primary: { dirp: "W", name: "Shore", type: "Dr", dirs: "" }`;
    - `pts.length === 9`, `pts[0]` equal to `[-72572542, 41421500]`;
    - `stateL === stateR === "09"`;
    - `ranges` equal to L (12→2, imputed), L (28→18, imputed), L (40→32, imputed), then R (29→23), R (39→37), R (19→11) and R (7→1), all with `zip: "06441"` and `imputed: false` on the R rows;
    - `skippedRanges === 0`.
  - The same TLID in 2020 has the same primary, class and point count.
  - The localities include `{ kind: "cousub", code: "35230", name: "Haddam" }` in both years.
  - Strict paths (hand-built inputs with `writeDbf`/`writeShp`; each throw names the file and record):
    - a `.prj` that differs from `TIGER_PRJ` by one character;
    - a two-part road edge;
    - a coordinate of `-72.5725425`;
    - an ADDR row whose TLID is not in EDGES (0 in Middlesex both years) throws; one on an edge that is not read as a road (a `road-without-s-code` edge, or `ROADFLG ≠ Y`) is counted in `quirks["addr-off-road"]` and dropped with that edge;
    - `FROMTYP = "X"`;
    - a FACES file missing `PLACEFP10` (2010 spec);
    - an `S1810` road edge throws `UnknownMtfccError` without `unknownCfcc`, and with it is counted and left out;
    - a `ROADFLG = Y` edge with MTFCC `R1011` and no S-coded primary name counts `road-without-s-code`.
  - Review Focus 3 also covers a `.shp`/`.dbf` record-count disagreement: `readShapefile` already throws it; add one case that reaches it through `assembleShpCounty` and names the county's EDGES.
  - Review Focus 1: a one-row FEATNAMES with NAME "Peñasco" reads back as "Peñasco" when written Latin-1 with no `.cpg`, and when written UTF-8 with `.cpg` = `UTF-8`.
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/county-shp.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `county-shp.ts`.
  - Check each layer's fields with `assertFields` against exactly the fields this reader reads, from `spec.fields` and the fixed EDGES/FEATNAMES/ADDR names, before the first row.
  - Read EDGES with `readShapefile({ accept: [3] })`, then require `crs.kind === "geographic"` and the raw `.prj` text equal to `TIGER_PRJ`.
- [ ] **Step 4: Run** the test. Expected: PASS. Also run a local report-only check against the full Middlesex county from the mirror (no test file): road edges 18,342 (2010) and 16,466 (2020). Put the numbers in the task report.
- [ ] **Step 5: Commit:** `feat(atlas): read a TIGER/Line shapefile county into road chains`.

### Task 6: Build a shapefile edition, with the CD gate

**Files:**
- Modify: `scripts/atlas/build-tiger-edition.mjs`, `scripts/atlas/build-tiger-edition.test.ts`, `scripts/atlas/tiger/disc.ts` (+ test, `cdVerdict`), `scripts/atlas/tiger/sanity-report.ts` (+ test)
- Create: `test-fixtures/tiger/pins/atlas-2010-ct-street.json`, `test-fixtures/tiger/pins/atlas-2020-ct-street.json`

**Interfaces:**
- Consumes: `openShpArchive` and `memberBytes` (Task 2); `assembleShpCounty` and `readShpNames` (Task 5); `TigerDiscBuild.addAssembled`, `CD_BYTES` and `discMeta({ codes })` (Task 4); `shpYear` (Task 1).
- Produces:
  - `--year 2010|2020` accepted; `--format pmtiles` refused for a shapefile year (exit 2, `shapefile years build the street format only`);
  - `--dp-meters N` (default `shpYear(y).dpMeters` for shapefile years, `STREET_DP_METERS` for RT years);
  - `--allow-oversize`;
  - `<iso>.json` gains `codes: "mtfcc"`, `levers: { dpMeters }` and `counts.byMtfcc` in place of `byCfcc` (RT records are unchanged);
  - the build exits 1 after writing `<iso>.json` when `bytes > CD_BYTES` and `--allow-oversize` is absent. It prints `atlas-<y>.iso is <n> bytes, over the 650 MiB CD (681,574,400)` and removes the ISO;
  - `sanity-report.ts`: `roadChains(byCode, codes)` counts `S1…` keys for MTFCC, and `DiscRecord` reads `byMtfcc` or `byCfcc`.

- [ ] **Step 1: Write the failing tests.**
  - `build-tiger-edition.test.ts`: argument checks with `--year 2010 --format pmtiles` (exit 2 and the message), and an oversize decision as a pure helper `cdVerdict(bytes, allowOversize): { ok: boolean; line: string | null }` exported from `disc.ts`: `cdVerdict(681_574_400, false).ok === true`, `cdVerdict(681_574_401, false).ok === false`, and `cdVerdict(681_574_401, true).ok === true`.
  - `sanity-report.test.ts`: two records, 2006 `byCfcc: { A41: 100 }` and 2010 `byMtfcc: { S1400: 125, R1011: 5 }`, give road chains 100 and 125, and 2010 is flagged `CHECK` (+25%).
- [ ] **Step 2: Run** `bun test scripts/atlas/build-tiger-edition.test.ts scripts/atlas/tiger/sanity-report.test.ts scripts/atlas/tiger/disc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement the shapefile path** in `main()`:
  - list the states through `openShpArchive`;
  - read the national COUNTY file once;
  - read each state's place and cousub files once, before its counties;
  - per county, fetch the four zips (check: the zip has the layer's `.dbf`), `memberBytes` each member, `assembleShpCounty`, then `build.addAssembled`;
  - log `(0 records)` for a null FEATNAMES or ADDR;
  - pass `codes: "mtfcc"` to `TigerDiscBuild` and `discMeta`.

  The RT path is unchanged. `builtFrom` reads `TIGER/Line Shapefiles <y>, states <s> (our reader; NAD83)`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Build CT statewide:** `bun scripts/atlas/build-tiger-edition.mjs --year 2010 --states 09 --mirror /Volumes/mediaz/Data/GIS/tiger-sources --out $TMPDIR/ct/atlas-2010-ct-street.iso`, and the same for 2020.
  - Expected: exit 0, `counts.counties === 8`, `codes: "mtfcc"`, and `unknownCfcc` empty.
  - Run `sanity-report` over the 2006 CT street pin and both new records; explain each `CHECK` in the task report.
  - Copy both `<iso>.json` to `test-fixtures/tiger/pins/`.
  - Rebuild once more and run `compare-pin`. Expected: `identical`, which proves the build is deterministic.
  - Rerun the six RT pins. Expected: `identical`.
- [ ] **Step 6: Commit:** `feat(atlas): build TIGER/Line 2010 and 2020 street discs, held to a CD`.

### Task 7: CT oracle, catalog rows and the browser check

**Files:**
- Modify: `apps/atlas/catalog.ts`, `apps/atlas/catalog.test.ts`, `sdk/system/packages/internal/registry.ts`, `apps/atlas/help.md`
- Test: `scripts/atlas/tiger/oracle-iso.ts` (run, no change expected), agent-browser

**Interfaces:**
- Consumes: the CT ISOs from Task 6.
- Produces:
  - `tigerShp(year: number, released: string | null, note: string | null): EditionSpec` in `catalog.ts`. It is `kind: "tiger-shp"`, `source: "TIGER/Line Shapefiles <year>"`, `datum: "NAD83"`, `routable: true`, `addresses: true`, `detail: "streets"` and `coverage: "Every county"`.
  - `EDITIONS` gains 2010 and 2020 in year order.
  - The registry gains `atlas-2010` and `atlas-2020`, shaped exactly like `atlas-1999` (`channel: true`, zero bytes and sha256, `version: 1`, `volumeName: "Atlas Data <year>"`).
  - `ROAD_ROWS`' `sub` reads `"TIGER/Line"` for every edition (unchanged).

- [ ] **Step 1: Run the oracle** on both CT discs: `bun scripts/atlas/tiger/oracle-iso.ts $TMPDIR/ct/atlas-2010-ct-street.iso`, and the same for 2020.
  - Expected: exit 0 at the existing bar (pairs within one tile identical, longer pairs within 1%; `STATEWIDE`).
  - On a failure, read the printed pair. If it strands at an at-grade S1100 (the spec's [U] that "not every S1100 is limited-access"), stop and report the pair with its TLIDs. Do not loosen the bar or add a per-year rule. A fix to the S1100 → A1 mapping is a table change that needs the owner.
- [ ] **Step 2: Write the failing tests** in `catalog.test.ts`:
  - `editionById("atlas-2010")?.kind === "tiger-shp"`;
  - `EDITIONS.map(e => e.year)` is ascending and includes 2010 and 2020;
  - the existing "catalog and registry agree, both ways" test covers the new rows;
  - Help contains the shapefile note: "From 2007 the Census Bureau published TIGER/Line as shapefiles; these editions class roads by MTFCC and carry no ferry routes."
- [ ] **Step 3: Run** `bun test apps/atlas/catalog.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the rows and Help.
  - Help's speeds table gains the MTFCC rows: S1100 60 mph, S1200 50 or 40 mph (by route), S1400 25, S1630 30, S1640 15. The speeds are `TIGER_MPH` by class.
  - Add the sentence above to the TIGER section.
- [ ] **Step 5: Run** `bun test apps/atlas`. Expected: PASS.
- [ ] **Step 6: Browser check.** Start `python3 dev-server.py <port>` in the background. Then, in one agent-browser session at `http://localhost:<port>/?user=Tester&saver=0&welcome=0`:
  1. Install the 2010 CT disc with `scripts/e2e/atlas-street-shot.ts` (`installEdition({ fixture: <served copy of $TMPDIR/ct/atlas-2010-ct-street.iso>, edition: "atlas-2010" })`, then `openAtlas({ year: 2010 })`).
  2. `setView({ lon: -72.54, lat: 41.47, scale: scaleForZoom(13) })`, which is Haddam.
  3. Screenshot. Enumerate and check from the PNG:
     - streets are drawn;
     - CT 9 is drawn as a primary road;
     - the timeline tick for 2010 is filled;
     - the card reads 2010 Edition;
     - no error dialog or BSOD is shown.
  4. Find "Haddam" and expect the town row. Plan directions from "W Shore Dr, Haddam, CT" to "Middletown, CT", and expect a route using CT 9 or CT 154 with a non-empty itinerary.
  5. Repeat steps 1–3 with the 2020 disc.
  6. For before/after, take the same view and timeline shots on the base commit (`git worktree add $TMPDIR/pc-ref origin/main`, second port). The 2010 tick is new; nothing else in Layers may differ.

  Surface the screenshots with `SendUserFile` and attach them to the PR with `gh --attach`.
- [ ] **Step 7: Commit:** `feat(atlas): 2010 and 2020 editions in the catalog`.

### Task 8: National 2010 and 2020 (controller, local; no publish)

**Files:**
- Modify: `scripts/atlas/tiger/shp-years.ts` (each year's measured `dpMeters`), `.claude/rules/disc-packages.md` (sizes and memory), `blog/2026-11-2x-…md` (via the `session-blog-post` skill)

**Interfaces:**
- Consumes: everything above.
- Produces: measured national `<iso>.json` for 2010 and 2020, and their `dpMeters` rows.

- [ ] **Step 1: Mirror nationally.** Run `bun scripts/atlas/tiger/mirror.mjs --year 2010 --states all --mirror /Volumes/mediaz/Data/GIS/tiger-sources`, then 2020.
  - Expected: exit 0, and a manifest total within 2% of the table at the top, less territories.
  - Any `STOP` halts that year until a human looks.
  - Record each year's real total bytes per layer.
- [ ] **Step 2: Survey before building.** Run a report-only script under `$TMPDIR` (not committed) over every county in the mirror. It counts, nationally and by county, every condition the strict reader would fail or count: road-edge MTFCCs outside the 14, `road-without-s-code`, multipart road edges, off-grid coordinates, ADDR TLIDs not in EDGES, `FROMTYP`/`TOTYP` values other than `""`/`I`, `.prj` texts other than `TIGER_PRJ`, `.cpg` values, and TNID/coordinate disagreements. It also lists the five largest EDGES and FACES DBFs.
  - Expected: none of the failing conditions (Review Focus 5). Any found go to the owner with their counties before building, so the national build never meets them one failure at a time.
- [ ] **Step 3: Build 2010 nationally at the default:** `ATLAS_PROGRESS=$TMPDIR/atlas-2010.log ATLAS_MEM_DEBUG=1 bun scripts/atlas/build-tiger-edition.mjs --year 2010 --states all --mirror /Volumes/mediaz/Data/GIS/tiger-sources --allow-oversize --dp-meters 4`. Record the bytes, parts, wall time and stages from `<iso>.json`.
- [ ] **Step 4: Apply the lever ladder** (ruling 11).
  - If the size is > 681,574,400 bytes, rebuild with `--dp-meters 8` (without `--allow-oversize`).
  - If that passes, set `SHP_YEARS[2010].dpMeters = 8`.
  - If it still fails, **stop**: report each part's bytes at 4 m and at 8 m to the owner, with the three options, and ship no 2010 disc.
  - Then do 2020 the same way. The forecast is about 630 MB at 4 m.
- [ ] **Step 5: Measure memory in the CI container.** Run `docker run --platform linux/arm64 --memory=4500m --memory-swap=4500m` on Ubuntu noble with Bun 1.4.2, the repo and the mirror mounted read-only. Build 2010 with its chosen `dpMeters`. Sample the cgroup's `anon` every 2 s (as `.claude/rules/disc-packages.md` describes).
  - Expected: exit 0 under 4,500 MiB. Record the peak `anon`, the kernel peak and the `[atlas-mem]` worst county (Review Focus 4).
  - If it is OOM-killed, lower `ATLAS_POOL` to 3 and rerun. Record the pool that fits as the workflow's `ATLAS_POOL` for shapefile years (Task 10).
- [ ] **Step 6: Statewide CT slice oracle.** Build CT alone again at the chosen `dpMeters`, and run `oracle-iso`. Expected: exit 0. Then run `sanity-report` over the national 2006 street record and the 2010 and 2020 records, and explain every `CHECK`.
- [ ] **Step 7: Record and stop.** Update `.claude/rules/disc-packages.md`'s TIGER section with:
  - the measured national sizes, per-layer mirror sizes and container memory;
  - the shapefile layout (layers per county, the year table, ruling 7's missing landmarks).

  Write the blog post with the `session-blog-post` skill, in this branch. Run the four gates (`bun run lint && bun run format:check && bun run typecheck && bun test <changed paths>`). Commit (`docs(atlas): national 2010 and 2020 shapefile builds measured`), push, and open PR A with the screenshots and sizes in the body.
- **Publishing (not a task):** waits for the owner's go-ahead, edition by edition. After it, use the workflow with `year=2010 source=uchicago publish=true`, or rclone from the local build per `disc-packages.md`. The first publish of each id needs `--no-check-dest`.

### Task 9: The other seventeen years, as rows

**Files:**
- Modify: `scripts/atlas/tiger/shp-years.ts` (+ test), `scripts/atlas/tiger/expected-counties.ts` (+ test), `apps/atlas/catalog.ts`, `sdk/system/packages/internal/registry.ts`
- Create: `test-fixtures/tiger/09007-shp/{2007,2009,2025}/…` (spec Testing: 2007, 2009, 2010, 2020 and 2025), `test-fixtures/tiger/pins/atlas-2007-ct-street.json`

**Interfaces:**
- Consumes: Tasks 1–8, with no new code paths. If a year needs a code change (a new tree shape, a layer under a new name, a field that cannot be expressed in `ShpFields`), stop and report it as a spec gap. Do not add a branch on the year.
- Produces: rows for 2007, 2008, 2009 and 2011–2025; their county-change rows; 17 catalog and registry rows.

- [ ] **Step 1: List each year** (one UChicago request at a time; 2025 from Census, sequentially). For each year record:
  - the root, tree, prefix and `stateDirs`;
  - one county's four layer names;
  - the place, cousub and county file names (2007–2009: where they sit in the nested tree).
- [ ] **Step 2: Read each year's real headers.** Download Haddam's county EDGES, FEATNAMES, ADDR and FACES zips (09007; 09130 from 2022) and the CT place, cousub and county files into `$TMPDIR`. Dump their DBF fields with `readDbf`, and their `.prj` and `.cpg`. Fill each row's `fields`, `tnid` (EDGES has `TNIDF`) and encoding expectation from them.
  - A `.prj` that differs from `TIGER_PRJ` is added as a second accepted string only if it is the same NAD83 GEOGCS written differently. Record which years use it.
  - The spec says 2007 FE has no `TNIDF`/`TNIDT` and no `PERSIST`; confirm it.
  - Transcribe a year's MTFCC S1 table from its own technical documentation only where its code set differs from 2010/2020 (check the documentation's MTFCC appendix list for each year; record the URL and sha256 in a new `mtfcc-<year>.json`).
- [ ] **Step 3: Write the failing tests.**
  - `shp-years.test.ts`: every year 2007–2025 has a row; 2007's `tnid === false`; 2025's `uchicago === false`; rows 2022–2025 name the planning-region county for the fixture.
  - `expected-counties.test.ts`: per year, the total over `ALL_STATES` equals that year's listing count (record it from Step 1). CT 2022–2025 is `110 120 130 140 150 160 170 180 190`.
  - `catalog.test.ts`: 26 TIGER editions, ascending.
- [ ] **Step 4: Run** `bun test scripts/atlas/tiger/shp-years.test.ts scripts/atlas/tiger/expected-counties.test.ts apps/atlas/catalog.test.ts`. Expected: FAIL.
- [ ] **Step 5: Add the rows.** Each county change carries its date and reason, verified against the listing. Add the catalog and registry rows. Write the 2007, 2009 and 2025 Haddam clips with `fetch-shp-fixture.mjs`, and add the known-chain test for TLID 113902940 in each where it exists. If it does not, assert its absence and pick the clip's first S1400 chain with three or more ranges, recording its values.
- [ ] **Step 6: Run** the tests. Expected: PASS.
- [ ] **Step 7: CT builds for every year, plus the 2007 oracle.** For each year: mirror CT, then build CT statewide. Expected: exit 0 with an empty `unknownCfcc`.
  - Run `oracle-iso` on 2007 (pre-TNID, the spec's second oracle year). Expected: exit 0.
  - Spot-check every other year with `oracle-iso --pairs 40` and print any miss.
  - Pin 2007's `<iso>.json`.
  - Run `sanity-report` over all CT records from 1992 to 2025, and explain each `CHECK`.
- [ ] **Step 8: Commit:** `feat(atlas): TIGER/Line shapefile years 2007–2025 as table rows`.

### Task 10: Workflow support on the heavy runner

**Files:**
- Modify: `.github/workflows/atlas-vintage-disc.yml`, `.claude/rules/ci-workflows.md` (audit lines), `.claude/rules/disc-packages.md`

**Interfaces:**
- Consumes: the year rows (Task 9) and the container-measured `ATLAS_POOL` (Task 8).
- Produces:
  - The `year` choice gains `2007` through `2025`. `all` keeps meaning every year, run one at a time (`max-parallel: 1`).
  - A shapefile year with `format: pmtiles` fails its first step with `shapefile years build the street format only`.
  - Shapefile years run with the measured `ATLAS_POOL`.
  - `runs-on` stays `[self-hosted, linux, ARM64, lima, heavy]`, and `publish` still defaults to false.
  - The header comment states the shapefile layers, the CD gate and the measured memory.

- [ ] **Step 1: Write the change.** Pass `inputs.*` to `run:` lines only through `env:`. Keep the existing Node 22 pin.
- [ ] **Step 2: Check.** Run `bun scripts/check-workflow-paths.mjs` and `bun run typecheck`, and confirm the YAML parses (`python3 -I -c 'import yaml,sys; yaml.safe_load(open(sys.argv[1]))' .github/workflows/atlas-vintage-disc.yml`). Expected: exit 0.
- [ ] **Step 3: Dispatch a CT-only dry run** on the branch once `main`'s copy has the dispatch trigger (`gh workflow run atlas-vintage-disc.yml --ref atlas-shp-years -f year=2010 -f states=09 -f publish=false`). Expected: success with a CT ISO of the pinned size. If `main`'s copy cannot run the branch's years yet, record that and do the check after merge.
- [ ] **Step 4: Write PR B's blog post,** run the four gates, commit (`ci(atlas): build TIGER/Line shapefile years on the heavy runner`), push and open PR B.
- **Publishing (not a task):** the owner's go-ahead per edition, as in Task 8.

---

## Self-review notes

- **Spec coverage.**
  - DBF/SHP/PRJ readers reused, with a PolyLine-only EDGES and an exact `.prj`: Tasks 3 and 5.
  - Layers and fields, and schema drift as per-year rows with assertions: Tasks 1, 5 and 9.
  - MTFCC classes, transcribed from the documentation: Task 1.
  - Limited access on S1100 and the oracle: Tasks 7 and 8.
  - Addresses: ADDR multiple ranges, `I` imputed, FACES localities: Task 5.
  - One chain model with code systems: Task 4 and ruling 2.
  - Mirror: measured first (this plan), NAS root, UChicago first, the Census oracle, Census-only 2025, listings only: Tasks 2 and 9.
  - Builds local first, the container memory measured, the workflow on `heavy`: Tasks 8 and 10.
  - Disc sizes: the CD rule supersedes the spec's 7–8 GB estimate, with the gate and lever ladder in Tasks 6 and 8.
  - Routing on each edition and the oracle bar unchanged: Tasks 7, 8 and 9.
  - Testing: Middlesex/Haddam fixtures for 2007, 2009, 2010, 2020 and 2025; oracles on 2007 and 2010 (and 2020); the sanity report; the catalog test; UI: Tasks 3, 6, 7 and 9.
  - Roadmap order (measure first, then 2010 and 2020, then the rest): this plan's measurements, then Tasks 1–8, then Task 9.
- **Deliberately not here:**
  - landmarks (ruling 7);
  - ferries (ruling 5);
  - fetching only the FACES `.dbf` by HTTP range, to save about 46% of the mirror (owner kept FACES);
  - Compare with and the matcher (Time project);
  - publishing.
