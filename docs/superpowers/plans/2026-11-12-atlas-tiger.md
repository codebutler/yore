# Atlas TIGER (project 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Directions and street-address search on the 1992 / 2000 / 2006 TIGER editions, from discs we build with our own TIGER reader (no GDAL), with the national build run for all three years and publishing left for Eric's go-ahead.

**Architecture:** A Bun reader parses the legacy fixed-width TIGER/Line record files per vintage into chains. The build lays out each disc as drawing tiles (tippecanoe, as today) plus routing data that the worker reads by Blob range: a contracted national graph of the major roads, local routing tiles holding every routable chain, address shards per state, and place and highway lists. The worker routes each leg with one A* search over the graph joined to the local tiles around the stops. It turns the result into the existing `Network`/`PathResult` shape, so `buildItinerary` and the whole Itinerary UI are reused.

**Tech Stack:** Bun + TypeScript (pure headless modules, `bun test`), the existing Atlas worker/client split, tippecanoe + xorriso + unzip + curl at build time, GitHub Actions `workflow_dispatch` on the self-hosted lima runner.

**Spec:** `docs/superpowers/specs/2026-11-11-atlas-directions-design.md`. The sections this plan implements are Roadmap 2, Correctness bar, What the data cannot do, Editions and routing rules, TIGER editions, Disc format, Publishing, Routing, Itinerary model and Address search. Project 1's rulings are in `.superpowers/sdd/2026-11-11-atlas-foundations/progress.md`, and its environment rules are in `common.md` there. Every task brief carries `common.md`.

## Global Constraints

- A disc carries routing data iff `meta.routing` is an integer ≥ 1 (project-1 ruling; `meta.format` stays `"pmtiles"`). This plan writes `routing: 1`.
- The reader fails the build on a malformed record (wrong length, non-numeric numeric field), an unknown CFCC (pass 1 collects every unknown code nationally and fails once with the full list), or a missing required file. Required files are RT1 per county, RTC per county in 2000/2006, and `TGR92Sss.NAM` per state in 1992 (checked for all 51 states at listing time, before any county is fetched). RT2/4/5/6/7 are conditional per the docs, so an absent one means zero records and is logged. It never skips silently. The only things it leaves out are classes that are not roads, and it counts them in the build stats.
- GDAL is not required anywhere. Build tools are `tippecanoe` (built from source on CI), `xorriso`, `unzip` and `curl`.
- Coordinates on every disc are NAD83. 1992 TIGER/Line is NAD27 (2000 TIGER/Line doc §5: "the coordinate datum … was NAD27 in all previous versions of the files prior to 1995"), so 1992 is converted with the NOAA NADCON grids (Task 2). Hawaii's 1992 datum is unrecorded, so it is left unshifted and Help says so.
- Speeds, mph, are estimates: A1 60, A2 50, A3 40, A4 25, A60/A61/A62/A64 and 2006's A67 toll booth 15, A63 ramp 30, A65 ferry 10. The name/route change penalty is 120 s (`CHANGE_PENALTY_S`). There is one table in code (`apps/atlas/tiger/classes.ts`), and Help cites it.
- Routable classes are A1–A4, A60–A65 (A65 only without Avoid ferries), 1992's A0x (Task 3 rule), and P-prefixed codes classed by their numeric part. A5x, A7x, 2006's A66 (gated barrier) and A75 (Census internal), and every other letter are never routable. Railroads are never in any graph, even where a vintage files one as a road; no code may detect such a case by name.
- Limited-access rule: a limited-access chain (effective class A1) connects to a chain that is neither limited-access nor a ramp only at a node where the limited-access road ends. A node is an end when some A1 chain there has no other A1 chain of the same route identity at that node.
- Graph membership: effective classes A1, A2, A3, ramp and ferry. Local tiles hold every routable chain.
- Oracle bar: pairs whose stops lie within one local tile of each other route identically to the exhaustive search (same chain sequence, same cost). Longer pairs cost at most 1% more than exact, and every miss is printed. The bar is never loosened. Escalation is in Task 8.
- On a TIGER edition with routing data, the Directions data-limits line is exactly `"<year> map: no one-way or turn data; times are estimates."`. Avoid tolls is hidden and Avoid ferries is shown. Every drive time keeps "est.".
- A TIGER disc without `meta.routing` keeps ruling 117's copy (`"<year> map shown; directions use the built-in highways."`), routes on the built-in highways, and offers no address search.
- Address copy: an address the ranges cannot place is `"Not found in the <year> map"`. An imputed range's match carries `"approx."`. A stop that does not exist on a newly shown edition reads `"Not in the <year> map"`.
- One visible place per action. Find's only action is Go To. Routing, address lookup, graph load and Optimize run in the routing worker, never on the page thread.
- Pure logic lives in headless modules with co-located `bun test` files. Shared formats, names and classes are in `apps/atlas/tiger/`, which is typechecked and imported by both worker and build. Build-only code is in `scripts/atlas/tiger/`, and nothing in `apps/` imports from `scripts/`.
- Shared layers (toolkit, renderers, VFS) never learn about Atlas, TIGER or highways.
- The disc workflow stays `workflow_dispatch`-only. Uploading to R2 needs `publish: true`, which defaults to false, and is not run without Eric's explicit go-ahead.
- Debug flags: `yore.atlas.routeDebug` → `[atlas-route]` (extended to TIGER loads and searches); new `yore.atlas.addressDebug` → `[atlas-address]` tracing parse, candidates and filters for each address query.
- Environment: targeted tests only (`bun test <paths>`). Before each commit run `bun run lint` and `bun run format:check`, and run `bun run typecheck` before each task's final commit. Stage by explicit path. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

### Rulings this plan makes (deviations or gaps in the spec, for Eric to confirm)

1. **1992 A00/A01/A05 are "Road, major and minor categories unknown"** (1992 doc, Appendix E), not local roads. In Middlesex County they carry numbered highways (alternate names State Hwy 154, 9A, 148, 66, US Hwy 1…; 430 of 6,241 A0x chains). Rule: an A0x chain whose names give route kind I or US routes as A2, kind S as A3, and anything else as A4. It is never limited-access. Cost if wrong: an unnumbered major road runs at 25 mph.
2. **1992 impute flags are source codes, not imputation** (1992 doc, Chapter 5: 0/1 precensus, 2/3 ACF). So 1992 ranges are never "approx.". In 2000 and 2006, `1` = imputed (approx.) and `2` = "Exclude from geocoding" (2006 doc §3), which means that side is not indexed.
3. **NAD27 → NAD83 for 1992.** Same-TLID start nodes in Middlesex move +466 µdeg lon / +98 µdeg lat (p10–p90 461–471 / 98–99) from 1992 to 2000. That is the datum shift (≈ 39 m E, 11 m N), not resurvey. Today's 1992 disc is drawn about 40 m off. Converting it fixes the map now and project 5's 30 m matcher later.
4. **Address search needs a town or ZIP.** A bare `"123 Main St"` gives one dim row, `"Add a town or ZIP code to find a street address."`, and never a national list.
5. **A "town" is a place or a county subdivision.** New England municipalities are county subdivisions (`Clinton`, cousub 15350; RT1 cols 141–150), not places. Both are indexed. A place's point is the midpoint of its fully inside routable chain nearest the length-weighted mean of those chains' midpoints, so the point is always on a road inside it.
6. **A60** ("characteristic unspecified") is routable at 15 mph like A61/A62/A64.
7. **Itinerary scale on TIGER**: hop fold 100 m, bearing window 150 m, here 200 m, pass 3 km, toward 20 km, state hold 100 m. Natural Earth keeps its constants. Ramps are folded into the turn like connectors. The change across one is "exit" from a limited-access road and "merge" onto one, including limited-access to limited-access through a ramp.
8. **Ramps never meet streets at a freeway node.** The spec lets a ramp connect to anything. This plan's rule puts a ramp on the freeway side wherever an A1 chain shares the node, because otherwise a street → ramp → freeway hop through one planar node recreates the overpass leak. Measured in Middlesex: nodes with A1 + ramp + a street number 3 (1992), 7 (2000) and 7 (2006), for example Boston Post Rd at (−72361128, 41314698) in 2006, and every ramp at those nodes still reaches a street at its other end. Cost if wrong: a real ramp that ends exactly at a freeway–street shared node is unreachable from that street.
9. **2006 adds codes the spec's list lacks** (2006 doc §3): A19/A29/A39/A49 (bridges, same class), A66 gated barrier (not routable), A67 toll booth (routable at 15 mph), A75 Census internal (not routable). Avoid tolls stays hidden on TIGER: A67 marks booths, not toll roads.

## Review Focus

1. **A bare street address with no town or ZIP** ("123 Main St") → the hint row from ruling 4, never thousands of rows or a hang. Test in Task 14.
2. **Address ranges that are not plain ascending numbers.** Descending ranges (from > to) match. Hyphenated or lettered ranges ("10-01") are left out of the index and counted, and a query "10-01 Reynolds St, Queens, NY" gives "Not found in the 2006 map" without throwing. Test in Task 10.
3. **A numbered route filed only under an alternate name.** Route 9 is "Chester Bowles Hwy" with alternate "State Highway 9". Find's Highways lists "CT 9", and the instruction shows the CT 9 shield with "(Chester Bowles Hwy)". Tests in Tasks 3 and 12.
4. **An installed TIGER disc built before routing** (today's published discs) → the ruling-117 line, a route on the built-in highways, no Addresses group, no thrown errors. Test in Task 13.
5. **An interchange that has no A63 ramp in a vintage, or an overpass that shares a node with a freeway.** The freeway is never entered at a shared overpass node. When no ramp exists the route uses the next legal access, or reports "No route between A and B", and never jumps on through a planar crossing. Tests in Task 5 and the oracle in Task 8.

---

## File map

**Build-only (`scripts/atlas/tiger/`, run by bun, not shipped):**

- `layouts.ts` — per-vintage record layouts (field → [begin, end], 1-based inclusive) and record lengths.
- `reader.ts` — parses one record file's text into typed records, strictly.
- `datum.ts` — NADCON GeoTIFF decode and the NAD27 → NAD83 shift.
- `data/us_noaa_conus.tif`, `data/us_noaa_alaska.tif` — NOAA grids (public domain; PROJ-data CDN).
- `county.ts` — joins one county's records into `TigerChain`s and localities.
- `graph-build.ts` — graph membership and contraction → `graph.bin` + `graph-geom.bin`.
- `buckets.ts` — external-memory passes (coarse buckets on disk) for the national build.
- `fixture.ts` — loads the committed CT records for tests.
- `fetch-ct-fixture.mjs` — regenerates `test-fixtures/tiger/` from Census URLs and checks their sha256.
- `measure.mjs` — size and oracle measurements for one state.
- `*.test.ts` beside each module; `oracle.test.ts`.

**Shared (`apps/atlas/tiger/`, typechecked, used by worker and build):**

- `classes.ts` — CFCC → effective class, routability, speeds, graph membership.
- `vocab.ts` — street types, directionals and ordinals transcribed from the 2006 doc Appendix B and the 1992 Appendix D.
- `names.ts` — route parser, display names, street keys, NetRoad naming.
- `topology.ts` — node layers (the limited-access rule) and `buildTigerNetwork`.
- `format.ts` — the disc's routing codecs (graph, local tiles, address shards, places, highways).
- `graph-router.ts` — composite A* over graph + local network, and materialisation.
- `address.ts` — query parser, matcher and interpolation.
- `plan.ts` — `planTiger` and `tigerTimeMatrix` (worker-side orchestration over Blob readers).

**Modified:**

- `apps/atlas/network.ts` (NetRoad fields), `router.ts` (TIGER speeds, ferry), `itinerary.ts` (scale profile, ramps, road states, given snaps), `route-plan.ts`, `route-worker.ts`, `route-client.ts`, `data-source.ts`, `layers.ts`, `directions-model.ts`, `search-index.ts`, `stops.ts`, `find-model.ts`, `panels/find.ts`, `panels/directions.ts`, `view.ts`, `help.md`.
- `scripts/atlas/build-tiger-edition.mjs` (rewritten, no GDAL).
- `.github/workflows/atlas-vintage-disc.yml`, `.claude/rules/ci-workflows.md`, `.claude/rules/disc-packages.md`, `sdk/system/packages/internal/registry.ts` (comment only).
- `test-fixtures/atlas-1992-ct.iso` (rebuilt).
- `scripts/e2e/atlas-*.mjs` and `scripts/atlas/bench-atlas.mjs` (fixture references only if paths change).

**Deleted:** `scripts/atlas/build-ct-pmtiles-fixture.mjs` and `test-fixtures/atlas-1992-ct-{roads,places}.ndjson.gz`. They were 3-decimal GDAL-era sources, superseded in Task 11.

---

### Task 1: CT fixtures, record layouts and the strict reader

**Files:**
- Create: `scripts/atlas/tiger/layouts.ts`, `reader.ts`, `fixture.ts`, `fetch-ct-fixture.mjs`, `reader.test.ts`
- Create: `test-fixtures/tiger/09007/1992/TGR09007.F5{1,2,4,5,6,7}.gz`, `test-fixtures/tiger/09007/1992/TGR92S09.NAM.gz`, `test-fixtures/tiger/09007/{2000,2006}/TGR09007.RT{1,2,4,5,6,7,C}.gz` (≈ 3.0 MB total, gzip -9)

**Interfaces:**
- Produces:
  ```ts
  export type Vintage = 1992 | 2000 | 2006;
  export type RecordType = "1" | "2" | "4" | "5" | "6" | "7" | "C" | "NAM";
  export class TigerFormatError extends Error { file: string; line: number; reason: string }
  export interface RangeRaw { from: string; to: string; impFrom: string; impTo: string } // trimmed raw
  export interface RT1 { tlid: number; side1: boolean; dirp: string; name: string; type: string; dirs: string;
    cfcc: string; left: RangeRaw; right: RangeRaw; zipL: string; zipR: string; stateL: string; stateR: string;
    countyL: string; countyR: string; cousubL: string; cousubR: string; placeL: string; placeR: string;
    from: [number, number]; to: [number, number] }        // integer microdegrees, as filed
  export interface RT2 { tlid: number; seq: number; pts: [number, number][] } // zero-fill points dropped
  export interface RT4 { tlid: number; seq: number; feats: number[] }
  export interface RT5 { feat: number; dirp: string; name: string; type: string; dirs: string }
  export interface RT6 { tlid: number; seq: number; left: RangeRaw; right: RangeRaw; zipL: string; zipR: string }
  export interface RT7 { land: number; cfcc: string; name: string; lon?: number; lat?: number }
  export interface EntityName { kind: "place" | "cousub" | "county"; state: string; county?: string; code: string; name: string; dataYear: string }
  export function readRecords(text: string, type: RecordType, vintage: Vintage, file: string): unknown[]; // typed overloads per type
  export function recordFileName(type: RecordType, vintage: Vintage, state: string, county: string): string;
  // fixture.ts
  export function ctRecords(vintage: Vintage, type: RecordType): string; // gunzipped text of the committed file
  ```

**Layouts.** These were verified against each year's data dictionary (1992 Chapter 6; 2000 and 2006 Chapter 6) and against the Middlesex files. Lines end CRLF, so the record length excludes it.

| Record | length | fields (1-based inclusive) |
|---|---|---|
| RT1 (all) | 228 | TLID 6–15, SIDE1 16, FEDIRP 18–19, FENAME 20–49, FETYPE 50–53, FEDIRS 54–55, CFCC 56–58, FRADDL 59–69, TOADDL 70–80, FRADDR 81–91, TOADDR 92–102, FRIADDL 103, TOIADDL 104, FRIADDR 105, TOIADDR 106, ZIPL 107–111, ZIPR 112–116, STATEL 131–132, STATER 133–134, COUNTYL 135–137, COUNTYR 138–140, COUSUBL (1992 FMCDL) 141–145, COUSUBR 146–150, PLACEL (1992 FPLL) 161–165, PLACER 166–170, FRLONG 191–200, FRLAT 201–209, TOLONG 210–219, TOLAT 220–228 |
| RT2 (all) | 208 | TLID 6–15, RTSQ 16–18, then 10 points from 19 (LONG 10 chars, LAT 9); unused points are `+000000000+00000000` |
| RT4 (all) | 58 | TLID 6–15, RTSQ 16–18, FEAT1..5 at 19, 27, 35, 43, 51 (8 chars each) |
| RT5 1992, 2000 | 52 | FEAT 7–14, FEDIRP 15–16, FENAME 17–46, FETYPE 47–50, FEDIRS 51–52 |
| RT5 2006 | 56 | FEAT 11–18, FEDIRP 19–20, FENAME 21–50, FETYPE 51–54, FEDIRS 55–56 |
| RT6 (all) | 76 | TLID 6–15, RTSQ 16–18, FRADDL 19–29, TOADDL 30–40, FRADDR 41–51, TOADDR 52–62, impute flags 63–66, ZIPL 67–71, ZIPR 72–76 |
| RT7 (all) | 74 | LAND 11–20, CFCC 22–24, LANAME 25–54, LALONG 55–64, LALAT 65–73 |
| RTC 2000 | 112 | STATE 6–7, COUNTY 8–10, DATAYR 11–14, FIPS 15–19, ENTITY 25, NAME 53–112 |
| RTC 2006 | 122 | same up to ENTITY 25; NAME 63–122 |
| 1992 NAM (`TGR92Sss.NAM`, in `TIGER1992/<ss>/OtherFiles.zip`) | 80 | RT 1–2 (02 county, 03 county subdivision, 05 place), STATE 3–4, COUNTY 5–7, FIPS55 8–12, NAME 13–72 |

1992 has no RTC. Its names come from the NAM file (layout from `TIGER1992/Documentation/TGR92NAM.txt`). In RTC, ENTITY `P` = place, `M` = county subdivision and `C` = county. Only records with DATAYR `"2000"` or blank name the codes RT1 uses. 1992 NAM names carry the legal suffix ("Middletown city"). `reader` keeps the raw name; Task 4 strips it.

- [ ] **Step 1: Write `fetch-ct-fixture.mjs`.** It downloads `TIGER1992/09/09007.zip`, `TIGER1992/09/OtherFiles.zip`, `tiger2k/ct/tgr09007.zip` and `tiger2006se/CT/TGR09007.ZIP`, checks the zips' sha256 (`97b37800…8801`, `c7ee81a8…59b7`, `70a7222c…c5c0`, `899f179c…e606`; full digests in the script), and writes the gz files above. Run it once and commit its output.
- [ ] **Step 2: Write the failing tests** in `reader.test.ts`:
  - `"record counts per vintage"`: RT1 16,544 / 19,435 / 18,888; RT2 11,570 / 13,410 / 13,234; RT4 2,283 / 2,429 / 2,423; RT5 2,834 / 3,336 / 3,367; RT6 24 / 1,595 / 1,481; RT7 228 / 254 / 266; RTC — / 156 / 151; NAM 1,090.
  - `"Cow Hill Rd TLID 113891510 per vintage"`: 1992 `cfcc "A40"`, `type "Road"`, left `{from:"195",to:"203"}`, right `{from:"226",to:"240"}`, `impFrom/impTo "1"`, `zipL "06413"`, `cousubL "15350"`, `from [-72553934, 41317214]`, `to [-72556144, 41319122]`. 2006: `cfcc "A41"`, `type "Rd"`, left 175–187, right 210–212, flags L `"1","1"` R `"0","1"`, `from [-72553469, 41317313]`, `to [-72555679, 41319220]`.
  - `"RT2 first shape point"`: TLID 113891510 seq 1 → 1992 `[-72554100, 41317600]`, 2006 `[-72553635, 41317699]`; `pts.length === 2` (the zero fill is dropped).
  - `"RT5 layout differs in 2006"`: FEAT 1 is `Cow Hill Road` in 1992 and `Deep River` in 2000 and 2006 (2006 read at 11–18 / 21–50).
  - `"RT4 links"`: 1992 TLID 113875860 seq 1 `feats [12]`.
  - `"names"`: 2006 RTC `{kind:"cousub", code:"15350", name:"Clinton"}`, `{kind:"place", code:"47290", name:"Middletown"}`; 2000 place 47290 with dataYear `"2000"`; NAM `{kind:"place", code:"47290", name:"Middletown city"}`, `{kind:"cousub", county:"007", code:"47360", name:"Middletown town"}`.
  - `"strict"`: a 227-character RT1 line throws `TigerFormatError` naming file and line; `"A4X"` in a numeric field throws; a non-numeric TLID throws.
- [ ] **Step 3: Run** `bun test scripts/atlas/tiger/reader.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement** `layouts.ts` (tables only), `reader.ts` (slice by layout; validate length and numeric fields; parse signed coordinates as integers), `fixture.ts` and `recordFileName` (`TGR09007.F51` / `TGR09007.RT1`, `TGR92S09.NAM`).
- [ ] **Step 5: Run the tests.** Expected: PASS.
- [ ] **Step 6: Commit** `feat(atlas): strict TIGER/Line record reader with CT fixtures`.

### Task 2: NAD27 → NAD83 for 1992

**Files:**
- Create: `scripts/atlas/tiger/datum.ts`, `datum.test.ts`, `data/us_noaa_conus.tif` (173,029 B), `data/us_noaa_alaska.tif` (524,798 B), `data/SOURCE.md` (URL, retrieval date, "Derived from work by NOAA. Public Domain")

**Interfaces:**
- Consumes: `readRecords` (Task 1).
- Produces: `export function nad27ToNad83(lon: number, lat: number): [number, number]`. Input and output are integer microdegrees. It is identity outside both grids and throws on a point inside a grid's box whose cell is no-data. `export function datumFor(vintage: Vintage): "NAD27" | "NAD83"`.

The grids are cloud-optimised GeoTIFFs: 2 float32 bands (latitude offset and longitude offset, in arc-seconds), separate planes, Deflate, floating-point predictor 3. Conus is 273×121 at 0.25° from (−131, 50). Longitude's `positive_value` is `east`. Interpolate bilinearly and round to the microdegree.

- [ ] **Step 1: Failing test** `"CT 1992 nodes land on 2000's"`: for the 12,283 TLIDs in both 1992 and 2000 Middlesex RT1, take the start-node delta (2000 − 1992). Unshifted, the median is (+466, +98) µdeg. After `nad27ToNad83` on 1992, assert `|median Δlon| ≤ 20` and `|median Δlat| ≤ 20` µdeg and p90 `|Δ| ≤ 60` µdeg. Also test `"identity outside grids"` on (−157.8, 21.3) (Hawaii), and `"deterministic"`: the same input gives the same output, so shared nodes stay shared.
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/datum.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the TIFF reader (IFD tags 256/257/273/279/317/339/33550/33922; inflate with `node:zlib`; undo predictor 3 per row) and the shift.
- [ ] **Step 4: Run.** Expected: PASS. If the median does not drop, the band order or sign is wrong. Fix that; never the tolerance.
- [ ] **Step 5: Commit** `feat(atlas): shift 1992 TIGER from NAD27 to NAD83 with NADCON`.

### Task 3: Classes, speeds and names

**Files:**
- Create: `apps/atlas/tiger/classes.ts`, `vocab.ts`, `names.ts`, `classes.test.ts`, `names.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // classes.ts
  export type TigerClass = "A1" | "A2" | "A3" | "A4" | "A6" | "ramp" | "ferry";
  export const TIGER_MPH: Readonly<Record<TigerClass, number>>; // A1 60, A2 50, A3 40, A4 25, A6 15, ramp 30, ferry 10
  export const TIGER_MAX_MPH = 60;
  export function effectiveClass(cfcc: string, route: Route | null): TigerClass | null; // null = not routable; throws on unknown code
  export function inGraph(c: TigerClass): boolean;      // A1 A2 A3 ramp ferry
  export function drawClass(c: TigerClass | null, cfcc: string): "P" | "S" | "A" | "L" | "O"; // tile `cls`
  // names.ts
  export interface Feature { dirp: string; name: string; type: string; dirs: string }
  export interface Route { kind: "I" | "US" | "S"; number: string }
  export function parseRoute(f: Feature): Route | null;
  export function chainRoute(primary: Feature | null, alts: Feature[]): Route | null;
  export function displayName(f: Feature): string;      // "Chester Bowles Hwy", "Cow Hill Rd"
  export function streetParts(f: Feature): { dirp: string; core: string; type: string; dirs: string }; // normalised upper-case
  export function netRoadNaming(primary: Feature | null, alts: Feature[], cls: TigerClass): { name: string; alt?: string; lvl: RouteKind };
  export function routeIdentity(primary: Feature | null, alts: Feature[]): string; // "S9", "I95", or "N:COW HILL RD"
  ```

Class rule (`effectiveClass`; "Pxy" is read as "Axy"):
- A10–A18 → A1; A20–A28 → A2; A30–A38 → A3; A40–A48 → A4.
- A00–A08 → A2 if `route.kind` is I or US, A3 if S, else A4 (ruling 1).
- A19 → A1, A29 → A2, A39 → A3, A49 → A4 (2006 bridges).
- A60, A61, A62, A64, A67 → A6; A63 → ramp; A65 → ferry; A66, A75 → null (ruling 9).
- A50–A53, A70–A74 → null. Any other A/P code throws. A non-A/P letter → null.

The allowed list is the union of the A/P codes in the 1992 Appendix E, the 2000 doc and the 2006 doc (2006 adds A19, A29, A39, A49, A66, A67, A75).

`drawClass`: A1 → P, A2 → S, A3 → A, A4 → L, everything else including null-but-road → O. This keeps today's tile LOD and now classes A0x by effect.

Route parser, over whitespace-collapsed `name + " " + type`, case-insensitive and anchored:
- `^I-? ?(\d+[A-Z]?)$` and `^Interstate (Hwy |Highway )?(\d+[A-Z]?)$` → I.
- `^(US|U S|United States) (Hwy|Highway|Rte|Route) (\d+[A-Z]?)$` → US.
- `^State (Hwy|Highway|Rte|Route|Rd|Road) (\d+[A-Z]?)$` → S.

`chainRoute`: the primary's route wins; otherwise the best alternate by kind I > US > S, ties to the first in RT4 order.

`netRoadNaming`:
- A primary that is a route → `{name: number, lvl: kind}`.
- Else an alternate route → `{name: displayName(primary), alt: number, lvl: kind}`.
- Else `{name: displayName(primary) || "", lvl: "O"}`.
- Ferry → `lvl "F"`.

`displayName` expands nothing: it collapses spaces and title-cases nothing. It joins `dirp name type dirs` as filed, except that a route designation becomes canonical (`"I- 95"` → `"I-95"`).

- [ ] **Step 1: Failing tests.**
  - `"routes per spelling seen"`: `I- 95`, `I-95`, `State Hwy 9`, `State Highway 9`, `State Hwy 9A`, `US Hwy 1`, `United States Highway 1` parse to `{I,95}`, `{S,9}`, `{S,9A}`, `{US,1}`.
  - `"not routes"`: `Old Route 9`, `Main St No 2`, `Jobs Gate 3`, `2nd Ave`, `County Rd 12` → null.
  - `"alt supplies the route"`: primary `Chester Bowles Hwy`, alternates `[State Highway 9]` → `{name:"Chester Bowles Hwy", alt:"9", lvl:"S"}`.
  - `"A0x by route"`: A01 + `{US,1}` → A2; A01 + `{S,154}` → A3; A01 + null → A4; A05 + `{I,95}` → A2.
  - `"P by numeric part"`: P41 → A4.
  - `"not routable"`: A51, A73, A74, B11 → null.
  - `"2006 additions"`: A19 → A1, A49 → A4, A67 → A6, A66 → null, A75 → null.
  - `"unknown throws"`: A09, A68.
  - `"speeds"` equal the constraint table.
  - `"street parts"`: `{dirp:"", name:"Cow Hill", type:"Road"}` and `{…, type:"Rd"}` both give `core "COW HILL", type "RD"`; `"North Main Street"` → `{dirp:"N", core:"MAIN", type:"ST"}`; `"First Ave"` → core `"1ST"`.
- [ ] **Step 2: Run** `bun test apps/atlas/tiger/classes.test.ts apps/atlas/tiger/names.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `vocab.ts` transcribes the type and directional tables from the 2006 doc Appendix B and the 1992 doc Appendix D (both cited in the file header), plus ordinals FIRST–TWENTIETH. A test samples 10 documented pairs.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): TIGER classes, speeds and route names`.

### Task 4: County assembly — chains and localities

**Files:**
- Create: `scripts/atlas/tiger/county.ts`, `county.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  ```ts
  export interface SideRange { side: "L" | "R"; from: number; to: number; imputed: boolean; zip: string; place: string; cousub: string }
  export interface TigerChain { tlid: number; cfcc: string; cls: TigerClass | null; primary: Feature | null; alts: Feature[];
    pts: [number, number][];   // µdeg NAD83, start node → shape → end node
    stateL: string; stateR: string; ranges: SideRange[]; skippedRanges: number }
  export interface Locality { kind: "place" | "cousub"; state: string; county: string; code: string; name: string; lon: number; lat: number } // degrees
  export interface CountyStats { chains: number; roads: number; routable: number; byCfcc: Record<string, number>; a0xRouted: number; unparsedRouteLike: Record<string, number>; skippedRanges: number; excludedSides: number }
  export function assembleCounty(files: Partial<Record<RecordType, string>>, vintage: Vintage, state: string, county: string): { chains: TigerChain[]; landmarks: RT7[]; localities: Locality[]; counties: Record<string, string>; stats: CountyStats };
  export function stripLsad(name: string): string; // "Middletown city" → "Middletown"
  export function mergeDuplicate(a: TigerChain, b: TigerChain): TigerChain; // same TLID from two counties: union of the sides; throws only where both copies fill a field differently
  ```

Rules:
- Shape points (RT2, ordered by RTSQ) sit between the start and end nodes.
- RT6 ranges are appended to RT1's.
- A range side is kept only when both ends are all digits. Other sides count in `skippedRanges`. 2006 `2` flags count in `excludedSides`.
- `imputed` is true only for vintages 2000/2006 with a `1` flag at either end (ruling 2).
- Alternates are RT4 → RT5 in (RTSQ, FEAT position) order; FEAT ids are county-scoped.
- `stripLsad` removes one trailing word in {city, town, borough, village, CDP, township, plantation, municipality, comunidad, zona urbana} and leaves other names whole.
- Locality point is ruling 5. `unparsedRouteLike` counts names containing a digit and one of Hwy/Highway/Rte/Route that `parseRoute` rejects.

- [ ] **Step 1: Failing tests** (Middlesex):
  - `"road chains per vintage"`: chains with `cfcc` A*/P* are 12,209 / 14,783 / 14,633 + 32 P41.
  - `"routable"`: equals that count minus A5x and A7x (1992 12,157; 2000 13,133; 2006 13,027 incl. P41).
  - `"A0x routed by name"`: 1992 `stats.a0xRouted` is about 430 (a looser regex measured 430 of 6,241). Pin the exact value from the first green run, after checking a sample of 10 by hand.
  - `"Chester Bowles Hwy has CT 9"`: some 2006 chain with primary `Chester Bowles Hwy` has `chainRoute` `{S,"9"}`.
  - `"Cow Hill ranges"`: 2006 TLID 113891510 left `{from:175,to:187,imputed:true,cousub:"15350",zip:"06413"}`, right `{from:210,to:212,imputed:true}`; 1992 left 195–203 `imputed:false`.
  - `"1992 shifted"`: the 1992 Cow Hill start node is `nad27ToNad83(-72553934, 41317214)`.
  - `"localities"`: 2006 has cousub `Clinton` and place `Middletown`, and each locality point lies on a chain whose left and right codes both equal it.
  - `"duplicate TLID"`: `mergeDuplicate` of identical chains returns one; it throws when CFCC differs.
  - `"one-sided boundary chain"`: county-boundary records are one-sided (SIDE1 = 1, the other side's codes blank; 22 / 24 / 24 road chains in Middlesex). Take the real 2000 record of Clark Hill Rd, TLID 113880137 (left 272–398, cousub 61800, right blank), and a copy with the left blanked and a right side filled (county 003). The merge carries both sides; a copy whose left `from` differs throws.
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/county.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS. Print the 1992/2000/2006 `unparsedRouteLike` top 20 in the report. If any is a real route spelling, add it to Task 3's table with a test.
- [ ] **Step 5: Commit** `feat(atlas): assemble TIGER county chains and localities`.

### Task 5: Topology — the limited-access rule and `buildTigerNetwork`

**Files:**
- Create: `apps/atlas/tiger/topology.ts`, `topology.test.ts`
- Modify: `apps/atlas/network.ts` (`NetRoad` gains optional `cls?: TigerClass`, `ramp?: true`, `state?: string`, `tlid?: number`, `identity?: string`); `apps/atlas/router.ts` (the change penalty compares `identity` when both roads carry one, else kind + name as today; `speedMph`: `TIGER_MPH[r.cls]` when `cls` is set; `isFerry` also `cls === "ferry"`; `limitedAccess` also `cls === "A1"`; the Quickest heuristic divides by `TIGER_MAX_MPH` when the network's roads carry `cls`)
- Test: `apps/atlas/router.test.ts` (one TIGER speed case)

**Interfaces:**
- Consumes: `TigerClass`, `routeIdentity`, `netRoadNaming` (Task 3). Chains are given as `TopoChain` (the fields of `TigerChain` the app keeps; Task 7's local tiles decode to it).
- Produces:
  ```ts
  export interface TopoChain { tlid: number; cls: TigerClass; identity: string; pts: [number, number][]; ends: [0 | 1, 0 | 1]; // layer of start/end node
    road: { name: string; alt?: string; lvl: RouteKind; state?: string } }
  export interface EndpointInput { cls: TigerClass; identity: string } // all chains at one node
  export function nodeLayers(atNode: EndpointInput[]): (0 | 1)[];       // per chain; 1 = limited-access side
  export function layerChains(chains: Omit<TopoChain, "ends">[]): TopoChain[]; // groups ends by exact µdeg key, applies nodeLayers
  export interface NodeKeys { lon: Int32Array; lat: Int32Array; layer: Uint8Array }  // aligned with net node index
  export function buildTigerNetwork(chains: TopoChain[]): { net: Network; keys: NodeKeys; chainOfRoad: Int32Array } // one NetRoad + one Edge per chain; nodes = exact (lon, lat, layer)
  ```

`nodeLayers` rule (the algorithm the spec fixes; write it as stated):
- An A1 chain → layer 1.
- A ramp → layer 1 if any A1 chain is at the node, else 0.
- Any other class → 0. But if the node is a limited-access end (some A1 chain whose `identity` no other A1 chain at the node shares), every chain at the node → layer 1, and the two sides merge.

Node identity is the exact integer pair; there is no distance join. Chains that are not routable never reach topology.

- [ ] **Step 1: Failing tests** (2006 Middlesex unless stated; chains built via Task 4's `assembleCounty`):
  - `"overpass without exit"`: at (−72366828, 41310598) Springbrook Rd (A41) and both I-95 chains share a coordinate. The network has two nodes there, Springbrook on layer 0 and I-95 on layer 1, and no edge joins them.
  - `"ramp at the freeway"`: at (−72378028, 41305698) the A63 chain's end is on layer 1 with I-95.
  - `"freeway terminus"`: at (−72471341, 41444175) State Highway 82 (A11) ends at Saybrook Rd (A31). There is one node there and a route from Saybrook Rd onto CT 82 exists.
  - `"Boston Post Rd at the I-95 node"`: at (−72361128, 41314698), Boston Post Rd is on layer 0 and the ramp on layer 1.
  - `"1992 railroad filed as a road"`: the A40 chain named `Amtrack` that shares an end with an A11 `I- 95` chain is on layer 0 there.
  - `"exhaustive route never enters I-95 at an overpass"`: `route` from a point mid-Springbrook Rd to a point on I-95 3 km east has no consecutive pair (Springbrook chain → I-95 chain).
  - Router: `"TIGER speed"`: a `cls:"A3"` road of 1609.344 m takes 90 s.
  - Router: `"one road under two names"`: chains `{name:"9", lvl:"S", identity:"S9"}` then `{name:"Chester Bowles Hwy", alt:"9", lvl:"S", identity:"S9"}` pay no change penalty.
- [ ] **Step 2: Run** `bun test apps/atlas/tiger/topology.test.ts apps/atlas/router.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Report the 2006 and 1992 counts: limited-access nodes, nodes shared with a non-limited-access non-ramp chain (2006: 121 of 324), and end nodes (2006: 17).
- [ ] **Step 4: Run.** Expected: PASS, and the existing `router.test.ts` / `network.test.ts` still pass.
- [ ] **Step 5: Commit** `feat(atlas): TIGER topology with the limited-access rule`.

### Task 6: Itinerary on TIGER data

**Files:**
- Modify: `apps/atlas/itinerary.ts`, `apps/atlas/itinerary.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ItineraryScale { hopMeters: number; hereMeters: number; bearingWindowMeters: number; towardMeters: number; passMeters: number; stateHoldMeters: number }
  export const NE_SCALE: ItineraryScale;    // today's constants: 2000, 2000, 2000, 20000, 10000, 1000
  export const TIGER_SCALE: ItineraryScale; // 100, 200, 150, 20000, 3000, 100 (ruling 7)
  // ItineraryContext gains: scale?: ItineraryScale (default NE_SCALE); stateSource?: "rings" | "roads" (default "rings")
  export function buildItinerary(net: Network, legs: PathResult[], stops: ResolvedStop[], ctx: ItineraryContext, snaps?: [Snap, Snap][]): Itinerary;
  ```
- Rules:
  - Stretches group by `NetRoad.identity` when set, else kind + name as today, so CT 9 filed as "9" and as "Chester Bowles Hwy" (alt 9) is one stretch. `roadRef` accepts a number with a letter suffix (`/^\d+[A-Z]?$/`), so 9A gets a shield.
  - `snaps` given → used instead of re-snapping.
  - A road with `ramp` is grouped like a connector: never its own stretch, never named. A change across ramp pieces is "exit" when the road before is limited-access, "merge" when the road after is (limited-access → limited-access through a ramp is "exit").
  - `stateSource: "roads"` takes each piece's state from `NetRoad.state`. A road on a state line (the build sets no `state` when STATEL ≠ STATER) keeps the previous state.

- [ ] **Step 1: Failing tests** with a constructed TIGER-like network (fixtures in the test):
  - `"exit via ramp"`: I-95 → ramp → Boston Post Rd gives rows depart I-95, exit (road Boston Post Rd), with no ramp row.
  - `"merge via ramp"`: Main St → ramp → I-95 gives merge onto I-95.
  - `"freeway to freeway"`: I-91 → ramp → I-95 is exit.
  - `"short jog kept"`: a 300 m stretch on Elm St between two Main St stretches is a turn row under TIGER_SCALE and folded under NE_SCALE.
  - `"state from roads"`: roads CT, (state line, no state), RI give one state row "Rhode Island" at the first RI piece.
  - `"one stretch across names"`: the two CT 9 chains above give one row; `"9A shield"`: `roadRef` of `{name:"9A", lvl:"S"}` has `number "9A"`.
  - `"given snaps"`: duplicate geometry (two edges, same line) with snaps naming the second edge → the stretch uses the second edge's road.
- [ ] **Step 2: Run** `bun test apps/atlas/itinerary.test.ts`. Expected: new tests FAIL, existing pass.
- [ ] **Step 3: Implement.** Thread `scale` through every constant use.
- [ ] **Step 4: Run** `bun test apps/atlas/itinerary.test.ts apps/atlas/instructions.test.ts apps/atlas/ribbon.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): itinerary scale, ramps and road states for TIGER`.

### Task 7: Disc routing formats and the graph builder

**Files:**
- Create: `apps/atlas/tiger/format.ts`, `format.test.ts`, `scripts/atlas/tiger/graph-build.ts`, `graph-build.test.ts`

**Interfaces:**
- Consumes: `TopoChain`, `layerChains`, `inGraph` (Tasks 3, 5).
- Produces (all little-endian; every file starts with a 4-byte magic and a u32 version 1):
  ```ts
  export interface TigerGraph {           // graph.bin, loaded whole ("ATG1")
    nodeLon: Int32Array; nodeLat: Int32Array; nodeLayer: Uint8Array;   // sorted by (lon, lat, layer)
    first: Uint32Array; adjEdge: Uint32Array;                          // CSR over undirected edges
    edgeA: Uint32Array; edgeB: Uint32Array; edgeMeters: Float32Array; edgeRoad: Uint32Array;
    geomOffset: Float64Array;
    tlidFirst: Uint32Array; tlids: Float64Array;                       // member TLIDs of each (contracted) edge, in line order (TLIDs exceed 2^32)                                          // byte offset of each edge's line in graph-geom.bin (+1 entry)
    roads: GraphRoad[] }
  export interface GraphRoad { cls: TigerClass; identity: string; name: string; alt?: string; lvl: RouteKind; state?: string }
  export function encodeGraph(g: TigerGraph): Uint8Array; export function decodeGraph(b: ArrayBuffer): TigerGraph;
  export function encodeLine(pts: [number, number][]): Uint8Array; export function decodeLine(b: Uint8Array): [number, number][]; // zigzag varint deltas, µdeg
  export function findNode(g: TigerGraph, lon: number, lat: number, layer: 0 | 1): number; // -1 when absent
  export const TILE_DEG: number;           // fixed by Task 9 (starts at 0.05)
  export function tileOf(lonDeg: number, latDeg: number, deg?: number): [number, number];
  export function encodeTiles(tiles: Map<string, TopoChain[]>): Uint8Array;  // local.bin "ATL1": sorted directory (tx i16, ty i16, offset u64, length u32) + gzip(JSON) blocks
  export interface TileReader { tile(tx: number, ty: number): Promise<TopoChain[]> }
  export function tileReader(blob: Blob): Promise<TileReader>;              // reads the directory once, slices blocks
  export interface AddressEntry { core: string; dirp: string; type: string; dirs: string; side: "L" | "R"; from: number; to: number; imputed: boolean; zip: string; place: string; cousub: string; tlid: number; tile: [number, number] }
  export function encodeAddressShard(entries: AddressEntry[]): Uint8Array;  // address/<ss>.bin "ATA1": sorted directory by core + gzip(JSON) block per core
  export interface AddressShard { lookup(core: string): Promise<AddressEntry[]> }
  export function addressShardReader(blob: Blob): Promise<AddressShard>;
  export interface PlacesFile { localities: Locality[]; counties: Record<string, string>; zips: Record<string, string> } // zips → state FIPS
  export interface HighwayRow { id: string; label: string; detail: string; lon: number; lat: number; extent: [number, number, number, number] }
  // graph-build.ts
  export function buildGraph(chains: TopoChain[]): { graph: TigerGraph; geom: Uint8Array; stats: { chains: number; nodes: number; edges: number; contracted: number } };
  ```

Membership is `inGraph(cls)`. Contraction merges the two graph chains at a node when the node has exactly two graph chains on that layer with equal `identity` and `cls`. A merged edge's line is the concatenation and its metres the sum, and its road is the shared road. A chain goes into every tile its bbox touches; readers dedupe by TLID.

- [ ] **Step 1: Failing tests.**
  - `"graph round-trip"`: encode then decode is deep-equal.
  - `"line codec"`: 10,000 random µdeg lines round-trip exactly.
  - `"findNode"`: hit and miss on (lon, lat, layer).
  - `"tiles round-trip and dedupe"`: a chain crossing a tile edge is in both tiles, and `tileReader` returns it from either.
  - `"address shard"`: lookup `"COW HILL"` returns both sides; an absent core returns `[]`.
  - `"contraction keeps junctions"` (2006 Middlesex): every graph node of degree ≠ 2, every node where `identity` changes, and every layer-1/layer-0 boundary survives contraction. Graph metres total equals the members' metres total within 1e-6.
- [ ] **Step 2: Run** `bun test apps/atlas/tiger/format.test.ts scripts/atlas/tiger/graph-build.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): TIGER routing disc formats and graph builder`.

### Task 8: Composite router and the oracle

**Files:**
- Create: `apps/atlas/tiger/graph-router.ts`, `graph-router.test.ts`, `scripts/atlas/tiger/oracle.test.ts`

**Interfaces:**
- Consumes: `TigerGraph`, `findNode`, `decodeLine` (Task 7); `buildTigerNetwork` (Task 5); `snap`, `route`, `RouteOptions`, `CHANGE_PENALTY_S`, `PathResult` (router.ts).
- Produces:
  ```ts
  export interface CompositeStep { graph: boolean; edge: number; forward: boolean }
  export interface CompositePath { steps: CompositeStep[]; meters: number; seconds: number }
  export function routeComposite(g: TigerGraph, local: { net: Network; keys: NodeKeys }, a: Snap, b: Snap, o: RouteOptions): CompositePath | null;
  export interface Materialized { net: Network; legs: PathResult[]; snaps: [Snap, Snap][] }
  export function materialize(g: TigerGraph, lines: Map<number, [number, number][]>, locals: { net: Network; keys: NodeKeys }[], legs: { path: CompositePath; a: Snap; b: Snap; local: number }[]): Materialized;
  export const WINDOW_RADIUS = 1;        // tiles around a stop: (2r+1)²
  export const MAX_WINDOW_RADIUS = 8;    // grow until the stop's piece reaches a graph node
  ```

A* runs over the union: local nodes map onto graph nodes by key (`findNode`), and graph and local edges are both expanded. Edges are joined by key, so a graph-class chain present as a local copy and inside a contracted graph edge is harmless: both cost the same. The state is (node, last road identity), so the 120 s change penalty is charged as in `router.route`. The heuristic is great-circle ÷ `TIGER_MAX_MPH` (Quickest) or metres (Shortest). Ferries follow Avoid ferries, with the snapped-edge exception as in project 1.

`materialize` builds one `Network` holding the window chains and the graph edges used (lines fetched by the caller), and returns each leg as a `PathResult` on it, with the snaps already resolved.

The oracle (`oracle.test.ts`) is exhaustive `route` over `buildTigerNetwork(all routable Middlesex chains)` against `routeComposite` with the graph built from the same chains and the local windows. Pairs come from mulberry32 seed 1992: 150 near pairs (b's tile within Chebyshev distance 1 of a's) and 150 far pairs, each stop a random routable chain's midpoint, for both Quickest and Shortest, on 1992 and 2006.

- [ ] **Step 1: Failing tests.**
  - `graph-router.test.ts`: `"composite equals local on a local-only pair"`; `"graph middle"`: a path from a local street to another window 20 km away uses graph edges; `"no surface entry to freeway"` via the Task 5 overpass node.
  - `oracle.test.ts` `"oracle 1992"` and `"oracle 2006"` assert:
    - near: same expanded TLID sequence (graph edges expand through `tlids`; a contracted edge and its local copies expand alike) and `|cost − exact| ≤ 1e-6·exact`. Tie rule: when the sequences differ but the costs are equal within 1e-9·exact, the pair is a tie. Ties are allowed, counted and printed;
    - far: `cost ≥ exact − 1e-6` and `cost ≤ 1.01·exact`;
    - `nearCount ≥ 150` and `farCount ≥ 150` routable pairs, with unroutable pairs agreeing (both null);
    - print every miss as `pair i: exact X, hier Y (+Z%)`.
- [ ] **Step 2: Run** `bun test apps/atlas/tiger/graph-router.test.ts scripts/atlas/tiger/oracle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.

  **Escalation if not** (in order, each re-run and recorded):
  1. Window radius 2.
  2. Add A4 chains with any route to the graph.

  If neither holds, stop and report the misses to the controller. Never raise the 1%.
- [ ] **Step 5: Commit** `feat(atlas): hierarchical TIGER router with exhaustive oracle`.

### Task 9: Measure on one state, then fix the layout constants

**Files:**
- Create: `scripts/atlas/tiger/measure.mjs`
- Modify: `apps/atlas/tiger/format.ts` (`TILE_DEG`), `docs/superpowers/specs/2026-11-11-atlas-directions-design.md` (a "Measured (project 2)" table under Disc format)

**Interfaces:**
- Consumes: Tasks 4, 7 and 8.
- Produces: final `TILE_DEG`, and the measured table.

- [ ] **Step 1:** `measure.mjs --year Y --states 09`. It downloads the 8 CT counties per year to `$TMPDIR` and reports, for `TILE_DEG ∈ {0.025, 0.05, 0.1}`:
  - bytes of graph.bin, graph-geom.bin, local.bin, address shard, places and highways;
  - mean window bytes (3×3);
  - oracle near/far pass counts on the state.

  It also reports CT road-chain counts and a national estimate: CT bytes × national road chains ÷ CT road chains, with the national count from the 1992 build note (29.5 M segments) until Task 18 measures each year.
- [ ] **Step 2:** Run it for 1992 and 2006 on CT, and on Wyoming (`--states 56`, sparse) for window reach to the graph: the share of random stops needing radius > 1, and the maximum radius used. Ceilings: if the national estimate of graph.bin exceeds 400 MB, or its decode in a worker exceeds 10 s on the reference machine, stop and ask the controller before freezing the layout. Pick the `TILE_DEG` with the smallest mean window bytes that passes the oracle. Write the table into the spec with the environment (machine, Bun version).
- [ ] **Step 3:** `bun test apps/atlas/tiger scripts/atlas/tiger`. Expected: PASS with the chosen constant.
- [ ] **Step 4: Commit** `docs(atlas): measured TIGER disc sizes; fix the local tile size`.

### Task 10: Address parsing, matching and interpolation

**Files:**
- Create: `apps/atlas/tiger/address.ts`, `address.test.ts`

**Interfaces:**
- Consumes: `streetParts`, vocab (Task 3); `AddressEntry`, `PlacesFile` (Task 7); `TopoChain` lines.
- Produces:
  ```ts
  export interface AddressQuery { number: number; dirp: string; core: string; type: string; dirs: string; place?: string; state?: string; zip?: string }
  export type AddressParse = { kind: "query"; query: AddressQuery } | { kind: "not-address" } | { kind: "no-locality" } | { kind: "unsupported-number" }; // "10-01 …"
  export function parseAddress(text: string): AddressParse;
  export function looksLikeAddress(text: string): boolean;                       // leading house number + a word
  export function matchEntries(q: AddressQuery, entries: AddressEntry[], codes: { places: Set<string>; cousubs: Set<string> }): AddressEntry[];
  export function interpolate(e: AddressEntry, n: number, line: [number, number][]): { lon: number; lat: number; approx: boolean };
  export const ADDRESS_OFFSET_M = 12;
  ```

Rules:
- Parse `number [dir] name [type] [dir][, place | , place, ST | , ST ZIP | ZIP]` through the Task 3 normaliser. A house number that is not all digits (`10-01`) returns `unsupported-number`, which Find shows as the plain not-found.
- Query parts that are present must equal the entry's; a missing type or directional matches any.
- A ZIP filters on `entry.zip`. A place filters on `entry.place ∈ places` or `entry.cousub ∈ cousubs` for that side.
- The number is in [min(from, to), max(from, to)] with the parity of `from`.
- The position is linear along the chain's line from its start node: t = (n − from)/(to − from), or 0.5 when from = to. It is offset `ADDRESS_OFFSET_M` to the left (L) or right (R) of travel from start to end.
- `approx` = `entry.imputed`.

- [ ] **Step 1: Failing tests.**
  - `"parse"`: `"181 Cow Hill Rd, Clinton, CT"` → query `{number:181, core:"COW HILL", type:"RD", place:"CLINTON", state:"CT"}`; `"199 Cow Hill Road 06413"` → zip `"06413"`; `"123 Main St"` → `no-locality`; `"Middletown"` → `not-address`.
  - `"Cow Hill 2006 left"`: 181 on the 2006 TLID 113891510 left entry (175–187) gives t = 0.5, offset left, `approx: true`.
  - `"Cow Hill 1992"`: 199 on the 1992 left entry (195–203) gives `approx: false`.
  - `"parity"`: 180 does not match the left side 175–187.
  - `"descending range"`: an entry 240–226 matches 230.
  - `"range ends"`: 175 and 187 both match.
  - `"hyphenated"`: `"10-01 Reynolds St, Queens, NY"` → `unsupported-number`.
  - `"locality by cousub"`: the place set empty, cousub `15350` matches.
- [ ] **Step 2: Run** `bun test apps/atlas/tiger/address.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): TIGER address parsing, matching and interpolation`.

### Task 11: The disc build without GDAL, and the CT fixture

**Files:**
- Rewrite: `scripts/atlas/build-tiger-edition.mjs` (same CLI plus `--max-zoom`, `--keep-work`)
- Create: `scripts/atlas/tiger/buckets.ts`, `buckets.test.ts`
- Modify: `test-fixtures/atlas-1992-ct.iso` (rebuilt statewide from raw TIGER), `scripts/atlas/tiger/oracle.test.ts` (adds the statewide ISO run), `sdk/system/packages/internal/registry.ts` (comment: no GDAL), `.claude/rules/disc-packages.md` (TIGER disc layout paragraph)
- Delete: `scripts/atlas/build-ct-pmtiles-fixture.mjs`, `test-fixtures/atlas-1992-ct-roads.ndjson.gz`, `test-fixtures/atlas-1992-ct-places.ndjson.gz`

**Interfaces:**
- Consumes: Tasks 1–10.
- Produces: an ISO whose `meta.json` is
  ```json
  { "version": 1, "volumeLabel": "Atlas Data 1992", "format": "pmtiles", "tiles": "/roads.pmtiles", "bbox": [...],
    "builtFrom": "...", "routing": 1, "datum": "NAD83",
    "tiger": { "year": 1992, "tileDeg": 0.05, "graph": "/routing/graph.bin", "graphGeom": "/routing/graph-geom.bin",
               "local": "/routing/local.bin", "places": "/places.json.gz", "highways": "/find/highways.json.gz",
               "address": "/address/{ss}.bin", "states": ["09"] } }
  ```
  `<iso>.json` beside it records `{year, bytes, sha256, parts: {pmtiles, graph, graphGeom, local, address, places, highways}, counts: CountyStats totals, peakRssMb}`.

Pipeline (external memory):
1. **Per county** (pool as today): unzip and `assembleCounty`. Unknown CFCCs are collected rather than thrown, and the build fails after pass 1 with the full list. Then append three outputs: tippecanoe NDJSON (`{cls: drawClass}` roads, RT7 point landmarks as `places`), routable chains to coarse 1° bucket files (every bucket its bbox touches), and address entries to per-state files.
2. **Per bucket:** dedupe by TLID through `mergeDuplicate` (every copy of a chain, from any county or state, lands in the same buckets), then `layerChains` (every chain at a node in the bucket is present). Emit local tiles inside the bucket and graph-member chains to a graph temp file.
3. `buildGraph` over the graph temp file's topology. Lines are streamed from disk by offset.
4. **Per state:** sort the address entries and encode the shard.
5. Places and highways. A highway row per (route kind, number, state) has label `I-95` / `US 1` / `CT 9`, detail `"CT · 58 mi"`, and the extent of its graph edges.
6. tippecanoe, then the ISO.

Log RSS to `ATLAS_PROGRESS` every 150 counties. The budget is a peak bun RSS ≤ 3 GiB (the runner container caps at 4,500 MiB).

- [ ] **Step 1: Failing tests** in `buckets.test.ts`:
  - `"a chain is in every bucket its bbox touches"`;
  - `"node layers from buckets equal layers from the whole set"` (Middlesex 2006, 0.1° buckets for the test);
  - `"county pass is deterministic"` (two runs give identical bytes).
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/buckets.test.ts`. Expected: FAIL. Implement, then PASS.
- [ ] **Step 3: Rebuild the fixture:** `bun scripts/atlas/build-tiger-edition.mjs --year 1992 --states 09 --max-zoom 12 --out test-fixtures/atlas-1992-ct.iso`. Record size and sha256 in the commit body, and that it was built with no GDAL on PATH (`command -v ogr2ogr` empty).
- [ ] **Step 4:** Add `"oracle on the statewide fixture"` to `oracle.test.ts`. It reads the ISO with `sdk/system/files/internal/iso9660.ts`, rebuilds exhaustive from all local tiles, and runs 300 pairs with the same assertions as Task 8. Run `bun test scripts/atlas/tiger`. Expected: PASS.
- [ ] **Step 5:** Run `scripts/e2e/atlas-vintage-shot.mjs` and `atlas-editions-shot.mjs` against the dev server. Read the screenshots: CT roads drawn, interstates at z4+, local streets at z10+. Compare against the same scripts on `origin/main` (worktree reference). The roads must sit about 40 m east of before (ruling 3), and nothing else may change except A0x roads now appearing at their effective class's zoom.
- [ ] **Step 6: Commit** `feat(atlas): build TIGER discs with our reader and routing data` (staging the deletions explicitly).

### Task 12: The worker routes and indexes TIGER editions

**Files:**
- Create: `apps/atlas/tiger/plan.ts`, `scripts/atlas/tiger/plan.test.ts` (it reads the ISO through the `internal/` ISO parser, so it lives under `scripts/`)
- Modify: `apps/atlas/data-source.ts`, `route-client.ts`, `route-client.test.ts`, `route-worker.ts`, `route-plan.ts`, `search-index.ts`, `search-index.test.ts`

**Interfaces:**
- Consumes: Tasks 6–8; `editionFor`, `planRoute` (route-plan.ts).
- Produces:
  ```ts
  // data-source.ts
  export interface TigerFiles { year: number; graph: Blob; graphGeom: Blob; local: Blob; places: Blob; highways: Blob; address: Record<string, Blob> }
  export async function editionTigerFiles(id: string): Promise<TigerFiles | null>; // null when meta.routing is absent
  // route-client.ts — EditionRoads becomes:
  export type EditionData = { kind: "ne"; roads: Blob } | { kind: "tiger"; files: TigerFiles } | null;
  export type EditionRoads = (edition: string) => Promise<EditionData>;
  // plan.ts
  export interface TigerSource { graph: TigerGraph; tiles: TileReader; line(edge: number): Promise<[number, number][]>; places: PlacesFile }
  export async function openTigerSource(files: TigerFiles): Promise<TigerSource>;
  export async function planTiger(src: TigerSource, data: PlanData, req: PlanRequest): Promise<PlanResult>;
  export async function tigerTimeMatrix(src: TigerSource, stops: { lon: number; lat: number }[]): Promise<Float64Array>;
  // route-plan.ts
  export const ROUTING_EDITIONS: readonly string[]; // + "atlas-1992", "atlas-2000", "atlas-2006"
  // search-index.ts
  export interface SearchTown { …; county?: string }   // detail "CT · Middlesex County" when set
  export interface SearchSource { …; highways?: HighwayRow[] }  // prebuilt rows replace the roads-derived ones
  ```

`planTiger` per leg:
1. Load the windows around a and b, growing up to `MAX_WINDOW_RADIUS`. Tiles are cached LRU, 64 entries.
2. `buildTigerNetwork` over the deduped window chains, then `snap` both stops.
3. `routeComposite`, fetch the used graph lines, and `materialize`.

Over all legs, `buildItinerary(net, legs, stops, {…ctx, scale: TIGER_SCALE, stateSource: "roads", cities: localities as City (state = full state name)}, snaps)`. `TopoChain.road.state` is the full state name of STATEL when STATEL = STATER and absent otherwise (set by Task 11's build). `failedLeg` follows project 1. The worker answers `index` for a TIGER edition from `places` (towns: one per (name, county), place preferred over cousub) and `highways`. `[atlas-route]` lines record graph load ms, windows loaded, tiles read, search ms and nodes settled.

- [ ] **Step 1: Failing tests.**
  - `scripts/atlas/tiger/plan.test.ts` over the fixture ISO's files as Blobs:
    - `"Middletown to Old Saybrook"` (lat, lon 41.5623, −72.6506 → 41.2918, −72.3762) has non-empty steps, an I-95 or CT 9 row, and every road row a TIGER road;
    - `"CT 9 shown with its name"`: some step `road` is `{kind:"S", number:"9", name:"Chester Bowles Hwy"}`;
    - `"no route across water"` returns `failedLeg 0` for a stop at sea;
    - `"time matrix"` is 3×3 and finite.
    - `"known-answer itinerary"`: on the first green run, check the Middletown → Old Saybrook route by eye against the map: CT 9 south for most of it, total 20–30 mi. Then pin its rows into the test: kind, road, heading, and leg miles to 0.1.
  - `route-client.test.ts`: `"tiger edition data is sent once"`.
  - `search-index.test.ts`: `"prebuilt highways"`, `"county detail"`.
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/plan.test.ts apps/atlas/route-client.test.ts apps/atlas/search-index.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In the worker, a TIGER plan whose files are not loaded routes on base and says so (`editionUsed: "base"`), as Detailed does.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): route and index TIGER editions in the worker`.

### Task 13: Directions on TIGER editions (UI)

**Files:**
- Modify: `apps/atlas/directions-model.ts`, `directions-model.test.ts`, `layers.ts`, `layers.test.ts`, `panels/directions.ts`, `view.ts`

**Interfaces:**
- Consumes: Task 12's `editionTigerFiles`, `EditionData`.
- Produces:
  ```ts
  export function routingEdition(shown: string, discRouting: boolean | null): string; // a TIGER edition routes on itself unless discRouting === false
  export function dataLimitsLine(shown: string, discRouting: boolean | null): string;
  export function hasFerryData(edition: string): boolean;  // every edition (NE ferries, TIGER A65)
  export function asksDirections(edition: string): boolean; // atlas-data and the three TIGER editions
  ```

- [ ] **Step 1: Failing tests.**
  - `"TIGER line"`: `dataLimitsLine("atlas-1992", true)` → `"1992 map: no one-way or turn data; times are estimates."`;
  - `"old TIGER disc"`: `dataLimitsLine("atlas-2006", false)` → `"2006 map shown; directions use the built-in highways."` and `routingEdition("atlas-2006", false) === "base"`;
  - `"tolls hidden on TIGER"`: `hasTollData("atlas-2000") === false`;
  - `"asks TIGER discs"`: `asksDirections("atlas-1992")`.
- [ ] **Step 2: Run** `bun test apps/atlas/directions-model.test.ts apps/atlas/layers.test.ts`. Expected: FAIL. Implement, then PASS.
- [ ] **Step 3: Browser check** (one agent-browser session, `?user=Eric&saver=0&welcome=0`, fixture installed as in `atlas-editions-shot.mjs`). Show 1992, route Middletown, CT → Old Saybrook, CT, and read the screenshot. Enumerate:
  - the data-limits line;
  - no Avoid tolls, with Avoid ferries present;
  - the summary with "est.";
  - the itinerary with shields (CT 9, I-95) and "Take the exit";
  - the ribbon;
  - the route drawn on TIGER streets.

  Also: with a pre-routing ISO (build `origin/main`'s fixture), the ruling-117 line and a route on the built-in highways. Then the Skia renderer (`?renderer=skia`) for the same route.
- [ ] **Step 4: Commit** `feat(atlas): directions on the TIGER editions`.

### Task 14: Address search in Find

**Files:**
- Modify: `apps/atlas/route-worker.ts`, `route-client.ts`, `route-client.test.ts`, `search-index.ts` (`HitKind` + `"addresses"`), `find-model.ts`, `find-model.test.ts`, `panels/find.ts`
- Create: `apps/atlas/address-search.ts`, `scripts/atlas/tiger/address-search.test.ts` (worker-side lookup over shard readers; the test reads the ISO, so it lives under `scripts/`)

**Interfaces:**
- Consumes: Tasks 7, 10, 12.
- Produces:
  ```ts
  export type AddressAnswer =
    | { kind: "hits"; hits: Hit[] }                       // detail "Clinton, CT 06413" + " · approx." when imputed
    | { kind: "notFound"; year: number }                  // "Not found in the 1992 map"
    | { kind: "needLocality" }                            // ruling 4 copy
    | { kind: "noAddressData"; year: number }             // "The installed 1992 disc has no street addresses."
    | { kind: "needTiger" };                              // "Street addresses need a TIGER edition — choose one in Layers."
  export async function searchAddress(src: TigerSource | null, shards: (state: string) => Promise<AddressShard>, edition: string, query: string): Promise<AddressAnswer>; // address-search.ts
  // RouteClient gains: address(edition: string, query: string): Promise<AddressAnswer>  (newest query wins; older resolve Superseded)
  // find-model.ts: GROUP_TITLES.addresses = "Addresses"; findRows(result, address?: AddressAnswer)
  ```

How the state is chosen: the query's state abbreviation, else the states holding the named locality (from `places`), else the ZIP's state. A non-address query never calls the worker (`looksLikeAddress`). Find shows place, highway and pin rows at once and adds the Addresses group when the answer lands; the newest query wins. The dim rows are notFound / needLocality / noAddressData / needTiger. `[atlas-address]` traces parse, states, candidates and filters.

- [ ] **Step 1: Failing tests.**
  - `address-search.test.ts` over the fixture ISO's shards (1992 statewide):
    - `"finds Cow Hill"`: `"199 Cow Hill Road, Clinton, CT"` → one hit, detail starting `Clinton, CT 06413`, no `approx.`;
    - `"not found"`: `"99999 Cow Hill Road, Clinton, CT"` → `{kind:"notFound", year:1992}`;
    - `"bare"`: `"123 Main St"` → `needLocality`;
    - `"several"`: `"1 Main St, CT"` lists more than one hit, sorted by town.
    - `"unsupported number"`: `"10-01 Cow Hill Road, Clinton, CT"` → `{kind:"notFound", year:1992}`, no throw.
  - `find-model.test.ts`: `"address rows"`, `"needTiger row on base"`.
  - `route-client.test.ts`: `"newest address query wins"`.
- [ ] **Step 2: Run** the three files. Expected: FAIL. Implement, then PASS.
- [ ] **Step 3: Browser check.** On 1992 type `199 Cow Hill Road, Clinton, CT`. Read the screenshot: the Addresses group, the row, Go To centring the callout on Cow Hill Rd. On the built-in map, the needTiger row. Then `123 Main St`.
- [ ] **Step 4: Commit** `feat(atlas): street-address search in Find on TIGER editions`.

### Task 15: Addresses in stop fields; re-resolve on edition switch

**Files:**
- Modify: `apps/atlas/stops.ts`, `stops.test.ts`, `directions-model.ts`, `directions-model.test.ts`, `panels/directions.ts`, `view.ts`

**Interfaces:**
- Consumes: `RouteClient.address` (Task 14).
- Produces:
  ```ts
  export function createStops(opts: { lookup(query: string): Candidate[]; lookupAddress?(query: string): Promise<AddressAnswer> }): StopsModel;
  // StopsModel gains: reresolve(edition: string): void   — re-runs every place/address source on the new edition's index; points untouched
  // Stop gains: missingOn?: string  (the year when the source does not exist there)
  export type RowState = "empty" | "resolved" | "choose" | "notFound" | "pending" | "missing";
  ```
  `"missing"` reads `"Not in the 1992 map"` (amber), and `"pending"` reads `"Looking up the address…"`. `buildPlanRequest` treats both as blocked. A late address answer for a superseded source is dropped.

- [ ] **Step 1: Failing tests.**
  - `stops.test.ts`: `"address resolves asynchronously"`; `"late answer for an old query is dropped"`; `"reresolve marks a missing place"` (a place absent from the new lookup gets `missingOn`, a point stays resolved).
  - `directions-model.test.ts`: `"missing blocks the request"`, `"route stops at previous stop"` (the plan uses the stops before the first missing row).
- [ ] **Step 2: Run.** Expected: FAIL. Implement, then PASS.
- [ ] **Step 3: Browser check.** Stop A `199 Cow Hill Road, Clinton, CT` and stop B `Middletown` on 1992. Route. Switch to the built-in map: stop A turns amber with the needTiger wording, never a guess. Switch back: it resolves again.
- [ ] **Step 4: Commit** `feat(atlas): addresses as stops; re-resolve stops on edition switch`.

### Task 16: Help, performance and full verification

**Files:**
- Modify: `apps/atlas/help.md`, `scripts/atlas/bench-atlas.mjs` (add a `tiger-route` scenario: the Task 12 CT route with the itinerary open)

- [ ] **Step 1: Help.** Cover the TIGER speeds table, the limited-access rule in one paragraph, what the data cannot know (no one-way or turns), 1992 converted from NAD27 (Hawaii not), the address syntax with a town or ZIP, "approx." meaning, and 1992 having no imputation information.
- [ ] **Step 2: Bench.** Run the bench on the branch and on `origin/main` (SwiftShader, labelled). Record draw p50/p95/max, longest main-thread task, and worker route ms for `tiger-route`. Budgets: no main-thread task > 50 ms during pan/zoom; draw p95 < 33 ms on TIGER at city zoom. Hand Eric the script and command for his machine numbers.
- [ ] **Step 3: Full browser pass.** Enumerate and screenshot, reading each one:
  - Find (cities = TIGER towns with county, Highways with CT 9, Addresses);
  - Directions on 2000 and 2006 as well as 1992;
  - Optimize with 4 stops;
  - Avoid ferries (Chester–Hadlyme ferry, A65, if present in the 2006 data: route with and without);
  - the old-disc path;
  - light/dark;
  - Skia.

  Compare the 1992 map at street zoom with an `origin/main` reference render.
- [ ] **Step 4:** Run the four gates: `bun run lint && bun run format:check && bun run typecheck` plus `bun test apps/atlas scripts/atlas`.
- [ ] **Step 5: Commit** `docs(atlas): help for TIGER directions and addresses; TIGER bench scenario`.

### Task 17: The vintage workflow without GDAL, publishing off by default

**Files:**
- Modify: `.github/workflows/atlas-vintage-disc.yml`, `.claude/rules/ci-workflows.md` (audit entry for this workflow), `.claude/rules/disc-packages.md` (how the runner gets tippecanoe)

Changes:
- Inputs gain `publish` (boolean, default `false`) and `states` (string, default `"all"`).
- `apt-get install` drops `gdal-bin` and keeps `xorriso unzip build-essential libsqlite3-dev zlib1g-dev git`. tippecanoe is still built from `felt/tippecanoe` source; the comment says why (not packaged for the ARM64 noble lima runner).
- "Resolve channel version", the rclone install, and "Upload to R2" run only when `inputs.publish`. Both `rclone copyto` calls gain `--no-check-dest`: a first publish of a new key otherwise 403s on the HEAD, per `disc-packages.md`.
- The step summary always prints `<iso>.json` (sizes per part, counts, peak RSS) and the wall time.
- Node 22 stays pinned (the `node -e` pointer step).

- [ ] **Step 1:** Edit. Then `bunx actionlint .github/workflows/atlas-vintage-disc.yml` if available, else a YAML parse with bun.
- [ ] **Step 2:** Push the branch and dispatch on it: `gh workflow run atlas-vintage-disc.yml --ref "$(git branch --show-current)" -f year=1992 -f states=09 -f publish=false`. `gh run watch`. Expected: green, a summary with sizes, and no upload step run.
- [ ] **Step 3: Commit** `ci(atlas): vintage discs build without GDAL; publishing is opt-in`.

### Task 18: National builds (no publish) and recorded sizes

**Files:**
- Modify: `docs/superpowers/specs/2026-11-11-atlas-directions-design.md` (the Measured table gains a national row per year)

- [ ] **Step 1:** Dispatch per year: `gh workflow run atlas-vintage-disc.yml --ref <branch> -f year=<Y> -f states=all -f publish=false` for 1992, 2000 and 2006. The workflow serialises them (max-parallel 1). Watch each.
- [ ] **Step 2:** If a run fails on memory (exit 137, or `dmesg` OOM on the lima VM) or exceeds the job limit, run it locally: `ATLAS_PROGRESS=$TMPDIR/tiger-<Y>.log bun scripts/atlas/build-tiger-edition.mjs --year <Y> --states all --out $TMPDIR/atlas-<Y>.iso` (needs tippecanoe and xorriso), and record that it ran locally and on which machine.
- [ ] **Step 3:** Record per year, from `<iso>.json`: ISO bytes and sha256, each part's bytes, chain counts by class, `a0xRouted` (1992), skipped ranges, excluded sides, counties skipped, peak RSS, and wall time. Also the counted unparsed route-like names (top 20). If any is a real route spelling, file it as a follow-up; do not change the table after the measured run without re-running.
- [ ] **Step 4:** Smoke-test one national ISO locally. A dry run discards its ISO, so this uses a local national build of 2006 (Step 2's command, run locally even if CI succeeded). Mount it through `agent-open` with the file path and route Hartford, CT → Boston, MA on 2006. Read the screenshot, and record the worker's `[atlas-route]` graph load ms and search ms.
- [ ] **Step 5: Commit** `docs(atlas): national TIGER disc sizes for 1992, 2000 and 2006`.

### Task 19: Prepare publishing, then stop

**Files:**
- Create: nothing. The commands go in the PR body and the report to the controller.

- [ ] **Step 1:** Write out, per year, the exact command Eric runs when he approves: `gh workflow run atlas-vintage-disc.yml --ref main -f year=<Y> -f states=all -f publish=true`. List what it does: the version bump from live `latest.json`, the rclone upload with `--no-check-dest` (first publish of a key 403s on HEAD otherwise, per `disc-packages.md`), and the pointer flip. List what every user then sees: "update available" on an installed TIGER disc; after updating, directions and addresses.
- [ ] **Step 2:** Re-read the workflow and confirm that every upload step is gated on `inputs.publish` and that both `rclone copyto` calls carry `--no-check-dest` (Task 17).
- [ ] **Step 2b:** Note in the report that `publish=true` rebuilds from Census rather than reusing the dry run. The build is deterministic, so it must reproduce Task 18's sha256 for that year; a different digest means the Census data changed, and must be reported before the pointer is trusted.
- [ ] **Step 3: Stop.** Do not dispatch with `publish=true`. Report: "Publishing waits for Eric's go-ahead."

### Task 20: Wrap-up (controller)

- [ ] Whole-branch review. Blog post via the `session-blog-post` skill, in this branch. The PR body carries before/after screenshots (`gh --attach`), the bench numbers, the measured sizes, Rulings 1–9 for Eric to confirm, and Task 19's publish commands.

---

## Self-review notes

- **Spec coverage.**

  | Spec item | Task |
  |---|---|
  | Reader per vintage (RT1/2/4/5/6, RTC, NAM) | T1 |
  | Fail on malformed / unknown | T1, T3 |
  | Names and route kind | T3 |
  | Limited-access rule with hand-checked interchanges | T5 |
  | CFCC routability; 1992 codes confirmed from the documentation | T3 + rulings 1, 9 |
  | Speeds | T3, T5 |
  | Graph, local tiles, address index, places, `meta.routing` | T7, T11 |
  | Size per part measured on one state before fixing the layout | T9 |
  | Hierarchical router + oracle | T8, T11 |
  | Worker | T12 |
  | Data-limits line / tolls hidden / ferries | T13 |
  | Address parse/match/parity/interpolation/approx./not found | T10, T14 |
  | Addresses in stops; re-resolve on edition switch (Editions and routing rules) | T15 |
  | State crossings from STATEL/STATER | T6 |
  | Ramps "take the exit" / "merge onto" | T6 |
  | CT fixture rebuilt | T11 |
  | Workflow manual, no GDAL | T17 |
  | National build and sizes | T18 |
  | Publish waits | T19 |

- **Spec corrections surfaced as rulings rather than silently applied:** 1992 A0x meaning, 1992 impute flags, NAD27, the town/ZIP requirement, county subdivisions as towns.
- **Out of scope here** (projects 3–5): the road matcher. 2000/2006 RTH TLID-history records exist and will help it, but they are not read now.
