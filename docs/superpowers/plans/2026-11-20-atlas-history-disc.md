# Atlas: Complete the Years, Phase 2 (the History Disc) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the `atlas-history` overlay disc and its Atlas layer. It carries railroads (Atack), canals, steamboat rivers, historic county lines (Newberry), former places (GNIS 2021) and Interstates by year (NHPN v1995 + PR-511). The timeline then shows a map for every year from 1790. Along the way, build the shared DBF/SHP/PRJ reader and the Albers inverse that phase 3 will reuse.

**Architecture:** A build tool (`scripts/atlas/build-history-disc.mjs`) reads the sources through a new strict shapefile reader (`scripts/atlas/shp/`). It turns each source into dated line features and writes one compact file, `history.bin` (magic `ATH1`). That file reuses the street disc's codec, its 1° cell directory and its `LineBatch` shape. Former places go into `history/places.json.gz`. In the app, a module worker owned by a page-side `HistorySource` (`apps/atlas/history-worker.ts` and `history-source.ts`) answers each view with lines that carry their years. The engine filters those lines by the live cursor year when it builds the frame, so scrubbing the timeline sends no message and reads nothing. Find's route worker indexes the former places.

**Tech Stack:** TypeScript, `bun test`, Bun scripts with `unzip`, `curl` and `xorriso` (through `scripts/lib/iso-builder.ts`, unchanged). The app uses the `sdk/gui` toolkit on both the DOM and Skia renderers, and module workers. agent-browser does the verification.

**Spec:** `docs/superpowers/specs/2026-11-18-atlas-complete-the-years-design.md`. This plan implements Roadmap item 2. It also follows these spec sections: "Historic overlays", "NHPN + PR-511", "Datum handling", "Non-routable editions", "The timeline (Layers)", "Testing" and the binding "Decisions on the open questions (2026-11-18)". The compact format it reuses is `docs/superpowers/specs/2026-11-18-atlas-compact-disc-design.md`. `.superpowers/data-sources-historic.md` is git-ignored, so the facts this plan needs from it are copied below.

## Global Constraints

- **No logins, nothing that is not easily downloadable [O].** Every source is a plain HTTPS GET of a URL in the source table below. Licences are no concern [O], but each fetch records its provenance (URL, bytes, sha256, date) in the mirror manifest.
- **Nothing is published [O].** No R2 upload, no `latest.json`, no workflow dispatch with `publish`. The registry row ships as an unpublished channel row (`bytes: 0`, zero sha256). See "Publishing" at the end.
- **The history disc is never routable [O].** It adds no route, no graph and no Directions text. Before 1980 Directions keep reading `No road map for <year>.`
- **No guessing (spec Anti-goals).** A feature with no date is drawn as undated, never pinned to a year. An Interstate segment that is not placed is not drawn, and it is listed in the build report. A field the reader needs and does not find fails the build. A shape type or projection outside the accepted set fails the build.
- **History layers draw only when the map is By year.** Built-in highways and Detailed are modern maps, and old railroads drawn over modern highways would break the "no modern roads under an old year" rule.
- **Do not change `scripts/lib/iso-builder.ts`, `apps/atlas/tiger/lines.ts` or `encodeLines`, or any existing disc's bytes.** `test-fixtures/atlas-1992-ct.iso` and `atlas-1992-ct-street.iso` must stay byte-identical.
- **Workers:** decoding and simplification run in `history-worker.ts`, never on the page (`.claude/rules/workers.md`). The worker is DOM-free.
- **Colours are theme tokens** (`Color.*` in `map-inks.ts`), never hex.
- **Shared layers stay generic.** Nothing under `sdk/` learns about Atlas or history.
- **Debug flag:** `localStorage["yore.atlas.historyDebug"]="1"` logs `[atlas-history]` lines: each view (box, z, level, layers, lines per layer, ms), each cell decode, each year filter pass (lines in and lines drawn), and worker respawns. It stays in the tree.
- **Environment:**
  - Run targeted tests only (`bun test <paths>`).
  - Before each commit run `bun run lint` and `bun run format:check`. Before each task's last commit, also run `bun run typecheck`.
  - Stage files by explicit path, never with `git add -A`. End every commit message with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Use at most one agent-browser session, opened with `?user=X&saver=0&welcome=0`, and close it afterwards.
  - Do not commit `blog/feed.xml` or `apps/help/sdk-index.json`.
- **Upstream contact:** fetch only. Make one sequential request per NBER file and contact no maintainer of any source.

### Sources (checked 2026-11-20, HTTP status and `content-length`)

| Id | URL | Bytes |
|---|---|---|
| `atack-rail` | `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2024/09/RR1826-1911Modified103123.zip` | 16,333,253 |
| `atack-canals` | `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2017/03/19thC_Canals_March2017.zip` | 955,228 |
| `atack-steamboat` | `https://cdn.vanderbilt.edu/t2-my/my-prd/wp-content/uploads/sites/133/2016/02/SteamboatNavigatedRiverContigUSAprojection.zip` | 4,801,640 |
| `newberry-us` | `https://digital.newberry.org/ahcb/downloads/gis/US_AtlasHCB_Counties_Gen001.zip` | 53,391,588 |
| `newberry-ct` (fixture only) | `https://digital.newberry.org/ahcb/downloads/gis/CT_AtlasHCB.zip` | 2,148,825 |
| `gnis-hist` | `https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Archive/TopicalGazetteers/HIST_FEATURES.zip` | 5,106,950 |
| `gnis-desc` | `https://prd-tnm.s3.amazonaws.com/StagedProducts/GeographicNames/Topical/FeatureDescriptionHistory_National_Text.zip` | 5,351,073 (current; changes, so the sha256 is recorded per fetch and never pinned) |
| `nhpn-ds6` | `https://ntlrepository.blob.core.windows.net/lib/80000/80000/80085/NTAD_NHPN1.zip` (= ROSA P `dot_54952_DS6.zip`) | 436,825,971. Only the member `NTAD1996_SHP_Final_NHPN_1995.zip` is read: local header at offset 64,985,659, 30,661,363 bytes deflated, 30,916,351 bytes inflated. It is fetched with an HTTP range (206 checked). |
| `nber-roads{1,2,3}` | `https://data.nber.org/transportation/HighwayData/data/roads{1,2,3}_final.csv` | 456,965 / 456,929 / 31,603 |
| `nber-routelog` | `https://data.nber.org/transportation/HighwayData/data/routelog.csv` | 13,233 |

**NBER is bot-gated (marked for the owner).** Its page says bots are disallowed. A User-Agent containing `compatible; generic-fetch` gets HTTP 403 "Prevent Bots". curl's default User-Agent, and the mirror's existing `USER_AGENT` (`scripts/atlas/tiger/uchicago.ts`, which `curlTo` sends), both get 200 on the `/transportation/HighwayData/` path; the old `/data/transportation/` path 301s to it. Fetch the four CSVs once, sequentially, through `curlTo`. Any HTML body fails the fetch. If the owner rules NBER out, cut Tasks 5–6 and the Interstates layer; nothing else depends on them.

### Dropped or not used

- **The Library of Congress CC0 Newberry copy:** dropped. It was never located, and only a Zenodo search snippet mentions it. `Gen001` is used instead, as the spec allows. Its download page's reuse statement is saved next to the manifest.
- **Hubbard `openings.zip`:** not used. Its `open` field is undecoded (spec).
- **The current GNIS `HistoricalFeatures_National_Text.zip` (26,300 rows):** not used. It dropped the anthropogenic classes, so the 2021 archive is used.
- **`NTAD1995_SHP_Final_NHPNV2.zip`:** not opened. The 1995 vintage read is the member named `…_NHPN_1995`.

### Rulings this plan makes (spec conflicts resolved by the files)

1. **The reader is wider than the spec's TIGER list.**
   - DBF field types are `C N F D L`. Atack railroads and Newberry carry `F` fields.
   - SHP types are 3 (PolyLine) and 5 (Polygon), plus null records (type 0). Newberry is type 5.
   - Each caller says which shape types it accepts, so phase 3's EDGES still accepts only 3.
2. **Text encoding comes from the `.cpg`.** The values seen are `UTF-8` (railroads, steamboat) and `ANSI 1252` (canals). Without a `.cpg` (Newberry, NHPN, TIGER) the reader decodes Latin-1. Any other `.cpg` value throws.
3. **Steamboat rivers are dated.** The spec has them undated, but they carry `START`/`END`. They draw when `START ≤ year < END`.
4. **`2100` means "still open"** in Atack `CLOSED` and `END` (canals: 29 rows; steamboat: 185 rows). It is stored as open-ended. Blank never occurs, so blank throws.
5. **Railroad years run 1830–1916 (`InOpBy`, 63 distinct values).** The file name's 1826–1911 is not used, and the legend says "Railroads 1830–1916".
6. **Newberry's horizon is open-ended.** `END_DATE ≥ 20001231` (the dataset's end) is stored as open-ended. A version is in force in year Y when `START_DATE ≤ Y-01-01 ≤ END_DATE`. A version that spans no 1 January is never drawn and is counted in the report.
7. **NHPN v1995's attributes are in a sidecar.**
   - The `.shp` table holds only `ID`. `SIGN1..3`, `STFIPS`, `MILES` and the rest are in `NHPN_T01.DBF`, joined on `ID = LINKID` (all 107,448 ids match).
   - The `.prj` is `GEOGCS["GCS_WGS_1984"…]`, accepted as NAD83 (spec Datum).
   - `ACONTROL` exists. The NHPN routing measurement belongs to phase 4, not here.
8. **PR-511 follows `form500-cons.do` §§2–4 and its `d_open` block, and nothing else.** §5 (filling gaps) and the per-mile breakup are not done: a gap is simply not drawn.
   - **Years** are two digits: `year = 1900 + date mod 100`, accepted for `36 ≤ yy ≤ 93`. The do-file's own range check stops at 92, but 1993 dates occur. Three date fields (yy 17, 17 and 27, in 3 rows) fall outside; each is treated as blank and listed in the report as `badDates`.
   - **Milepost fixes (§3).** A 3-digit route is rebased so its first `mpost` is 0. The do-file's per-route table of `mpost` shifts is copied verbatim as `MPOST_FIXES` (29 `replace` lines, `statefips`/`intst`/condition/shift), with a comment citing `form500-cons.do` §3. This is the source's own cleaning, not ours, and no CT row is touched by it.
   - **Repeated segments (§4).** These are dropped by the do-file's rule. Within a route, when a segment does not meet its successor within 1 mile (`check0`), and the successor starts before `mpost + length − 0.50 mi`, the following segment nearer to `mpost + length` wins and the others are flagged; up to five in a row. Dropped rows are counted as `repeated`.
   - **Opening year** is computed as follows:
     1. `open = min(3→1, 2→1, 3→2)`;
     2. else `max(4→3, 5→43, 5→41)`;
     3. else `d_6`;
     4. else `d_stgp`;
     5. a status group whose first character is `3`, `4` or `5` is not open.
   - **Under construction** runs from `min(4→3, 5→43)` until the opening year, when that start is earlier.
   - **Mileposts and lengths** are hundredths of a mile. `mpost` is the segment's start. Two checks agree: CT I-95 sums to 11,157 = routelog 111.57, and AL I-10 sums to 6,630 against routelog 66.31.
   - **Route codes** are text: the last character is a suffix (`0` = none). `950` → `95`, `2910` → `291`, `035E` → `35E`. A code whose prefix is not digits (`03SW`) is unplaced.
   - **`stgp` typos** are fixed with the do-file's table, verbatim: `2A1P→2A1F`, `1AIF→1A1F`, `6BI→6B1`, `IA3F→1A3F`, `IAIF→1A1F`, `BA2→3A2`.
9. **The 5% mileage rule decides placement per route and state, and CT expects misses.** NHPN `MILES` sums against routelog: I-291 3.0 vs 6.02, and I-691 11.19 vs 8.38. Those routes are unplaced and listed, never stretched.
10. **GNIS rows without coordinates never plot.** The archive has 168,673 data rows. 39,025 have `PRIM_LAT_DEC` 0 or blank and are skipped and counted, which leaves 129,648 former places.
11. **Albers parameters come from the `.prj`.** For Atack: GRS 1980, central meridian −96, standard parallels 29.5/45.5, latitude of origin **37.5**, false easting/northing 0, metres. There are no hard-coded constants.
12. **The year filter runs on the page, in the engine's frame build, not in the painter worker (a deviation from the spec's wording).** The history worker sends each line's years with its geometry. The spec's real requirement is that scrubbing never refetches, and this meets it with no worker round trip at all. The painter receives screen-space steps that know nothing of years.
13. **A second worker, not the street worker.** History is independent of the road edition. Before 1980 there is no edition, so there is no street worker to ask. `history-worker.ts` copies the street worker's protocol shape and reuses `simplifyChain`, `promiseLru` and the codec.
14. **Not PMTiles.** `openOverlaySource` branches on the disc's `meta.json` `format`. `"history"` opens a `HistorySource`, and anything else keeps the PMTiles path. `OverlaySrc` gains an optional `history` view.
15. **Layer switches and defaults:**
    - Six Show switches: Railroads, Canals, Steamboat rivers, Historic counties, Former places, Interstates by year. They are saved in `layers.ts`, and all default on.
    - They are dimmed with a reason when the history overlay is off or the map is not By year.
    - While Historic counties draws, the base map's modern county lines are not drawn.
    - Interstates by year draws over any road edition, above the roads, in `Color.danger`. Segments under construction draw dashed.
16. **Former places** draw as dots from z9, with labels from z11. Labels go through the city-label placer after cities, so towns win collisions. Find gets a "Former places" group, indexed by the route worker, which owns Find.
17. **Play over overlays alone before 1980 is deferred** to the Time project. This phase only makes the cursor's year drive the overlays.

## Review Focus

1. **Scrubbing the timeline fast across 1790–1980 with every layer on, at national zoom.** The map follows the thumb with no worker message per input, and draw p95 stays under 33 ms (`yore.atlas.perfDebug`). Test: Task 9's "year change posts nothing" and Task 12's measurement.
2. **A year exactly on a boundary:** a canal's `CLOSED` year, a county version's start, and the year an Interstate segment opens. Each uses the half-open rule `from ≤ year < until` (counties use their 1 January rule). Test: Task 7 (`historyState`) and Task 4 (Middlesex).
3. **History installed, then the map switched to Built-in or Detailed, then back to By year.** No history line draws on a modern map, and the lines return without reinstalling. Test: Task 9.
4. **A real source file the reader has never seen:** an unexpected shape type, `.cpg`, deleted record, or projected `.prj`. The build stops with the file named, and never writes a disc. Test: Tasks 1–2 failure paths, and Task 8 "bad source aborts".
5. **The history worker dying mid-scrub,** for example on an out-of-memory decode of a large county cell. The source respawns at most `MAX_RESPAWNS` times, then shows the map without history and logs once. It never retries forever or freezes the map. Test: Task 9.

---

## File map

**New, builder (Node/Bun):**
- `scripts/atlas/shp/dbf.ts`, `shp.ts`, `prj.ts`, `albers.ts` and `shapefile.ts`, each with a test. These are the shared reader that phase 3 extends.
- `scripts/atlas/shp/testing.ts`: `writeDbf` and `writeShp`, used by tests and by the fixture clipper.
- `scripts/atlas/history/sources.ts` (+ test): the source table, the manifest type and the member extractor.
- `scripts/atlas/history/fetch.mjs`: the mirror fetcher.
- `scripts/atlas/history/atack.ts`, `newberry.ts`, `gnis.ts`, `pr511.ts`, `nhpn.ts` and `interstates.ts`, each with a test.
- `scripts/atlas/history/fetch-ct-fixture.mjs`: writes the committed clips.
- `scripts/atlas/build-history-disc.mjs` (+ `build-history-disc.test.ts`).
- `test-fixtures/atlas-history/ct/*`: the clipped CT sources.
- `test-fixtures/atlas-history-ct.iso` and its `.json` report.

**New, app:**
- `apps/atlas/history/format.ts` (+ test): types, `history.bin` encode/decode, `historyState`, `historyPlan`.
- `apps/atlas/history-worker.ts`.
- `apps/atlas/history-source.ts` (+ test).

**Modified:**
- `apps/atlas/{data-source,map-canvas,map-frame,map-inks,layers,context,view,search-index,find-model,route-worker,route-client}.ts`, `apps/atlas/panels/layers.ts`, `apps/atlas/manifest.ts`, `apps/atlas/help.md`.
- `sdk/system/packages/internal/registry.ts`: the `atlas-history` row.

---

### Task 1: DBF and SHP readers

**Files:**
- Create: `scripts/atlas/shp/dbf.ts`, `scripts/atlas/shp/shp.ts`, `scripts/atlas/shp/testing.ts`
- Test: `scripts/atlas/shp/dbf.test.ts`, `scripts/atlas/shp/shp.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // dbf.ts
  export type DbfType = "C" | "N" | "F" | "D" | "L";
  export interface DbfField { name: string; type: DbfType; length: number; decimals: number }
  /** C → trimmed string; N/F → number, or null when blank; D → YYYYMMDD number or null; L → boolean or null. */
  export type DbfValue = string | number | boolean | null;
  export type DbfEncoding = "latin1" | "utf-8" | "windows-1252";
  export interface DbfTable { readonly fields: readonly DbfField[]; readonly count: number; row(i: number): Readonly<Record<string, DbfValue>> }
  export function encodingFromCpg(cpg: string | null, what: string): DbfEncoding;
  export function readDbf(bytes: Uint8Array, opts: { encoding: DbfEncoding; what: string }): DbfTable;
  export function assertFields(t: DbfTable, need: readonly string[], what: string): void;
  // shp.ts
  export type ShapeType = 3 | 5;
  /** Each part is flat x,y pairs in the file's units; a null record has no parts. */
  export interface ShpRecord { readonly parts: readonly Float64Array[] }
  export interface ShpFile { type: ShapeType; bbox: [number, number, number, number]; records: ShpRecord[] }
  export function readShp(bytes: Uint8Array, opts: { accept: readonly ShapeType[]; what: string }): ShpFile;
  // testing.ts
  export function writeDbf(fields: readonly DbfField[], rows: readonly (readonly DbfValue[])[], encoding: DbfEncoding): Uint8Array;
  export function writeShp(type: ShapeType, records: readonly ShpRecord[]): Uint8Array;
  ```

- [ ] **Step 1: Write failing tests.**

  `dbf.test.ts`:
  - `round trips every field type`: `writeDbf` → `readDbf` gives back C, N, F, D, L values. Blank N gives `null`, and L `?` gives `null`.
  - `encodingFromCpg`:
    - `"UTF-8"` → `"utf-8"`;
    - `"ANSI 1252"` and `"1252"` → `"windows-1252"`;
    - `null` → `"latin1"`;
    - `"GB2312"` throws `/unsupported \.cpg/`.
  - Failures, each throwing with `what` in the message:
    - version byte ≠ 0x03;
    - header count × record length ≠ body length (`/record count/`);
    - a `*` deleted flag (`/deleted record 2/`);
    - `N` holding `"12a"` (`/not numeric/`);
    - type `M` (`/field type M/`).
  - `assertFields(t, ["InOpBy"], "rail")` on a table without it throws `/rail: missing field InOpBy/`.
  - `real headers`: the committed fixtures' headers read as follows (Task 3 commits them; until then, mark this test `test.todo`):

    | File | Records | Record bytes |
    |---|---|---|
    | canals | 155 | 175 |
    | CT Newberry | 140 | 761 |
    | railroads (CT clip) | the clip's count | 187 |

  `shp.test.ts`:
  - `reads PolyLine and Polygon parts`: `writeShp(3, …)` and `writeShp(5, …)` round trip.
  - `null record`: a type-0 record gives `parts: []`.
  - Failures: file code ≠ 9994; a type-1 file with `accept: [3]` (`/shape type 1/`); a record number out of order (`/record 3/`); a length running past the end (`/truncated/`).

- [ ] **Step 2: Run** `bun test scripts/atlas/shp`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement the readers.** DBF records sit at `headerLength + i × recordLength`. A trailing 0x1A is optional. Decode text with `TextDecoder(encoding)`, using `"latin1"` for Latin-1. SHP: big-endian record headers, little-endian contents. Ignore the `.shx`.
- [ ] **Step 4: Run** `bun test scripts/atlas/shp`. Expected: PASS, with the real-headers test still todo.
- [ ] **Step 5: Commit** `feat(atlas): strict DBF and SHP readers for TIGER and history sources`.

### Task 2: PRJ parser, Albers inverse, shapefile bundle

**Files:**
- Create: `scripts/atlas/shp/prj.ts`, `albers.ts`, `shapefile.ts`
- Test: `scripts/atlas/shp/prj.test.ts`, `albers.test.ts`, `shapefile.test.ts`

**Interfaces:**
- Consumes: Task 1's `readDbf`, `readShp`, `encodingFromCpg`, `ShapeType`.
- Produces:
  ```ts
  // prj.ts
  export interface GeographicCrs { kind: "geographic"; datum: "NAD83" | "WGS84" }
  export interface AlbersCrs { kind: "albers"; datum: "NAD83"; a: number; invF: number; lon0: number; lat0: number; lat1: number; lat2: number; x0: number; y0: number }
  export type Crs = GeographicCrs | AlbersCrs;
  export function parsePrj(text: string, what: string): Crs;
  // albers.ts
  export interface AlbersParams { a: number; e2: number; lon0: number; lat0: number; lat1: number; lat2: number; x0: number; y0: number }
  export function albersParams(c: AlbersCrs): AlbersParams;
  export function albersForward(p: AlbersParams, lon: number, lat: number): [number, number];
  export function albersInverse(p: AlbersParams, x: number, y: number): [number, number];
  /** Degrees lon/lat from file units: identity for geographic. */
  export function toLonLat(crs: Crs): (x: number, y: number) => [number, number];
  // shapefile.ts
  export interface Shapefile { crs: Crs; table: DbfTable; shapes: ShpRecord[]; type: ShapeType }
  export function readShapefile(files: { shp: Uint8Array; dbf: Uint8Array; prj: string; cpg: string | null }, opts: { accept: readonly ShapeType[]; what: string }): Shapefile;
  ```

- [ ] **Step 1: Write failing tests.**
  - `prj.test.ts`:
    - The three real strings parse. Copy them into the test from the fixture files.
      - Atack's PROJCS → `{ kind: "albers", lon0: -96, lat0: 37.5, lat1: 29.5, lat2: 45.5, x0: 0, y0: 0, a: 6378137, invF: 298.257222101 }`.
      - Newberry's NAD83 GEOGCS → `{ kind: "geographic", datum: "NAD83" }`.
      - NHPN's `GEOGCS["GCS_WGS_1984",…298.25722356…]` → `{ kind: "geographic", datum: "WGS84" }`.
    - These throw `/unsupported projection/`: a `Transverse_Mercator` PROJCS, a NAD27 GEOGCS, and an Albers whose UNIT is not `Meter`, 1.0.
  - `albers.test.ts`:
    - Snyder's worked example (USGS PP 1395, Clarke 1866: `a = 6378206.4`, `e2 = 0.00676866`, parallels 29.5/45.5, origin 23, meridian −96). `albersForward(p, -75, 35)` gives `[1885472.7, 1535925.0]` within 0.1 m.
    - `albersInverse` of that point round-trips within 1e-9°.
    - With Atack's parameters, `albersInverse(p, 0, 0)` = `[-96, 37.5]` within 1e-9.
    - The canals' Middlesex Canal first vertex `(1987307.1685219184, 834965.9510610458)` → `[-71.34407, 42.64019]` within 1e-5.
    - The inverse iteration stops when `|Δφ| < 1e-12`, and throws `/did not converge/` after 15 iterations. Test this with a NaN input.
  - `shapefile.test.ts`:
    - A shapefile whose DBF count ≠ SHP record count throws `/3 shapes, 4 rows/`.
    - The committed canals fixture reads 155 shapes of type 3, Albers.

- [ ] **Step 2: Run** `bun test scripts/atlas/shp`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `parsePrj`: tokenise the WKT into nested `[name, ...args]` and match by structure, not by exact string. Accept datum `D_North_American_1983` or `D_WGS_1984`, `PRIMEM["Greenwich",0]`, and `UNIT["Degree",0.0174532925199433]`. For Albers, require all six parameters.
  - Albers: Snyder's ellipsoidal formulas (14-3 to 14-21, 3-12), with φ from q by iteration (3-16).
- [ ] **Step 4: Run** `bun test scripts/atlas/shp`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): PRJ parser and Albers inverse for shapefile sources`.

### Task 3: Sources, mirror fetcher and CT fixture clips

**Files:**
- Create: `scripts/atlas/history/sources.ts`, `scripts/atlas/history/fetch.mjs`, `scripts/atlas/history/fetch-ct-fixture.mjs`, `test-fixtures/atlas-history/ct/` (the files listed below)
- Test: `scripts/atlas/history/sources.test.ts`

**Interfaces:**
- Consumes: Task 1's `writeDbf` and `writeShp`, and Task 2's `readShapefile`.
- Produces:
  ```ts
  export type HistorySourceId = "atack-rail" | "atack-canals" | "atack-steamboat" | "newberry-us" | "newberry-ct" | "gnis-hist" | "gnis-desc" | "nhpn-ds6" | "nber-roads1" | "nber-roads2" | "nber-roads3" | "nber-routelog";
  export interface HistorySourceSpec { id: HistorySourceId; url: string; bytes: number | null; member?: { name: string; offset: number; compressed: number; inflated: number } }
  export const HISTORY_SOURCES: readonly HistorySourceSpec[];
  export interface HistoryManifestEntry { id: HistorySourceId; path: string; url: string; bytes: number; sha256: string; fetched: string }
  /** The inflated member bytes from a ranged read that starts at its local header. */
  export function extractMember(ranged: Uint8Array, member: NonNullable<HistorySourceSpec["member"]>, what: string): Uint8Array;
  /** Throws when a body that should be a ZIP or CSV is HTML. */
  export function refuseHtml(head: Uint8Array, what: string): void;
  ```
- The mirror lives at `<root>/history/<id>/<file name>` plus `<root>/history/manifest.json`. `--mirror <root>` defaults to `~/Library/Caches/pc/tiger-sources`. The `/Volumes/<v>` mount check is reused from `scripts/atlas/tiger/sources.ts` `checkMirrorRoot`.

- [ ] **Step 1: Write failing tests** (`sources.test.ts`).
  - `HISTORY_SOURCES` has the 12 ids, the URLs and the bytes of the Sources table above, with `gnis-desc` at `bytes: null`.
  - Every URL is `https:`, and every `nber-*` URL starts `https://data.nber.org/transportation/HighwayData/`.
  - `extractMember` on a synthetic local header plus a deflated payload returns the payload. Wrong magic throws `/not a local file header/`, and a name mismatch throws `/expected NTAD1996_SHP_Final_NHPN_1995\.zip/`.
  - `refuseHtml` throws on `<H2> Prevent Bots`, on `<!DOCTYPE`, and on a body that starts with whitespace and then `<html`. It passes `PK\x03\x04` and `statenm,`.
- [ ] **Step 2: Run** `bun test scripts/atlas/history/sources.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `sources.ts`.**
- [ ] **Step 4: Run** the test again. Expected: PASS.
- [ ] **Step 5: Implement `fetch.mjs`.**
  - It is sequential: one source at a time, through `curlTo` from `scripts/atlas/tiger/archive.mjs` (no curl retries of its own; on a non-200 or HTML body it stops with the source named, never retrying NBER). `nhpn-ds6` uses `run("download", "curl", ["-sSL", "-A", USER_AGENT, "-r", "<offset>-<offset+compressed+4096>", …])`.
  - After fetching, it opens `newberry-us`'s `.shp`/`.dbf`/`.prj` with `readShapefile` (`accept: [5]`), asserts the fields `NAME`, `FIPS`, `START_DATE`, `END_DATE` and a geographic NAD83 CRS, and stops on any surprise. That way a mismatch fails here and not in Task 12.
  - It checks the bytes against the table where `bytes` is set, sniffs every body with `refuseHtml`, writes the sha256 into the manifest, and skips a file that is present and matches its manifest sha256.
  - It saves Newberry's `downloads/` page HTML as `newberry-us/download-page-<date>.html` for provenance.
  - Run it once: `bun scripts/atlas/history/fetch.mjs --mirror ~/Library/Caches/pc/tiger-sources`. Expected: 12 manifest entries.
- [ ] **Step 6: Implement `fetch-ct-fixture.mjs`** (reads the mirror and writes `test-fixtures/atlas-history/ct/`):
  - `canals.{shp,dbf,prj,cpg}`: the whole file, 283 KB uncompressed, unclipped;
  - `rail.{shp,dbf,prj,cpg}`: rows with `STATENAM = "Connecticut"`, rewritten with `writeDbf`/`writeShp`;
  - `steamboat.*`: rows whose bbox meets CT's Albers bbox, computed from the CT lon/lat box `[-73.73, 40.98, -71.78, 42.05]`;
  - `newberry.*`: the CT_AtlasHCB `CT_Historical_Counties` files as-is (140 rows: CT 124, MA 15, RI 1);
  - `gnis-hist.txt.gz`: the header plus the `STATE_ALPHA = CT` rows (1,196);
  - `gnis-desc.txt.gz`: the header plus the rows for those ids;
  - `nhpn.{shp,dbf,prj}` plus `nhpn-t01.dbf`: the links with `STFIPS = 9` and the matching `.shp` records;
  - `pr511.csv`: every CT record (state 9, 194 records) plus the five PA I-76 rows starting `6,1,760,4,42,10970`;
  - `routelog.csv`: the header plus the CT rows.

  Whole fixture directory ≤ 3 MB. Check with `du -sh test-fixtures/atlas-history/ct`.
- [ ] **Step 7:** Un-todo Task 1's real-headers test. **Run** `bun test scripts/atlas/shp scripts/atlas/history`. Expected: PASS.
- [ ] **Step 8: Commit** `feat(atlas): history source mirror and CT fixture clips`.

### Task 4: Atack, Newberry and GNIS layer readers

**Files:**
- Create: `scripts/atlas/history/atack.ts`, `newberry.ts`, `gnis.ts`, and `apps/atlas/history/format.ts` (types and constants only; Task 7 adds the codec to the same file)
- Test: one `*.test.ts` beside each reader

**Interfaces:**
- Consumes: Task 2's `Shapefile` and `toLonLat`.
- Produces, in `apps/atlas/history/format.ts`, the shared types (the builder imports them, as it imports `apps/atlas/tiger/`):
  ```ts
  export type HistoryLayer = "rail" | "canal" | "steamboat" | "county" | "interstate";
  export const HISTORY_LAYERS: readonly HistoryLayer[]; // that order = the layer byte 0..4
  export const NEVER = 9999; // "never drawn solid"
  export interface HistoryFeature { layer: HistoryLayer; from: number | null; until: number | null; building: number | null; line: [number, number][] } // µdeg ints, ≥ 2 points
  export interface FormerPlace { id: number; name: string; cls: string; state: string; county: string; lon: number; lat: number; desc: string | null }
  ```
- Produces, in the readers:
  ```ts
  export const OPEN_ENDED = 2100;
  export function railroads(s: Shapefile): HistoryFeature[];
  export function canals(s: Shapefile): HistoryFeature[];
  export function steamboatRivers(s: Shapefile): HistoryFeature[];
  export interface CountyResult { features: HistoryFeature[]; noJan1: number; versions: number }
  export function countyVersions(s: Shapefile): CountyResult;
  /** The first year whose 1 January is ≥ START (`yyyymmdd`). */
  export function firstJan1(start: number): number;
  export interface GnisResult { places: FormerPlace[]; rows: number; noCoords: number; described: number }
  export function formerPlaces(histText: string, descText: string | null): GnisResult;
  ```
- **Rules:**
  - Each feature is one part: a multi-part shape becomes one feature per part.
  - Polygon rings become closed lines.
  - Coordinates go through `toLonLat` and are rounded to integer µdeg.
  - A year outside `[1600, 2100]` throws, naming the layer and row.

- [ ] **Step 1: Write failing tests** (on the Task 3 fixtures).
  - `atack.test.ts`:
    - **canals:** 155 features. Middlesex Canal has `from` 1803 and `until` 1853. The rows with `CLOSED 2100` have `until: null`, and there are 29 of them.
    - **railroads (CT clip):** every `from` is in `[1830, 1916]`; `until` and `building` are null.
    - **steamboat:** Connecticut River's `from` and `until` equal its `START`/`END` (read the row in the test and assert the mapping, `END 2100 → null`).
    - `assertFields` failure: a canals table without `OPENED` throws `/canal: missing field OPENED/`.
  - `newberry.test.ts`:
    - `firstJan1(17850512)` = 1786 and `firstJan1(17990101)` = 1799.
    - Middlesex `09007` v1 (`17850512–17990508`) → `from: 1786, until: 1800`. v2 (`17990509–20001231`) → `from: 1800, until: null`.
    - `versions` = 140.
    - A synthetic version `17900301–17901201` counts in `noJan1` and gives no feature.
  - `gnis.test.ts`:
    - CT fixture: `rows` 1,196, `noCoords` 863, 333 places.
    - Feature 1923651 is `{ name: "American LIterary Scientific and Military Academy (historical)", cls: "School", county: "Middlesex", lon: -72.655649, lat: 41.5559319 }`.
    - `described` equals the number of fixture desc rows with a non-empty `description` or `history` (84 when clipped).
    - A header whose fields differ from the 2021 list throws `/gnis: header/`.
    - A BOM is stripped.
    - `desc` = description, then history, joined by `" "` when both are present.
- [ ] **Step 2: Run** `bun test scripts/atlas/history`. Expected: FAIL.
- [ ] **Step 3: Implement** the three modules.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): read Atack, Newberry and GNIS history layers`.

### Task 5: PR-511 opening years

**Files:**
- Create: `scripts/atlas/history/pr511.ts`
- Test: `scripts/atlas/history/pr511.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Pr511Segment { state: number; route: string; startHundredths: number; lengthHundredths: number; open: number | null; building: number | null; row: string }
  export interface Pr511Result { segments: Pr511Segment[]; malformed: { file: string; line: number; fields: number }[]; unparsedRoute: Pr511Segment[]; badDates: { row: string; field: number; value: string }[]; repeated: number }
  export interface MpostFix { state: number; route: string; when: { above?: number; atLeast?: number; stgp?: string } | null; shift: number }
  export const MPOST_FIXES: readonly MpostFix[];
  export function parsePr511(files: readonly { name: string; text: string }[]): Pr511Result;
  export function routeCode(rte: string): string | null; // "950"→"95", "035E"→"35E", "03SW"→null
  export const STGP_FIXES: Readonly<Record<string, string>>;
  export interface RouteLog { state: number; route: string; miles: number }
  export function parseRouteLog(text: string): RouteLog[];
  ```

- [ ] **Step 1: Write failing tests.**
  - Columns are `sh i rte seo st mpost seg check c stgp date1 … date9`, and `.` is blank.
  - On the full NBER files (read from the mirror; the test skips with a message when the mirror is absent):
    - 16,234 segments;
    - `malformed` lists 2 rows: one in roads2 with 1 field, one in roads3 with 14 fields;
    - 226 + 51 blank lines are skipped silently.
  - On the fixture:
    - CT has 194 segments, and `repeated` is 0 on the CT fixture (if it is not, the 194 in Task 6 becomes 194 − repeated).
    - The CT I-95 segment at `startHundredths: 0` has `open: 1958` (from `date2 = 1058`).
    - The CT I-95 segment at 78 has `open: 1958` (from `d_6 = 858`).
    - PA I-76 at 10970 has `open: 1940` (`d_6 = 1040`; "Pennsylvania Turnpike, Irwin–Carlisle, opened October 1, 1940" — Pennsylvania Turnpike Commission history).
  - `routeCode`: as in the signature comment.
  - A segment with `stgp "3A2"` has `open: null`. Its `building` is the year of `min(4→3, 5→43)` when present.
  - `STGP_FIXES` equals the six-entry table in ruling 8.
  - `parseRouteLog`: CT I-95 has 111.57 miles, and CT has 8 routes.
  - Sum check: the CT I-95 segment lengths add up to 11,157 hundredths.
  - On the full files: `badDates` has 3 entries, and `MPOST_FIXES` has 29 entries, the first `{ state: 27, route: "35E", when: null, shift: -8827 }`.
  - **Rebase:** a synthetic 3-digit route whose segments start at 500 and 600 is rebased to 0 and 100. CT I-395's first segment stays at 0.
  - **Repeated:** synthetic segments `[0, +1000]`, `[0, +1000]` (a later improvement) and `[1000, +500]` drop the second one, with `repeated` = 1.
- [ ] **Step 2: Run** `bun test scripts/atlas/history/pr511.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with a quote-aware CSV split. `open` and `building` follow ruling 8 literally.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): parse PR-511 Interstate opening years`.

### Task 6: NHPN v1995 and Interstates matched by milepost

**Files:**
- Create: `scripts/atlas/history/nhpn.ts`, `scripts/atlas/history/interstates.ts`
- Test: `nhpn.test.ts`, `interstates.test.ts`

**Interfaces:**
- Consumes: Task 2's `readShapefile` and `readDbf`, Task 5's `Pr511Segment` and `RouteLog`, Task 7's `HistoryFeature`.
- Produces:
  ```ts
  export interface NhpnLink { linkId: number; state: number; signs: string[]; miles: number; line: [number, number][] } // degrees
  export function nhpnLinks(shapes: Shapefile, t01: DbfTable): NhpnLink[];
  export type Unplaced = { segment: Pr511Segment; reason: "route code" | "no geometry" | "mileage" | "past end" };
  export interface InterstateResult { features: HistoryFeature[]; unplaced: Unplaced[]; routes: { state: number; route: string; pathMiles: number; logMiles: number; placed: boolean }[] }
  export const MILEAGE_TOLERANCE = 0.05;
  export function matchInterstates(links: readonly NhpnLink[], segments: readonly Pr511Segment[], log: readonly RouteLog[]): InterstateResult;
  ```
- **Algorithm:**
  1. **Select links.** For each (state, route), take the links whose `signs` include `I<route>` (any of `SIGN1..3`).
  2. **Chain** them by exact shared endpoints, rounded to 1e-6°. Each component becomes its longest simple path.
  3. **Orient.** Components are oriented and ordered south→north for odd routes and west→east for even routes; mileposts start at the south or west end, as checked on CT I-95, I-84 and I-91. Path miles are the geodesic length plus the straight gaps between components.
  4. **Check mileage.** If `|pathMiles / logMiles − 1| > MILEAGE_TOLERANCE`, every segment of the route is unplaced with `"mileage"`.
  5. **Place segments.** Otherwise a segment's `[start, start + length]` miles, scaled by `pathMiles / logMiles`, cut a sub-line from the path. Past the end means `"past end"`.
  6. **Years.** A feature carries `from = open ?? NEVER` and `building`, with `until: null`.

- [ ] **Step 1: Write failing tests** (CT fixture).
  - `nhpnLinks`:
    - a table without `LINKID` throws;
    - every CT link has `state` 9;
    - I-95 has 45 links summing to 111.03 MILES, and I-84 has 53 links summing to 95.84.
  - `matchInterstates`:
    - placed routes include I-84, I-91, I-95 and I-395;
    - I-291 and I-691 are unplaced with `"mileage"`;
    - placed segments plus unplaced segments = 194 (every CT segment accounted for once);
    - the I-95 feature for the segment at `startHundredths: 0` has `from: 1958` (the test cites the outside source: "Connecticut Turnpike, Greenwich–Killingly, opened 1958", Connecticut DOT history), and its first point is within 3 km of `(-73.660, 41.000)` (I-95 at the NY/CT line, Byram River);
    - a synthetic route with no NHPN links gives `"no geometry"`, and a segment past the path end gives `"past end"`.
- [ ] **Step 2: Run** `bun test scripts/atlas/history/nhpn.test.ts scripts/atlas/history/interstates.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** both modules.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): place PR-511 Interstate openings on NHPN v1995`.

### Task 7: `history.bin` (ATH1) and the year rule

**Files:**
- Create: `apps/atlas/history/format.ts`
- Test: `apps/atlas/history/format.test.ts`

**Interfaces:**
- Consumes: `ByteWriter`, `ByteReader`, `writeStreetHeader`, `readStreetHeader`, `readRange`, `inflateNamed` and `Deflate` from `apps/atlas/tiger/codec.ts`; `douglasPeucker` from `tiger/simplify.ts`; `promiseLru` from `tiger/promise-lru.ts`.
- Produces: added to Task 4's types in the same file
  ```ts
  export const HISTORY_MAGIC = "ATH1";
  export const HISTORY_FILE = "history.bin";
  export const HISTORY_LEVELS = [{ meters: 1000, q: 1000 }, { meters: 100, q: 200 }, { meters: 20, q: 50 }] as const;
  export const HISTORY_HEADER_BYTES = 40;
  export interface HistoryLines { layer: HistoryLayer; coords: Int32Array; starts: Uint32Array; from: Int16Array; until: Int16Array; building: Int16Array } // years, 0 = none
  export interface HistoryReader { inBox(box: [number, number, number, number], level: 0 | 1 | 2, layers: readonly HistoryLayer[]): Promise<HistoryLines[]>; cellsDecoded(): number }
  export function encodeHistory(features: Iterable<HistoryFeature>, deflate: Deflate): Uint8Array;
  export function openHistory(blob: Blob): Promise<HistoryReader>;
  export type HistoryState = "open" | "building" | null;
  export function historyState(from: number, until: number, building: number, year: number): HistoryState; // the Int16 form, 0 = none
  export interface HistoryPlan { level: 0 | 1 | 2; layers: HistoryLayer[]; placeDots: boolean; placeLabels: boolean }
  export const HISTORY_MINZOOM: Readonly<Record<HistoryLayer, number>>; // interstate 3, rail 4, canal 4, steamboat 4, county 5
  export function historyPlan(z: number, on: ReadonlySet<HistoryLayer | "places">): HistoryPlan;
  ```
- **Layout, little-endian:**
  - Byte 0: the 12-byte v3 header.
  - Byte 12: u32 features.
  - Bytes 16–27: three u32 q values, checked against `HISTORY_LEVELS`.
  - Bytes 28–39: u64 directory offset and u32 directory length.
  - From byte 40: cell blocks back to back, then the directory, each deflate-raw.
- **Directory:** uvarint cells, then per cell:
  - svarint Δcx and svarint Δcy (1° cells, as in `lines.ts`);
  - uvarint offset, uvarint length, uvarint features;
  - a u8 layer mask;
  - the extent (svarint west and south, uvarint width and height, in µdeg).
- **Cell block, per feature:**
  - u8 layer index;
  - uvarint `from`, `until` and `building`, each `0` for none, else `year − 1500`;
  - per level: uvarint point count, then svarint Δ in q units, from the cell's south-west corner.
- A feature is filed by its bbox centre. Both end points are kept at every level.
- **The year rule:**
  - `from` 0 means undated, so the feature is always open.
  - **open** when `from ≤ year` and (`until` = 0 or `year < until`);
  - **building** when it is not open, `building` ≠ 0, `building ≤ year < from`, and (`until` = 0 or `year < until`).
- **Plan by zoom:** level 0 below z6, level 1 at z6–9, level 2 from z10. Former place dots from z9, labels from z11. A layer draws only from its `HISTORY_MINZOOM` and when it is in `on`.

- [ ] **Step 1: Write failing tests.**
  - **Round trip:** three features (one undated, one canal 1828–1848, one Interstate `{ from: 1965, building: 1961 }`) round-trip through `encodeHistory` → `openHistory(new Blob([bytes])).inBox(world, 2, all)`. Points are exact at level 2 after the q50 cell-centre rule. `from`, `until` and `building` are exact.
  - **Long feature:** a long feature filed in a cell outside the box is still returned (extent rule).
  - **Layer mask:** a request for `["rail"]` decodes no cell whose mask lacks rail (`cellsDecoded()` stays 0).
  - `historyState` table:

    | Feature | Year | State |
    |---|---|---|
    | canal 1828–1848 | 1827 | null |
    | canal 1828–1848 | 1828 | open |
    | canal 1828–1848 | 1847 | open |
    | canal 1828–1848 | 1848 | null |
    | Interstate `{ 1965, building 1961 }` | 1960 | null |
    | Interstate `{ 1965, building 1961 }` | 1961 | building |
    | Interstate `{ 1965, building 1961 }` | 1965 | open |
    | `from: NEVER, building: 1990` | 2025 | building |
    | undated | 1790 | open |

  - `historyPlan` returns its layers in `HISTORY_LAYERS` order, filtered by `on` and by `HISTORY_MINZOOM` (draw order is the frame's business, Task 9). `(5, all)` → level 0, layers `["rail", "canal", "steamboat", "county", "interstate"]`, no dots. `(3, all)` → `["interstate"]`. `(9, all)` → level 1, `placeDots` true, `placeLabels` false. `(11, all)` → level 2 with labels.
  - **Header guards:** a wrong magic throws `/history\.bin: not ATH1/`, and a q mismatch throws.
- [ ] **Step 2: Run** `bun test apps/atlas/history/format.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `format.ts`. It is headless, with no `node:` imports.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): history.bin, a compact dated-line store`.

### Task 8: The history disc build tool, CT fixture disc and registry row

**Files:**
- Create: `scripts/atlas/build-history-disc.mjs`, `scripts/atlas/build-history-disc.test.ts`, `test-fixtures/atlas-history-ct.iso`, `test-fixtures/atlas-history-ct.iso.json`
- Modify: `sdk/system/packages/internal/registry.ts`, `apps/atlas/manifest.ts`

**Interfaces:**
- Consumes: Tasks 2–7.
- Produces:
  - **Disc layout.** `/meta.json`:
    ```json
    { "format": "history", "history": { "file": "history.bin", "places": "history/places.json.gz", "layers": ["rail", "canal", "steamboat", "county", "interstate"], "railYears": [1830, 1916], "interstateYears": [<min>, <max>] } }
    ```
    plus `/history.bin` and `/history/places.json.gz` (a gzip JSON array of `FormerPlace`).
  - **Report** (`<iso>.json`): `{ bytes, sha256, parts: { "history.bin", "places" }, counts: { rail, canal, steamboat, countyVersions, countyNoJan1, interstatePlaced, interstateUnplaced, places, placesNoCoords }, unplaced: [{ state, route, start, reason }], sources: HistoryManifestEntry[] }`.
  - **CLI:** `bun scripts/atlas/build-history-disc.mjs --fixture ct --out test-fixtures/atlas-history-ct.iso`, or `--mirror <root> --out <iso>` for the national build. The volume label is `Atlas History`.
  - **Registry:** `"atlas-history": { pkgId: "atlas-history", title: "Atlas History", isoName: "atlas-history.iso", channel: true, url: "https://pc-previews.eric-c6b.workers.dev/packages/atlas-history/1.iso", bytes: 0, sha256: "0…0", version: 1, volumeName: "Atlas History" }`.
  - The manifest gains `{ id: "atlas-history", optional: true }`.

- [ ] **Step 1: Write failing tests** (`build-history-disc.test.ts`; import the build's exported `buildHistoryDisc(opts)`).
  - **The fixture build:**
    - reads back through `scripts/atlas/tiger/iso-files.ts` `isoReader`;
    - `meta.json` has `format: "history"` and the `railYears` of the CT clip;
    - `counts.canal` = 155, `counts.countyVersions` = 140, `counts.places` = 333;
    - `unplaced` includes I-291 and I-691.
  - **Determinism:** building twice gives the same sha256.
  - **Bad source aborts:** a clip whose `.prj` is replaced with a Transverse Mercator string makes the build throw `/rail: unsupported projection/` and write no file.
  - The registry has `atlas-history` with `bytes: 0`, and `appPackages("atlas")` includes it.
  - `apps/atlas/catalog.test.ts` still passes. `atlas-history` is not an edition, so check that test's registry ↔ catalog direction ignores overlay ids, as it does `atlas-terrain`.
- [ ] **Step 2: Run** `bun test scripts/atlas/build-history-disc.test.ts apps/atlas/catalog.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `buildHistoryDisc`. Each source is read through its Task 4–6 reader, encoded with `encodeHistory` (`node:zlib` `deflateRawSync`), and written with `buildIso` from `scripts/lib/iso-builder.ts` (unchanged). Add the registry row and the manifest entry.
- [ ] **Step 4: Run** the tests. Expected: PASS. Build the fixture and commit both files. The ISO is expected to be ≤ 2 MB; record its sha256 in the report.
- [ ] **Step 5: Commit** `feat(atlas): build the history disc; CT fixture disc; atlas-history package row`.

### Task 9: History worker, source and drawing

**Files:**
- Create: `apps/atlas/history-worker.ts`, `apps/atlas/history-source.ts`, `apps/atlas/history-source.test.ts`, `apps/atlas/history-frame.ts`, `apps/atlas/history-frame.test.ts`
- Modify: `apps/atlas/data-source.ts`, `map-canvas.ts`, `map-frame.ts`, `map-inks.ts`, `layers.ts`, `context.ts`, `view.ts`, `panels/layers.ts`

**Interfaces:**
- Consumes: Task 7's `openHistory`, `historyPlan`, `historyState` and `HistoryLines`. From `street-draw.ts`: `simplifyChain`, `toleranceMicro` and `zoomFor`. From `street-source.ts`: `MAX_RESPAWNS`.
- Produces:
  - **Worker protocol:**
    - in `{ type: "open", history: Blob, places: Blob, debug? }`;
    - in `{ type: "view", seq, box: [w, s, e, n] (degrees), z, layers: HistoryLayer[], places: boolean }`;
    - out `{ type: "ready" }`;
    - out `{ type: "lines", seq, lines: HistoryLines[], places: { lon, lat, name }[] }` (typed arrays transferred);
    - out `{ type: "error", seq, message }`.

    The year is not in the protocol.
  - **Page side:**
    ```ts
    export interface HistoryView { lines: readonly HistoryLines[]; places: readonly { lon: number; lat: number; name: string }[] }
    export class HistorySource { signature: string; onLoad?: () => void; view: HistoryView; refresh(w: number, h: number, unproject: (sx: number, sy: number) => [number, number]): void; setLayers(on: ReadonlySet<HistoryLayer | "places">): void; dispose(): void }
    export function openHistorySource(files: { history: Blob; places: Blob }, spawn?: () => StreetWorkerLike, options?: StreetSourceOptions): Promise<HistorySource>;
    /** The frame filter: the lines of `v` drawn in `year`, by layer and state. Pure. */
    export function linesForYear(v: HistoryView, year: number): { layer: HistoryLayer; state: "open" | "building"; coords: Int32Array; starts: Uint32Array }[];
    ```
  - **The frame half, pure** (`history-frame.ts`), which the engine calls; no logic of this lives in `map-canvas.ts`:
    ```ts
    export interface HistoryFrameInput { view: HistoryView | null; year: number | null; on: ReadonlySet<HistoryLayer | "places">; project: (lon: number, lat: number) => [number, number]; z: number }
    export interface HistoryFrame { under: MapStep[]; over: MapStep[]; dots: MapStep[]; labels: { x: number; y: number; name: string }[]; hideBaseCounties: boolean }
    export function historyFrame(i: HistoryFrameInput): HistoryFrame;
    ```
    `year === null` (not By year) or `view === null` gives an empty frame with `hideBaseCounties: false`. `under` holds rail, canal, steamboat and county steps, in that order; `over` holds the Interstate steps (open, then building).
  - **Overlay.** `OVERLAY_SOURCES` gains `{ id: "atlas-history", overlay: true, label: "History", sub: "Atack · Newberry · GNIS · PR-511", region: "United States", provides: ["history"] }`. `openOverlaySource` reads `meta.format`: `"history"` → `openHistorySource`. `OverlaySrc` gains `history?: HistoryView`.
  - **Inks** (`MapInk` + `INKS`):

    | Ink | Colour | Width and dash |
    |---|---|---|
    | `rail` | `Color.foreground.withOpacity(0.75)` | 1.2 px |
    | `canal` | `Color.accent.withOpacity(0.7)` | 1.4 px, dashed `[4, 3]` |
    | `steamboat` | `Color.accent.withOpacity(0.45)` | 2.5 px |
    | `historyCounty` | `Color.foreground.withOpacity(0.35)` | 0.8 px |
    | `interstateHistory` | `Color.danger` | open 2.4 px solid, building dashed `[6, 4]` |
    | `formerPlace` | `Color.foreground.withOpacity(0.6)` | dot radius 2.5 |

  - **Layers.** `LayerValues` gains `rail`, `canals`, `steamboats`, `historicCounties`, `formerPlaces` and `interstatesByYear`, all booleans defaulting to `true` and saved with the others.
  - **Context.** `AtlasContext` gains `liveYear: Signal<number | null>`, a live override. The Layers panel's `YearCursor` sets it on `input` and clears it to `null` on `settle` and `reset`. The panel is built lazily and may be closed, so the settled `mapChoice.year` is always the fallback, and Undo, a peer or an opened trip are followed with no panel.
  - **Engine.** `AtlasEngine` gains `setHistoryYear(year: number | null)`. `view.ts` drives it from `computed(() => mapChoice.get().map === "year" ? (play.year.get() ?? liveYear.get() ?? mapChoice.get().year) : null)`.
- **Draw order:** the history lines draw after water and before roads, except `interstateHistory`, which draws after roads. While `historicCounties` draws, `d.counties` is skipped. Former place dots and labels follow the cities.

- [ ] **Step 1: Write failing tests** (`history-source.test.ts`, with a fake worker as in `street-source.test.ts`).
  - **Year changes post nothing:** after one answer, `linesForYear(view, 1850)` then `linesForYear(view, 1851)` make no new worker message (the fake worker's `posted` count is unchanged).
  - `linesForYear` keeps a 1828–1848 canal in 1847 and drops it in 1848. It returns an Interstate `{ 1965, b 1961 }` as `building` in 1962.
  - **Respawn:** the worker throws three times in a row → `MAX_RESPAWNS` respawns, then the source stops, `view` is empty, and one warning is logged.
  - `setLayers` with every layer off posts a view with `layers: []` and gets no lines.
  - `history-frame.test.ts`:
    - `historyFrame({ year: null, … })` is empty with `hideBaseCounties: false` (Review Focus 3: a modern map draws no history);
    - `year: 1850` with a rail line gives one `under` step in the `rail` ink;
    - with `historicCounties` on and a county line present, `hideBaseCounties` is true; with it off, false;
    - an Interstate building in 1962 gives an `over` step with `dash: [6, 4]`;
    - `z: 8` gives no dots; `z: 9` gives dots and no labels; `z: 11` gives labels.
- [ ] **Step 2: Run** `bun test apps/atlas/history-source.test.ts apps/atlas/history-frame.test.ts apps/atlas/layers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the worker (mirroring `street-worker.ts`'s structure: a cell LRU, simplified lines per (cell, zoom) LRU, supersede by `seq`), the source, the overlay branch, the inks, the switches and the engine wiring.
  - The Layers panel's six Show rows use the new inks as swatches.
  - Each row is dimmed with a reason. When the history overlay is off: `Turn on History in Overlays to see this.` When it is on and the map is not By year: `History layers show on a year's map.`
- [ ] **Step 4: Run** `bun test apps/atlas/history-source.test.ts apps/atlas/history-frame.test.ts apps/atlas/layers.test.ts apps/atlas/map-frame.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): draw the history layers by the timeline's year`.

### Task 10: Former places in Find

**Files:**
- Modify: `apps/atlas/search-index.ts`, `find-model.ts`, `route-worker.ts`, `route-client.ts`, `data-source.ts`
- Test: `apps/atlas/search-index.test.ts`, `find-model.test.ts`

**Interfaces:**
- Consumes: Task 4's `FormerPlace`, and the disc's `history/places.json.gz`.
- Produces:
  - `HitKind` gains `"former"`, and `GROUP_TITLES.former = "Former places"`.
  - `SearchSource` gains `former?: readonly FormerPlace[]`.
  - A hit's detail is `"<cls> · <state> · <county> County"`, plus `" — <desc>"` truncated to 80 characters when present. The hit id is `former:<id>`.
  - `RouteClient.setHistoryPlaces(places: Blob | null)` posts `{ type: "history", places }`. The route worker indexes them once, separately from each edition, and Find merges them after Highways.
  - `data-source.ts` calls it when the history overlay attaches, and with `null` when it detaches.

- [ ] **Step 1: Write failing tests.**
  - `buildSearchIndex({ …, former: [place1923651] })` searched for `"literary"` returns a `former` group whose first hit has label `"American LIterary Scientific and Military Academy (historical)"` and detail starting `"School · CT · Middlesex County"`.
  - `findRows` puts the `Former places` header after `Highways`.
  - With `former` absent, there is no group.
- [ ] **Step 2: Run** `bun test apps/atlas/search-index.test.ts apps/atlas/find-model.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(atlas): Find searches former places from the history disc`.

### Task 11: Copy: the card before 1980, the legend, Help

**Files:**
- Modify: `apps/atlas/timeline.ts`, `apps/atlas/panels/layers.ts`, `apps/atlas/help.md`
- Test: `apps/atlas/timeline.test.ts`, `apps/atlas/catalog.test.ts`

**Interfaces:**
- Consumes: `editionCard`.
- Produces: `EditionCard` gains `overlays: string | null`.

- [ ] **Step 1: Write failing tests.**
  - `editionCard({ map: "year", year: 1850 }, status)`:
    - with `atlas-history` current → `overlays: "History shows railroads, canals, rivers, county lines and Interstates as they were in 1850."`;
    - with it missing → `overlays: "Install History in Overlays to see railroads, canals and county lines for 1850."`;
    - for a year ≥ the first edition, `overlays` is `null`.
  - Help test, extending `catalog.test.ts`: `help.md` contains a "History layers" section naming each layer's source and years verbatim:

    | Layer | Help line |
    |---|---|
    | Railroads | `Railroads 1830–1916 (Atack)` |
    | Canals | `Canals, with the years each opened and closed` |
    | Steamboat rivers | `Steamboat rivers, with the years each was navigated` |
    | Historic counties | `County lines in force on 1 January of the year (Newberry Atlas of Historical County Boundaries)` |
    | Former places | `Places that no longer exist (no dates)` |
    | Interstates by year | `Interstates as they opened, from FHWA PR-511 (to <max year>)` |

    The section also carries the line `Some Interstate segments could not be placed on the map and are left out.`
- [ ] **Step 2: Run** `bun test apps/atlas/timeline.test.ts apps/atlas/catalog.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the card line (shown under the card's heading), the Help section and the legend rows. `<max year>` comes from the fixture build's `interstateYears` and is updated after the national build.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `docs(atlas): history layers on the card and in Help`.

### Task 12: National build and measurements (local, not published)

**Files:**
- Modify: `apps/atlas/help.md` (the Interstate max year), and this plan's "Results" section (append)

**Interfaces:**
- Consumes: Task 3's `fetch.mjs` and mirror, Task 8's `build-history-disc.mjs` CLI and report fields, Task 9's `yore.atlas.historyDebug` lines, and `scripts/e2e/atlas-street-shot.ts` `installEdition`.
- Produces: the national `$TMPDIR/atlas-history.iso` plus its report (not committed), and the Results numbers.

- [ ] **Step 1: Build.** `bun scripts/atlas/history/fetch.mjs`, if Task 3's run is stale, then `bun scripts/atlas/build-history-disc.mjs --mirror ~/Library/Caches/pc/tiger-sources --out $TMPDIR/atlas-history.iso`. Expected: exit 0, with the report written.
- [ ] **Step 2: Check the report.**
  - **Sizes:** the ISO is ≤ 600 MB (spec estimate 0.2–0.6 GB).
  - **Counts:** `counts.rail` ≥ 76,849 (one feature per part), `counts.places` = 129,648 and `placesNoCoords` = 39,025.
  - **Placement:** `interstatePlaced / (placed + unplaced)` is printed. If it is below 0.8, stop and report the top unplaced reasons before going on (a sign the orientation rule is wrong for some states).
- [ ] **Step 3: Measure memory.** Bun's peak RSS (`/usr/bin/time -l`) is recorded. A peak over 4,000 MB is reported as "does not fit the lima runner".
- [ ] **Step 4: Measure perf** in the browser with the national disc installed through `installEdition`:
  - turn on `yore.atlas.perfDebug` and `yore.atlas.historyDebug`;
  - at national zoom with every layer on, drag the cursor 1790 → 1980 for 10 s;
  - read draw p95 (target < 33 ms) and the count of history worker messages during the drag (target 0 after the first view).
  - Record the environment (renderer, cores, dpr). If p95 misses, the lever is a coarser level 0 (`meters: 2000`). Change `HISTORY_LEVELS` only with a new measurement.
- [ ] **Step 5: Commit** `docs(atlas): history disc national build measured`, with the Results paragraph listing size, counts, RSS, p95 and unplaced totals.

### Task 13: agent-browser verification on both renderers

**Files:** none. Screenshots go to the scratchpad and are attached to the PR with `gh pr create --attach`.

**Interfaces:**
- Consumes: `test-fixtures/atlas-history-ct.iso` (Task 8); `installEdition`, `openAtlas`, `setView` and `scaleForZoom` from `scripts/e2e/atlas-street-shot.ts`; the Show rows, card line and Find group from Tasks 9–11.
- Produces: DOM and Skia screenshots, plus the before/after pair against `main`.

- [ ] **Step 1: Set up.** Start `bun run dev -- --port <free port>`. Open `http://localhost:<port>/?user=Eric&saver=0&welcome=0` in one agent-browser session. Through `eval`, use `scripts/e2e/atlas-street-shot.ts`:
  - `installEdition({ fixture: '/test-fixtures/atlas-history-ct.iso', edition: 'atlas-history' })`;
  - `openAtlas({ year: 1850 })`;
  - `setView({ lon: -72.66, lat: 41.55, scale: scaleForZoom(9) })`.
- [ ] **Step 2: Enumerate and check each item on the screenshot (DOM renderer):**
  1. Layers › Overlays shows "History", checked.
  2. Six Show rows have swatches and are not dimmed.
  3. The card reads "No road map before 1992", with the 1850 overlays line.
  4. CT railroads open by 1850 are drawn (dark lines).
  5. The Farmington Canal is absent in 1850, after its 1848 closing.
  6. The Connecticut River steamboat line is present.
  7. Middlesex County's 1800 boundary is present.
  8. Former place dots are present.
  9. There are no Interstates.

  Then move to 1962 with keyboard End/PageUp and the arrow keys. Expected: CT I-95 is drawn red; the 1850 railroads that closed are gone, or still present if open. Switch to Built-in. Expected: no history line, and the six rows are dimmed with `History layers show on a year's map.`
- [ ] **Step 3: Check Find.** Typing `literary` lists "Former places" with the academy, and Enter flies to it.
- [ ] **Step 4: Repeat Steps 1–3 with `?renderer=skia`.** Launch with `--args "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader"`, drive by coordinates and CDP keys, and read the same items off the screenshot.
- [ ] **Step 5: Before/after.** Take a Layers screenshot at 2006 against `main` (`git worktree add /tmp/pc-ref origin/main` on a second port). Expected: the only differences are the new History overlay row and the six Show rows.
- [ ] **Step 6: Close** the agent-browser session and stop the dev server by its PID.

---

## Publishing (not a task)

Uploading `atlas-history.iso` to R2 and writing `latest.json` waits for the owner's go-ahead at the time [O]. When it is given:
1. Upload with `rclone copyto … --no-check-dest` (a first publish of a new package id).
2. Write `latest.json` (`{ version: 1, image: { url, bytes, sha256 } }`) with wrangler `--remote`.
3. Check the URL with `curl -I`.

No workflow is added in this phase.

## Results

(Task 12 appends its measured numbers here.)

**Task 12, national build (2026-11-20, local, not published).** `bun scripts/atlas/build-history-disc.mjs --mirror /Volumes/mediaz/Data/GIS/history-sources --out /Volumes/mediaz/Data/GIS/atlas-builds/history/atlas-history.iso`. Measured on an M1 Pro (10 cores) with Bun 1.4.2.

- **Disc:** 18,743,296 bytes (18.7 MB), sha256 `ce661a89710c1c2e156fb20d517dd20289b874386f95a6e9c15322549c93d154`, the same bytes Task 8 built. Parts: history.bin 15,234,654 bytes and places 3,058,958.
- **Wall time:** 18 s.
- **Memory:** peak RSS 1,717 MB is **macOS** max RSS (`/usr/bin/time -l`), with a peak footprint of 1,347 MB. That is under the 4,000 MB bar. A Linux container `anon` figure was not taken: Docker Desktop wedged on a NAS bind mount.
- **Years:** `railYears` 1830–1916 and `interstateYears` 1936–1993. Help's Interstate line now reads "(1936–1993)".
- **Counts:**
  - rail 84,609 lines (111 degenerate parts), canal 155 (154 on the disc; one 1847 canal opened and closed in the same year), steamboat 255;
  - county versions 17,727 (1,946 span no 1 January), drawn as 37,521 lines;
  - former places 129,648 (39,025 rows without coordinates).
- **Interstates:** 14,624 of 16,198 PR-511 segments placed (90.3%), 93.84% of miles placed with a year (41,412 of 44,132). The 1,574 unplaced segments, by reason:
  - mileage 1,109 (1,851 mi);
  - ring 172 (319 mi);
  - no geometry 146 (105 mi);
  - past end 142 (364 mi);
  - route code 5 (2 mi).
- **Scrub:** agent-browser, DOM renderer, headless Chromium (WebGL: ANGLE Metal, Apple M1 Pro), dpr 1, 1440×900 viewport. Every layer was on, at By year. `liveYear` was stepped 1790→1980 once per animation frame over 10 s (189 year changes). No history-worker `view` message was posted during any scrub. The counter is checked positive: a zoom after each scrub counted 1. The table gives page-side frame rebuild p95 (`[atlas-perf]` main) per year change, with the fused filter, in the default window (map about 750 px wide).

  | View | Main p95 (before) | Worker paint p95 | Ask→painted p95 |
  |---|---|---|---|
  | National, z4 | 19.8 ms (22.0) | 47 ms | 124 ms |
  | Northeast, z6 | 12.8 ms (13.0) | 29 ms | 48 ms |
  | Northeast, z7 | 6.4 ms (7.2) | 21 ms | 30 ms |
  | Northeast, z8 | 4.4 ms (5.2) | 16 ms | 23 ms |

  - **Larger window:** the Atlas window at 1400×840 (map 1107×757). The table compares every layer on against a control.

    | View | Layers | Main p95 | Paint p95 | Ask→painted p95 |
    |---|---|---|---|---|
    | National, z4 | all on | 19.7 ms | 45.6 ms | 113 ms |
    | National, z4 | all six history layers off (floor) | 2.2 ms | 8.1 ms | 11.5 ms |
    | National, z4 | Railroads off only | 3.5 ms | 12.1 ms | 17.3 ms |
    | Northeast, z6 | all on | 20.1 ms | 39.6 ms | 89 ms |
    | Northeast, z6 | Railroads off only | 4.9 ms | 14.8 ms | 22.4 ms |

  - **The fused filter:** `history-frame.ts` now filters by year as it projects, with no copy. A Bun bench over the real worker drawer and frame builder gives national z4 22.1 → 19.5 ms, and New York z9 and z11 (former places drawn) 2.4 and 0.8 ms. Pre-sized arrays (Bun: 16.9 ms) were reverted: Chrome makes them holey, `post` went from 0.9 to 2.2 ms, and main p95 rose to 29.9 ms.
  - **Not met: railroads at national and regional zoom.** Paint at national z4 is 46 ms p95, and the map trails the thumb by about 115 ms. At NE z6 in the larger window the page-side rebuild is 20 ms p95, over 16 ms. Switching off Railroads alone brings both back near the floor, so the Atack railroad lines are the cost. They are 84,609 lines of about 2 points each at level 0, and 41,031 lines of about 2.2 points in the Northeast at level 1.
    - The likely lever is chaining the Atack segments that share an end and both years into longer lines at build time. That changes the disc and was not done here.
- **Former places sent to the page:** each Find `index` answer carries all 129,648 entries, 18.4 MB as JSON and 7.9 M characters of text. That is a ~100 ms main-thread task each time it lands, once per edition switch.
  - Find's search runs on the page over those entries. Chrome, median of 5: "l" 66 ms, "li" 568 ms, "lit" 861 ms, "literary" 19 ms, "mill" 116 ms. The cost is `fuzzyMatch`'s per-label search on nearly every label for a short query. Moving Find's former-places search into the route worker, which already holds the list, is left as a follow-up.
  - Directions stop suggestions ranked them too and then discarded them. With the disc installed, a short query filled `search()`'s room of 1,000 before the pins, so a matching pushpin was not offered. Fixed: `candidates` no longer ranks former places (test added). It now takes 0.4 ms in Chrome.

### Results: the two national follow-ups (2026-11-20)

Environment as above: agent-browser, DOM renderer, headless Chromium, dpr 1, Atlas window 1400×840 (map 1107×757), M1 Pro, Vite dev server. Before and after were measured in one session; the "before" disc is the Task 12 build (`ce661a89…`), rebuilt bit for bit from a local copy of the mirror.

- **Railroads.** Three changes, each measured:
  1. *At build* (`scripts/atlas/history/chain.ts`): Atack pieces are joined where exactly two pieces (of any year) end at one point and both have the same years, within one 1° cell. National railroads: 84,609 pieces → 35,860 lines; level-0 points 187,597 → 97,604. Disc 17,825,792 bytes, sha256 `cae9d7db8e8dc87e9613c11f7ee5c6a6db286376f83776699c0460e476eee353`. CT fixture 589,824 bytes, sha256 `0040e5511e3d341a203cbe35b26998a84660ec7b2258eaeebca546f2ea5dab32` (rail 376 → 231 lines, canal 154 → 139).
  2. *In the worker, per (cell, zoom)* (`joinLines`): lines that meet end to end with the same years are drawn as one, junctions included. It runs after simplifying, so no point moves.
  3. *In the worker, railroads only* (`dropSubPixel`): a railroad line that fits inside 1/√2 of a pixel at the zoom is left out (the view's zoom is rounded, so that is under one pixel on screen). National z4: 6,025 of 15,536 railroad lines. At the top of a zoom's scale range (z4.45 and z6.45, the West in 1900), 563 and 266 of 835,380 map pixels differ with and without it.

  National z4 lines in view (the bench box): 99,647 → 16,979. Screenshots against the Task 12 revision at z4 1850/1900, NE z6 1880 and CT z9 1870 show the same network.

  | View | Disc / worker | Main p95 | Paint p95 | Latency p95 |
  |---|---|---|---|---|
  | National z4 | before | 18.7 ms | 40.8 ms | 123 ms |
  | National z4 | chained | 8.1 | 24.6 | 66 |
  | National z4 | + joinLines | 4.5–4.6 | 23.1–23.5 | 53–54 |
  | National z4 | + dropSubPixel (1/√2 px) | 3.5–3.8 | 17.8–19.2 | 37–40 |
  | National z4 | Railroads off (floor) | 2.1 | 11.1 | 15 |
  | NE z6 | before | 19.9 | 38.5 | 116 |
  | NE z6 | chained | 11.3 | 30.0 | 81 |
  | NE z6 | + joinLines | 6.9–7.0 | 27.1–29.7 | 68–74 |
  | NE z6 | + dropSubPixel (1/√2 px) | 6.5–6.7 | 24.5–24.7 | 55–60 |
  | NE z6 | Railroads off (floor) | 3.8 | 14.8 | 29 |

  Ranges are three 10 s runs in one session; single rows are one run (the same disc gave 45.6 ms paint in Task 12 and 40.8 ms here, so a single run is about ±5 ms). NE z6's page-side rebuild is under 16 ms. National paint is 18–19 ms p95, still over 16 ms. A national z4 paint is about 6–10 ms of base map (`rings`) and 11–25 ms of lines; the floor with Railroads off is 11 ms, so history has about 5 ms left within 16 ms. More line reduction gains little (1 px simplification: −5% points); the next lever is in the painter, which rebuilds every path on each year change.
- **Find.** The route worker keeps the former places and answers each query (`searchFormer`, the first 50 hits and the count, in a latest-wins lane); the index answer no longer carries them. With History on: index answer 18,862,189 → 450,279 JSON characters, 101–127 ms (a long task each) → 2 ms, no long task. A keystroke, Chrome, median of 5: before, the page's search took "l" 67, "li" 572, "lit" 867, "literary" 22, "mill" 119 ms. After, worker round trip "l" 6, "li" 21, "lit" 22, "literary" 26, "mill" 18 ms, then 0.3–0.9 ms on the page, with no long task. Rows, marks and counts match ranking every place (tested).
