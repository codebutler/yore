# Atlas: Complete the Years, Phases 0–1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Atlas a year timeline in Layers, driven by one edition catalog that names missing years honestly, then fill it with four new routable TIGER/Line editions: 1999, 2002, 2003 and 2005 SE. Build each locally and stop before publishing.

**Architecture:** Phase 0 turns `apps/atlas/catalog.ts` into the single source of truth for road editions and missing years. Atlas state becomes `{ map, year }`, and the edition in effect is derived from it. Any year without an installed edition shows a road-less map (`"none"`) instead of modern highways. The Layers panel gets a `Segmented` control, a `Slider` with generic closed-value marks and a piecewise scale (shared geometry, painted by both renderers), and a card that is the only place to install. Play steps the year through installed routable editions. Phase 1 refactors the strict RT reader into layout families. It adds the four releases from their own data dictionaries, mirrors their archives from the UChicago R2 copy onto the NAS with Census as a sampled sha256 oracle, and builds statewide CT discs, checked by the router oracle. None of this may change an existing disc's bytes.

**Tech Stack:** TypeScript on the `sdk/gui` toolkit (DOM and Skia renderers), `bun test`, and the existing Atlas worker/client split. Builds use Bun with tippecanoe (pinned by `scripts/atlas/tippecanoe.ref`), xorriso, unzip and curl. CI is GitHub Actions `workflow_dispatch` on the self-hosted lima runner.

**Spec:** `docs/superpowers/specs/2026-11-18-atlas-complete-the-years-design.md`. Its section "Decisions on the open questions (2026-11-18)" is binding. This plan implements Roadmap phases 0 and 1. Context comes from the Atlas design (`docs/superpowers/specs/2026-11-11-atlas-directions-design.md`), the TIGER plan (`docs/superpowers/plans/2026-11-12-atlas-tiger.md`, rulings 1–9 still binding), the Trips plan (`docs/superpowers/plans/2026-11-13-atlas-trips.md`) and the research note `.superpowers/data-sources-historic.md`. Every task brief carries `.superpowers/sdd/2026-11-12-atlas-tiger/common.md`.

## Global Constraints

- **One year control.** The Layers timeline is the only place a year is chosen, and the edition card is the only Atlas control that installs an edition. Add/Remove Programs is unchanged.
- **Modern roads never draw under a year (controller ruling, supersedes the first draft).** The map shows the **latest installed, current and published edition whose year ≤ cursor** (`shownEdition`). It may be older than the edition in effect, and never newer. When there is none, the map shows no roads (`"none"`). It never falls back to the built-in highways or the user's edition under a year. An unpublished catalog edition never takes effect: the edition in effect skips rows whose package is unpublished. A stale disc is skipped, because mounting it would open Setup. When the map shows an older edition than the one in effect, the note reads `Planned on the <A> map — shown on the <B> map.`, and the card offers Install or Update for the edition in effect. Detailed is not a year: Detailed when not installed still shows the built-in highways.
- **The edition in effect** is the latest catalog edition whose `year ≤ cursor`, whether installed or not. With none, the card reads `No road map before <first catalog year>`.
- **Stored state** is `{ map: "base" | "detailed" | "year", year: <integer 1790–2025> }`. The pref is `yore.atlas.map`, holding JSON. The legacy `yore.atlas.edition` is read once as a fallback and never written.
- **Trip files stay `version: 1`.** A written trip keeps `edition` (the edition in effect, or `"base"` when none is in effect) beside `map`, `year` and `mapEdition` (the `edition` this Atlas wrote). An older Atlas that rewrites only `edition` is detected by `edition !== mapEdition`, and then `edition` wins.
- **Road editions switch only when the cursor settles** (the Slider's `onChangeEvent`). The card and the big year label follow `onInput` live.
- **Copy, exact.** The cursor on a year with no edition and no note reads `<year> — no edition that year; showing the <label>`. Directions on a road-less map read `No road map for <year>.`, or `The <label> is not installed. Install it from Layers to get directions.` A card for an unpublished channel row (state `missing`, `bytes` 0) reads `Not published yet` and shows no Install. `MISSING_EDITIONS` reasons are copied verbatim into Help.
- **Toolkit work is generic.** `Slider.marks`/`scale` know nothing of years or Atlas. Both renderers draw marks from one shared geometry module. No Atlas-drawn canvas stands in for the control.
- **`scripts/lib/iso-builder.ts` is not changed** in either phase. Task 9 removes it from the Omnia and Atlas Terrain push triggers (the owner approved this).
- **Existing discs must not change.** After every reader or build change, the statewide CT 1992, 2000 and 2006 builds reproduce the pins taken in Task 10 (sha256, part sizes and counts), and `test-fixtures/atlas-1992-ct.iso` is reproduced byte-for-byte.
- **A release whose data dictionary has not been read does not build.** `layouts.ts` has no entry for it, and lookup throws. No column number is written from a record length or from another release's dictionary.
- **Sources.** UChicago R2 is read first, at no more than 4 requests in parallel. A 17-byte throttle body is retried. An HTML body where a ZIP was expected fails the fetch. Census is the oracle: a sequential sample of 10 files per year, compared by sha256, with backoff between requests. Any mismatch stops that year until a human looks. Paths for the new years come only from listings.
- **Mirror location** for the new years is `/Volumes/mediaz/Data/GIS/tiger-sources`, passed as `--mirror`. A mirror root under `/Volumes/<v>/` is refused when `/Volumes/<v>` is not a mounted volume.
- **Publishing.** The vintage workflow stays `workflow_dispatch`-only, and `publish` defaults to false. No disc is uploaded without the owner's go-ahead at the time, edition by edition. The first publish subset is the fixed-width years plus the census years.
- **Debug:** a new flag, `localStorage["yore.atlas.timelineDebug"]="1"`, logs `[atlas-timeline]` lines for each settle (cursor, edition in effect, shown edition), install, Play step and edition release. The existing `yore.atlas.routeDebug` covers routing.
- **Environment:** run targeted tests only (`bun test <paths>`). Before each commit run `bun run lint` and `bun run format:check`, and run `bun run typecheck` before each task's final commit. Stage files by explicit path. End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use at most one agent-browser session and close it afterwards. Open URLs with `?user=X&saver=0&welcome=0`. Do not commit `blog/feed.xml` or `apps/help/sdk-index.json`.

### Rulings this plan makes (for the owner to confirm)

1. **(Amended by the controller.) Opening a trip whose edition is not installed shows the latest installed edition at or before its year, and no roads only when there is none.** This supersedes the Trips plan's Review Focus 1, which fell back to the user's edition or the built-in map. The year stays the trip's. The note reads `Planned on the <year> map — that disc is not installed here.`, and stops still resolve on the built-in places. Cost: a shared 1992 trip on a fresh desktop opens on an empty map until 1992 is installed.
2. **The road-less map (`"none"`)** draws land, water and state lines, with no roads, cities or towns. Find still searches the built-in places, because it is navigation. Directions never plan. Cost: a pre-1992 map is bare in phase 0, since there are no overlays until phase 2.
3. **The axis is piecewise-linear.** One segment runs 1790–1980 with share **0.20**, not "about 25%". After it, one equal-share segment per gap between consecutive slot years (1980, every year with an edition or missing note, and 2025). Years with no slot (1993) are interpolated inside their gap, so they take no slot but stay reachable by keyboard and drag. Share 0.20 keeps the full planned catalog (33 slot years) at 6.35 px per slot on the 254 px track of the 290 px column. At 0.25 it would be 5.95 px.
4. **Tick labels are separate marks** with `tone: "none"` at 1790, 1850, 1900, 1950, 1980, 1990, 2000, 2010 and 2020. Edition ticks carry no label. A renderer skips any label that would come within 4 px of the previously drawn one. The cursor year is printed above in heading type.
5. **Page keys step between marks whose `pageStop` is true** (default true). Atlas sets `pageStop: false` on hatched and label marks, so PageUp/PageDown move between editions.
6. **Play is a view, not an edit.** It steps the cursor through installed, current, routable editions of the shown edition's detail, in year order, and re-routes each. When it stops, the cursor returns to the year it started from, and nothing is written to the trip. The Changes list and ribbon fades wait for the Time project's matcher, which is out of scope. No Itinerary scrubber exists to remove (grep found none).
7. **The route worker holds one disc edition at a time** (plus the built-in). When the shown edition changes, the previous one is released (`RouteClient.releaseEdition`). This applies everywhere, not only to Play.
8. **No realignment note** is added to any edition until the Time project measures realignment. The spec's 2002–2006 note is [U]. The 1992 note is `Hawaii is drawn as filed and may sit a little off.`
9. **Phase 0 shows only built and missing years.** 1999, 2002, 2003 and 2005 SE get no mark until Phase 1 adds their rows. They are not "missing". The reasons for 1995, 1997, 1998 and 2004 do not promise NHPN roads. The NHPN phase edits them.
10. **Phase 1's catalog rows wait for publishing (amended).** An unpublished edition never takes effect, so a cursor on 2002–2005 keeps showing the 2000 Edition until those discs are published; their ticks are hollow and their card slot reads `Not published yet`. The PR can therefore merge before publishing.
11. **The existing years keep their constructed archive paths** (`ARCHIVES` for 1992, 2000 and 2006), so their builds and manifests stay byte-identical. Only the new years use listing-derived paths.
12. **`Atlas.edition()` (Wren) can now answer `"none"`.** No new Wren members are added in these phases.
13. **The NAS mirror root is `/Volumes/mediaz/Data/GIS/tiger-sources`**, beside the existing `Data/GIS/TIGER2007FE` and `TIGER2009`. The spec names only the volume. The 1992/2000/2006 mirror stays in `~/Library/Caches/pc/tiger-sources`.
14. **Trips gain a `mapEdition` key** so that an older Atlas's `edition` rewrite can be detected. `version` stays 1.
15. **(Amended.) A stale installed disc is skipped**: the map shows the latest current installed edition at or before the year, with Update in the card (a stale disc would open the Setup wizard on mount).
16. **Every DOM slider gains a wrapper element** (`element` wrapper, `controlElement` input), so marks can be added later without re-realizing. Task 5 proves existing sliders are pixel-identical. Otherwise it falls back to `Timeline`.
17. **The vintage workflow's `source` defaults to `uchicago`, and `year: all` means all seven years**, run one at a time.
18. **One trip edit per settle, with a constant label.** A year change is labelled `Year`, not `Year → 1993`, so a held arrow key or a run of presses within `DOCUMENT_STEP_MS` merges into one Undo step. A map-kind change is labelled `Map`.
19. **Two PRs.** Tasks 1–9 (phase 0) are one PR that merges on its own. Tasks 10–18 (phase 1) are the second, which waits on ruling 10.

## Review Focus

1. **A trip edited by an older Atlas.** A trip has `{ map: "year", year: 2006, mapEdition: "atlas-2006" }`, and an older Atlas rewrote `edition` to `"atlas-1992"`. It must open on 1992, never 2006, and its next write must make all four keys agree. Test in Task 2.
2. **The cursor on the timeline's edges and holes:** 1790, 1993 (no slot), 1990 (missing year before the first edition), 2005 (missing note, no edition in phase 0) and 2025. Each card reads correctly, the map shows no roads before 1992, and a drag can land on 1993. Tests in Tasks 6 and 7.
3. **A slider with marks or a scale on the DOM renderer, where the native range executes keys and pointer.** Arrow keys move one year, never one position unit. The thumb sits on the snapped year after a drag. Existing unmarked sliders are pixel-identical. Tests in Tasks 4 and 5.
4. **Play while the user acts.** If the user drags the cursor, edits a stop, closes the window or switches to Built-in during a step, Play stops at once. The cursor returns to where Play started, with no trip write and no second edition held in the worker. Test in Task 8.
5. **A source mirror that lies.** UChicago serves a 17-byte throttle body, an HTML challenge page with HTTP 200, or a listing of exactly 1,000 entries, or a Census sample differs. Each fails loudly or retries, and none is recorded as a good file. A mirror root on an unmounted `/Volumes/mediaz` is refused before anything is written. Tests in Task 11.

---

## File map

**Phase 0 — new:**
- `apps/atlas/catalog.ts` (+ `.test.ts`): `EditionSpec`, `BASE_MAPS`, `EDITIONS`, `MISSING_EDITIONS`, `NO_ROADS` and the derived lists. It has no imports, so `manifest.ts` can import it eagerly.
- `apps/atlas/map-choice.ts` (+ `.test.ts`): `MapChoice`, `editionInEffect`, `shownEdition`, `choiceFromEdition`, the pref codec and the status text. Pure.
- `apps/atlas/timeline.ts` (+ `.test.ts`): axis slots, scale, marks and `editionCard`. Pure.
- `apps/atlas/play.ts` (+ `.test.ts`): `playYears` and `createPlayer`. Pure apart from timers.
- `sdk/platform/renderer/slider-scale.ts` (+ `.test.ts`): the shared scale and mark geometry.

**Phase 0 — modified:**
- Atlas: `editions.ts` (re-exports the catalog, keeps `tigerMeta`), `data-source.ts`, `manifest.ts`, `trip-file.ts`, `trip-doc.ts`, `context.ts`, `view.ts`, `map-canvas.ts`, `directions-model.ts`, `stops.ts`, `route-client.ts`, `route-worker.ts`, `index.ts`, `panels/layers.ts`, `wren.ts` (docs only), `help.md`.
- Toolkit and renderers: `sdk/gui/internal/widgets/slider.ts`, `sdk/gui/internal/mounted-slider-controller.ts`, `mounted-slider-input.ts`, `sdk/platform/renderer/types.ts` (`ControlState`), `slider-defaults.ts`, `skia-painter.ts`, `dom/dom-renderer.ts`, `dom/native-controls-css.ts`.
- Generated: `sdk/wren/generated/**` and `docs/wren/SIGNATURES.md`.
- Workflows and docs: `.github/workflows/omnia-disc.yml`, `atlas-terrain-disc.yml`, `.claude/rules/disc-packages.md`, `CLAUDE.md`, `.claude/hooks/session-start.sh` (comment only).

**Phase 1 — new:**
- `scripts/atlas/tiger/dictionaries/{1999,2002,2003,2005}.json` and `dictionaries.test.ts`.
- `scripts/atlas/tiger/uchicago.ts` (+ `.test.ts`), `testdata/uchicago-root.json` and `testdata/uchicago-listing.json`.
- `scripts/atlas/tiger/compare-pin.ts`, `oracle-iso.ts` and `sanity-report.ts`.
- `test-fixtures/tiger/pins/atlas-{1992,2000,2006}-ct.json`.
- `test-fixtures/tiger/09007/{1999,2002,2003,2005}/TGR09007.RT{1,2,4,5,6,7,C}.gz` (member names as filed).

**Phase 1 — modified:**
- `scripts/atlas/tiger/`: `layouts.ts`, `reader.ts`, `county.ts`, `fixture.ts`, `fetch-ct-fixture.mjs`, `sources.ts`, `archive.mjs`, `mirror.mjs`, `routing-fixture.ts` and `oracle.test.ts`.
- `scripts/atlas/build-tiger-edition.mjs`, `apps/atlas/tiger/classes.test.ts`, `apps/atlas/catalog.ts` and `sdk/system/packages/internal/registry.ts`.
- `.github/workflows/atlas-vintage-disc.yml`, `.claude/rules/ci-workflows.md`, `.claude/rules/disc-packages.md` and `apps/atlas/help.md`.

---

## Phase 0 — catalog and timeline

### Task 1: The edition catalog and its missing years

**Files:**
- Create: `apps/atlas/catalog.ts`, `apps/atlas/catalog.test.ts`
- Modify: `apps/atlas/editions.ts` (re-export; `TIGER_EDITIONS`, `ROAD_EDITIONS`, `isRoadEdition`, `isTigerEdition` and `tigerEditionYear` become derived), `apps/atlas/data-source.ts` (`LAYER_SOURCES` road rows derived), `apps/atlas/manifest.ts` (`packages` maps over the catalog), `apps/atlas/help.md` (new section "Years Atlas does not have")

**Interfaces:**
- Produces (`catalog.ts`):
  ```ts
  export type EditionKind = "tiger-rt" | "tiger-shp" | "dime" | "nhpn";
  export type EditionDetail = "streets" | "major";
  export interface EditionSpec {
    readonly id: string;            // "atlas-<year>"
    readonly year: number;
    readonly label: string;         // "1992 Edition"
    readonly kind: EditionKind;
    readonly source: string;        // "TIGER/Line 1992"
    readonly publisher: string;     // "Census"
    readonly released: string | null; // from the release's own documentation; null until read
    readonly datum: "NAD27" | "NAD83"; // as filed
    readonly routable: boolean;
    readonly addresses: boolean;
    readonly detail: EditionDetail;
    readonly coverage: string;      // "Every county"
    readonly note: string | null;   // the card's one catalog note line
  }
  export interface MissingEdition { readonly year: number; readonly label: string; readonly reason: string }
  export interface BaseMap { readonly id: "base" | "atlas-data"; readonly label: string; readonly sub: string; readonly builtin?: true }
  export const NO_ROADS = "none";
  export const BASE_MAPS: readonly BaseMap[];        // base "Built-in highways", atlas-data "Detailed"; sub "Natural Earth"
  export const EDITIONS: readonly EditionSpec[];     // frozen, ascending by year
  export const MISSING_EDITIONS: readonly MissingEdition[]; // frozen, ascending
  export function editionById(id: string): EditionSpec | null;
  export const ROAD_ROWS: readonly { id: string; label: string; sub: string; builtin?: true }[]; // BASE_MAPS, then EDITIONS newest first with sub "TIGER/Line"
  ```
- `editions.ts` keeps exporting `TIGER_EDITIONS`, `ROAD_EDITIONS`, `isRoadEdition`, `isTigerEdition`, `tigerEditionYear` and `tigerMeta` with the same behavior. A TIGER edition is one whose kind is `tiger-rt` or `tiger-shp`. `data-source.ts`'s `LAYER_SOURCES` takes its road rows from `ROAD_ROWS`, so `ROAD_SOURCES` keeps its shape (`data-source.ts` does not load headless, which is why the rows live in the catalog).
- Phase 0 rows. All three: kind `tiger-rt`, publisher `"Census"`, released `null`, routable `true`, addresses `true`, detail `"streets"`, coverage `"Every county"`.
  - `atlas-1992`: source `TIGER/Line 1992`, datum NAD27, note `Hawaii is drawn as filed and may sit a little off.`
  - `atlas-2000`: source `TIGER/Line 2000`, datum NAD83, note `null`.
  - `atlas-2006`: source `TIGER/Line 2006 Second Edition`, datum NAD83, note `null`.
- `MISSING_EDITIONS`, with exact copy:

  | year | label | reason |
  |---|---|---|
  | 1990 | `1990` | `The first TIGER/Line files. A complete copy survives only in a research archive that needs an account; Atlas does not use logins.` |
  | 1994 | `1994` | `No copy of the 1994 edition can be downloaded today.` |
  | 1995 | `1995` | `No copy of the 1995 edition can be downloaded today.` |
  | 1997 | `1997` | `The only copy online was re-packaged and corrected by a third party, so it is not the map the Census Bureau published.` |
  | 1998 | `1998` | `No copy of the 1998 edition can be downloaded today.` |
  | 2004 | `2004 (both editions)` | `Both 2004 editions survive only in a research archive that needs an account.` |
  | 2005 | `2005 First Edition` | `The 2005 First Edition survives only in a research archive that needs an account.` |

- [ ] **Step 1: Write the failing tests in `catalog.test.ts`**

```ts
test("the catalog and the package registry agree, both ways", () => {
  for (const e of EDITIONS) {
    const p = getPackage(e.id); // sdk/system/packages/internal/registry.ts (tests are exempt from the import gate)
    expect(p).toMatchObject({ channel: true, isoName: `${e.id}.iso`, title: `Atlas USA ${e.year}`, volumeName: `Atlas Data ${e.year}` });
  }
  const ids = listPackages().map((p) => p.pkgId).filter((id) => /^atlas-\d{4}$/.test(id));
  expect(ids.sort()).toEqual(EDITIONS.map((e) => e.id).sort());
});
test("the manifest offers every edition, optional", () => {
  for (const e of EDITIONS) expect(manifest.packages).toContainEqual({ id: e.id, optional: true });
});
test("every missing year's reason is in Help verbatim", () => {
  const help = readFileSync(join(import.meta.dir, "help.md"), "utf8");
  for (const m of MISSING_EDITIONS) expect(help).toContain(m.reason);
});
test("ids are atlas-<year>, years ascend, one edition per year", () => { /* id === `atlas-${year}`, strictly ascending */ });
test("the derived lists keep their old values", () => {
  expect(TIGER_EDITIONS).toEqual(["atlas-1992", "atlas-2000", "atlas-2006"]);
  expect(ROAD_EDITIONS).toEqual(["base", "atlas-data", "atlas-1992", "atlas-2000", "atlas-2006"]);
  expect(ROAD_ROWS.map((s) => s.id)).toEqual(["base", "atlas-data", "atlas-2006", "atlas-2000", "atlas-1992"]);
});
```

- [ ] **Step 2: Run** `bun test apps/atlas/catalog.test.ts apps/atlas/editions.test.ts`. Expected: FAIL, because `catalog.ts` does not exist.
- [ ] **Step 3: Implement** `catalog.ts`, the derivations, the manifest mapping (atlas-data, atlas-terrain and atlas-hydro stay hand-listed) and the Help section. The section has one line per missing year, `**<label>.** <reason>`, plus the paragraph `**Before 1980.** No street map of the country exists in a form Atlas can read.`
- [ ] **Step 4: Run** the same tests plus `bun test apps/atlas/trip-file.test.ts apps/atlas/layers.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(atlas): one edition catalog with honest missing years`.

### Task 2: The map choice, the pref and the trip file

**Files:**
- Create: `apps/atlas/map-choice.ts`, `apps/atlas/map-choice.test.ts`
- Modify: `apps/atlas/trip-file.ts` (+ test), `apps/atlas/trip-doc.ts` (+ test), `apps/atlas/data-source.ts` (`getActiveEditionId` → `getMapChoice`/`setMapChoice`), `apps/atlas/index.ts`, `apps/atlas/view.ts` (trip defaults)

**Interfaces:**
- Consumes: `EDITIONS`, `NO_ROADS`, `editionById` (Task 1).
- Produces (`map-choice.ts`):
  ```ts
  export type MapKind = "base" | "detailed" | "year";
  export interface MapChoice { readonly map: MapKind; readonly year: number }
  export const YEAR_MIN = 1790, YEAR_MAX = 2025;
  export function defaultChoice(): MapChoice;                     // { map: "base", year: latest EDITIONS year }
  export function editionInEffect(c: MapChoice): string | null;   // base→"base", detailed→"atlas-data", year→latest edition ≤ year, else null
  export function shownEdition(c: MapChoice, current: (id: string) => boolean): string;
    // year: the edition in effect if current(id), else NO_ROADS; detailed: "atlas-data" if current, else "base"; base: "base"
  export function choiceFromEdition(id: string, fallbackYear: number): MapChoice; // "base", "atlas-data", "atlas-<y>" (catalog) → map/year; anything else → base
  export function parseChoice(v: unknown): MapChoice | null;      // integer year clamped to [YEAR_MIN, YEAR_MAX]; bad map → null
  export function choiceLabel(prev: MapChoice, next: MapChoice): string; // "Year" when only the year changed, else "Map" (ruling 18)
  export function statusText(c: MapChoice, shown: string): string;
    // "Edition: Built-in" | "Edition: Detailed" | "Edition: 2000 Edition" | "Edition: 2000 Edition (not installed)" | "Edition: no road map (1985)"
  ```
- `data-source.ts`: `getMapChoice(): MapChoice` reads `yore.atlas.map`, then falls back to `choiceFromEdition(readSetting("yore.atlas.edition"))`, then to `defaultChoice()`. `setMapChoice(c)` writes `yore.atlas.map` only. `loadEdition` stops persisting anything.
- `trip-file.ts`: `Trip.edition` is replaced by `Trip.map: MapChoice`. `decodeTrip(value, defaults: { settings: TripSettings; map: MapChoice })`. If `parseChoice({map, year})` is valid and `value.mapEdition === value.edition`, the choice is used. Otherwise it is `choiceFromEdition(value.edition)` when that edition is known, and otherwise `defaults.map`. `encodeTrip` writes `map`, `year`, `edition = editionInEffect(map) ?? "base"` and `mapEdition` equal to that `edition`. `TRIP_VERSION` stays 1.
- `trip-doc.ts`: the edit part `"edition"` becomes `"map"`, writing the keys `["map", "year", "edition", "mapEdition"]`, with labels from `choiceLabel`. `TripEnv.defaults()` returns `{ settings, map }`. The models gain `mapChoice: Signal<MapChoice>`. `editionNoteText(planned, shown)` returns `Planned on the <planned name> map — that disc is not installed here.` when `shown === NO_ROADS` and `planned` is a disc edition, `Planned on the <planned name> map — shown on the <shown name> map.` when `shown` is an older installed edition, and null when they're equal (ruling 1, amended).

- [ ] **Step 1: Write the failing tests.**

```ts
// map-choice.test.ts
expect(editionInEffect({ map: "year", year: 1993 })).toBe("atlas-1992");
expect(editionInEffect({ map: "year", year: 1991 })).toBeNull();
expect(editionInEffect({ map: "year", year: 2025 })).toBe("atlas-2006");
expect(shownEdition({ map: "year", year: 2003 }, (id) => id === "atlas-1992")).toBe("atlas-1992");
expect(shownEdition({ map: "year", year: 2003 }, () => false)).toBe("none");
expect(shownEdition({ map: "year", year: 1991 }, () => true)).toBe("none");
expect(shownEdition({ map: "detailed", year: 2006 }, () => false)).toBe("base");
expect(choiceFromEdition("atlas-1992", 2006)).toEqual({ map: "year", year: 1992 });
expect(choiceFromEdition("atlas-2049", 2006)).toEqual({ map: "base", year: 2006 });
expect(parseChoice({ map: "year", year: 1700 })).toEqual({ map: "year", year: 1790 });
expect(statusText({ map: "year", year: 1985 }, "none")).toBe("Edition: no road map (1985)");
expect(choiceLabel({ map: "year", year: 1992 }, { map: "year", year: 1993 })).toBe("Year");
expect(choiceLabel({ map: "year", year: 1992 }, { map: "base", year: 1992 })).toBe("Map");
// trip-file.test.ts
test("an older Atlas's edition rewrite wins over a stale year", () => {
  const t = decodeTrip({ format: TRIP_FORMAT, version: 1, map: "year", year: 2006, mapEdition: "atlas-2006", edition: "atlas-1992" }, d);
  expect(t.map).toEqual({ map: "year", year: 1992 });
  expect(encodeTrip(t)).toMatchObject({ map: "year", year: 1992, edition: "atlas-1992", mapEdition: "atlas-1992" });
});
test("a pre-1980 year writes edition base for older Atlases", () => {
  expect(encodeTrip({ ...emptyTrip(DEFAULT_TRIP, { map: "year", year: 1850 }) })).toMatchObject({ year: 1850, edition: "base", mapEdition: "base" });
});
test("a trip with only edition reads as its year", () => { /* { edition: "atlas-2000" } → { map: "year", year: 2000 } */ });
```

- [ ] **Step 2: Run** `bun test apps/atlas/map-choice.test.ts apps/atlas/trip-file.test.ts apps/atlas/trip-doc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the module and migrate the callers. `trip-doc.test.ts` must also cover a remote write of only `edition`: the shown map follows it.
- [ ] **Step 4: Run** those tests plus `bun test apps/atlas/trip-open.test.ts apps/atlas/trip-share.test.ts apps/atlas/wren.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(atlas): store the map as { map, year }; old edition ids read as years`.

### Task 3: The road-less map and the non-routable rule

**Files:**
- Modify: `apps/atlas/trip-doc.ts` (`showTripEdition` → `showTripMap`: shows `shownEdition(trip.map, env.installed)`, never the user's edition or the built-in for a year; ruling 1), `apps/atlas/trip-open.test.ts`, `apps/atlas/data-source.ts` (`loadEdition`/`loadInstalledEdition`/`loadActive` accept `NO_ROADS`), `apps/atlas/map-canvas.ts` (`showChoice`), `apps/atlas/context.ts`, `apps/atlas/view.ts` (status bar via `statusText`, releasing editions, blocking plans), `apps/atlas/directions-model.ts` (+ test), `apps/atlas/route-client.ts` (+ test), `apps/atlas/route-worker.ts`, `apps/atlas/stops.ts` (`editionMapName("none")`), `apps/atlas/script-service.ts`, `apps/atlas/wren.ts` (doc text), plus a regenerated `sdk/wren/generated/apps/atlas/**`

**Interfaces:**
- Consumes: `MapChoice`, `shownEdition`, `editionInEffect` and `statusText` (Task 2).
- Produces:
  - `AtlasEngine.showChoice(c: MapChoice, opts: { install: boolean }): Promise<boolean>`. It replaces the Layers panel's use of `selectEdition`. With `install: true` it may run the Setup wizard for the edition in effect; with `false` it never installs. It sets `ctx.edition` to the shown edition id, including `"none"`.
  - `loadEdition(NO_ROADS)` and `loadInstalledEdition(NO_ROADS)` return the built-in dataset with `roads: []`, no `secondaryRoads`, `cities: []`, `towns: []` and `edition: "none"` (ruling 2).
  - `routingEdition(shown, discRouting): string | null` returns `null` for `"none"`, and the view never plans then. `dataLimitsLine(shown, discRouting, choice: MapChoice): string` adds the two road-less lines from Global Constraints.
  - `RouteClient.releaseEdition(edition: string): void` posts `{ type: "release", edition }`. The worker deletes that edition from `loaded`, `editionData`, `tigerSources`, `indexes`, `shardReaders`, `buildMs` and `editionFiles`. `"base"` is never released. `RouteClient.index("none")` and `address("none", …)` are answered as `"base"`.
  - The view releases the previous disc edition whenever `ctx.edition` changes (ruling 7).

- [ ] **Step 1: Write the failing tests.**

```ts
// directions-model.test.ts
expect(routingEdition("none", null)).toBeNull();
expect(dataLimitsLine("none", null, { map: "year", year: 1850 })).toBe("No road map for 1850.");
expect(dataLimitsLine("none", null, { map: "year", year: 2003 })).toBe("The 2000 Edition is not installed. Install it from Layers to get directions.");
expect(dataLimitsLine("atlas-1992", false, { map: "year", year: 1992 })).toBe("1992 map shown; directions use the built-in highways."); // ruling 117 unchanged
// route-client.test.ts
test("releaseEdition posts a release, and a later plan re-sends the edition's data", ...);
test("index and address on the road-less map ask the built-in edition", ...);
// trip-open.test.ts (supersedes the Trips plan's fallback case)
test("a 2006 trip on a desktop with only the 1992 disc shows 1992 with the note, unedited", ...);
test("a 1992 trip on a desktop without the 1992 disc shows no roads, unedited", async () => {
  // env.installed: only "base" and "atlas-2006"; open { map: "year", year: 1992, edition: "atlas-1992", mapEdition: "atlas-1992" }
  // expect the engine asked to show "none", editionNote "Planned on the 1992 map — that disc is not installed here.", no document.set call
});
```

- [ ] **Step 2: Run** `bun test apps/atlas/directions-model.test.ts apps/atlas/route-client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** In `wren.ts`, `edition()`'s doc gains the sentence `"none" when the map shows no roads (a year with no installed edition).` Run `bun run build:wren-bindings`.
- [ ] **Step 4: Run** those tests plus `bun test apps/atlas/stops.test.ts apps/atlas/wren.test.ts apps/atlas/map-editions.test.ts`, then `bun run typecheck`. Expected: PASS, and the bindings are not stale.
- [ ] **Step 5: Commit** — `feat(atlas): a year without its edition shows no roads and plans nothing`.

### Task 4: `Slider` marks and a piecewise scale — shared semantics and Skia

**Files:**
- Create: `sdk/platform/renderer/slider-scale.ts` and `slider-scale.test.ts`
- Modify: `sdk/platform/renderer/types.ts` (`ControlState.marks`, `ControlState.scale`), `sdk/gui/internal/widgets/slider.ts`, `sdk/gui/internal/slider-model.ts`, `sdk/gui/internal/mounted-slider-controller.ts` (+ test), `sdk/gui/internal/mounted-slider-input.ts`, `sdk/platform/renderer/slider-defaults.ts`, `sdk/platform/renderer/skia-painter.ts`, `sdk/platform/renderer/skia-slider.test.ts`, `sdk/gui/toolkit.ts` (export the types), plus the generated Wren tree and `docs/wren/SIGNATURES.md`

**Interfaces:**
- Produces (public, `slider.ts`, each with JSDoc so the generator accepts it):
  ```ts
  export type SliderMarkTone = "solid" | "hollow" | "hatched" | "none"; // "none": label only
  export interface SliderMark { readonly value: number; readonly tone?: SliderMarkTone; readonly label?: string; readonly pageStop?: boolean }
  export interface SliderSegment { readonly from: number; readonly to: number; readonly share: number }
  marks(marks: readonly SliderMark[]): this;   bindMarks(marks: ReadSignal<readonly SliderMark[]>): this;   getMarks(): readonly SliderMark[];
  valueScale(segments: readonly SliderSegment[]): this;   getValueScale(): readonly SliderSegment[]; // named valueScale: Widget.scale is the draw transform
  ```
  `valueScale([])` is linear. A non-empty scale must start at `min`, end at `max` and be contiguous (`to === next.from`), with `from < to` and `share > 0`. Shares are normalized by their sum. Anything else throws `Slider.valueScale: <reason>` at the call.
- Produces (`slider-scale.ts`, used by the GUI and both renderers):
  ```ts
  export function scaleFraction(value: number, min: number, max: number, scale: readonly SliderSegment[]): number; // 0..1
  export function scaleValue(fraction: number, min: number, max: number, scale: readonly SliderSegment[]): number; // unsnapped
  export interface MarkGeometry { readonly at: number /* px along the track axis */; readonly tone: SliderMarkTone; readonly label?: string }
  export function sliderMarkGeometry(rect: Rect, range: { min: number; max: number }, scale: readonly SliderSegment[], marks: readonly SliderMark[], orientation: SliderOrientation): MarkGeometry[];
  export function placeLabels(items: readonly { at: number; width: number }[], gap: number): boolean[]; // greedy, left to right; false = skipped
  ```
  `sliderGeometry` and `sliderPointerFraction` take the scale, so the thumb, the hit test and the marks share one mapping. `sliderIntrinsicSize` adds the label row when any mark has a label.
- New `SLIDER_DEFAULTS` entries: `markWidth: 3`, `markHeight: 8`, `hatchWidth: 5`, `markOpacity: 0.8`, `hollowOpacity: 0.6`, `hatchOpacity: 0.45`, `labelSize: 11`, `labelGap: 2`, `labelSpacing: 4`. Marks are drawn under the thumb: solid is a filled bar, hollow a 1 px outline, hatched two 1 px diagonals in a `hatchWidth × markHeight` box. Labels sit centred under the track in the UI face.
- Controller: `valueForFraction` maps through `scaleValue`. `valueForKey` sends PageUp/PageDown to the next or previous mark with `pageStop !== false` strictly above or below the value (no such mark: no change). Arrow keys and Home/End are unchanged. `declaresPageStep()` becomes `pagesThroughPolicy()`, true when a page step is declared or any page-stop mark exists. A new `ownsKeys()` is true when a non-empty scale is declared. `mounted-slider-input.ts` runs every key through the shared policy when `ownsKeys()`, and Page keys when `pagesThroughPolicy()`.

- [ ] **Step 1: Write the failing tests.**

```ts
// slider-scale.test.ts
const S = [{ from: 1790, to: 1980, share: 0.2 }, { from: 1980, to: 1992, share: 0.4 }, { from: 1992, to: 2025, share: 0.4 }];
expect(scaleFraction(1980, 1790, 2025, S)).toBeCloseTo(0.2);
expect(scaleFraction(1986, 1790, 2025, S)).toBeCloseTo(0.4);
expect(scaleValue(0.6, 1790, 2025, S)).toBeCloseTo(1992);
expect(scaleValue(scaleFraction(1993, 1790, 2025, S), 1790, 2025, S)).toBeCloseTo(1993);
expect(placeLabels([{ at: 0, width: 20 }, { at: 22, width: 20 }, { at: 30, width: 20 }], 4)).toEqual([true, false, true]);
// mounted-slider-controller.test.ts
test("page keys step between page-stop marks, skipping the rest", ...); // marks 1992,2000(hatched,pageStop:false),2006; PageUp from 1992 → 2006
test("a drag fraction maps through the scale and snaps to step", ...);
test("an invalid scale throws naming the gap", () => expect(() => new Slider(0, 0, 10).valueScale([{ from: 0, to: 4, share: 1 }, { from: 5, to: 10, share: 1 }])).toThrow(/contiguous/));
// RecordingRenderer (sdk/gui/widget-kernel.ts)
test("marks and scale reach the renderer as control state", ...);
// skia-slider.test.ts
test("a scaled slider's thumb sits at the scaled fraction and each mark paints at its geometry", ...); // pixel probe at each MarkGeometry.at
```

- [ ] **Step 2: Run** `bun test sdk/platform/renderer/slider-scale.test.ts sdk/gui/internal/mounted-slider-controller.test.ts sdk/platform/renderer/skia-slider.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Run `bun run build:wren-bindings`, and review the `SIGNATURES.md` diff: only additions.
- [ ] **Step 4: Run** those tests, `bun test sdk/gui/internal/slider-behavior.test.ts sdk/gui/internal/mounted-slider-input.test.ts sdk/gui/internal/widgets/slider.test.ts`, and `bun run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(toolkit): slider marks and a piecewise scale (shared geometry, Skia)`.

### Task 5: `Slider` marks and scale — the DOM realization

**Files:**
- Modify: `sdk/platform/renderer/dom/dom-renderer.ts` (slider attachment, projection, native observations), `sdk/platform/renderer/dom/native-controls-css.ts`
- Test: agent-browser verification (no headless DOM test exists for the native range), plus `bun test` over the controller paths Task 4 added

**Interfaces:**
- Consumes: `ControlState.marks`/`scale`, `sliderMarkGeometry`, `placeLabels`, `scaleFraction`/`scaleValue` and `ownsKeys()` (Task 4).
- Produces:
  - Every slider is realized as a wrapper (`element`) holding the native `<input type=range>` (`controlElement`) and a marks layer. The layer is empty and draws nothing when there are no marks.
  - With a non-empty scale, the native element runs in position units (`min=0 max=1000 step=1`). The projection writes `round(scaleFraction(value) × 1000)`. A native observation `p` is read as `scaleValue(p / 1000)`, then snapped by the GUI to `step`, and the existing `restore-native-value` effect puts the thumb on the snapped value. Every key goes through the shared policy (`ownsKeys()`).
  - Marks and labels are positioned from `sliderMarkGeometry`. Labels are measured by the DOM and placed with `placeLabels`.
- **Fallback criterion (decided in this task, recorded in its commit message):** the step fails if, after Step 3, an existing unmarked slider differs by any pixel or in its accessibility snapshot, or the thumb does not sit on its snapped year after a drag, and the cause cannot be fixed within the task. Then revert Tasks 4 and 5's public `Slider` additions and build `Timeline` (`sdk/gui/internal/widgets/timeline.ts`, exported by the toolkit), a widget composed only of existing primitives: a `Box` track, mark boxes, a thumb `Box` and label `Text`s. It has the same `marks`/`scale`/`value`/`bindValue`/`onInput`/`onChangeEvent` API, `semantics({ role: "slider", valueNow, valueMin, valueMax })` and `focusStop()`, takes keys through the Task 4 `valueForKey` rules and the pointer through pointer capture, uses `slider-scale.ts` for its geometry, and adds no renderer kind. Its tests are the Task 4 tests retargeted, plus a `RecordingRenderer` test.

- [ ] **Step 1: Take reference renders** from `origin/main` (`git worktree add $TMPDIR/pc-ref origin/main`, `python3 dev-server.py <port>` in each tree) of Atlas › Layers › Terrain opacity, a vertical slider (Wrench's VSlider on a form) and a disabled slider (Wrench's Enabled = False). A wrapper is likeliest to break the last two. Save both PNGs and their accessibility snapshots.
- [ ] **Step 2: Implement** the wrapper, position domain and marks layer.
- [ ] **Step 3: Verify.** Run `bun run visual:shell:compare` (or a pixel diff with `scripts/visual/png-diff.mjs`) on all three reference sliders: 0 differing pixels and identical snapshots. Then mount a test page slider with Task 4's three-segment scale and marks, via `agentOpen` on a Wrench sample or a scratch toolkit window. ArrowRight from 1992 gives 1993. A drag released over the 2000 mark gives 2000 with the thumb on the tick. PageUp skips hatched marks.
- [ ] **Step 4: Run** `bun run lint && bun run format:check && bun run typecheck`. Expected: all pass.
- [ ] **Step 5: Commit** — `feat(toolkit): DOM slider realizes marks and a piecewise scale`.

### Task 6: The timeline model — slots, marks and the edition card

**Files:**
- Create: `apps/atlas/timeline.ts`, `apps/atlas/timeline.test.ts`
- Modify: `apps/atlas/layers.ts` (`editionLine` kept for the overlays; `formatBytes` reused)

**Interfaces:**
- Consumes: the catalog (Task 1), `MapChoice`/`editionInEffect` (Task 2), `SliderMark`/`SliderSegment` (Task 4), `DiscStatus` (`layers.ts`).
- Produces:
  ```ts
  export const AXIS_MIN = 1790, AXIS_SPLIT = 1980, AXIS_MAX = 2025, PRE_SHARE = 0.2, LAYERS_TRACK_PX = 254;
  export const LABEL_YEARS: readonly number[] = [1790, 1850, 1900, 1950, 1980, 1990, 2000, 2010, 2020];
  export function timelineSlots(editions: readonly { year: number }[], missing: readonly { year: number }[]): number[]; // AXIS_SPLIT, every edition/missing year ≥ AXIS_SPLIT, AXIS_MAX; sorted, unique
  export function timelineScale(slots: readonly number[]): SliderSegment[];  // ruling 3
  export function slotWidthPx(trackPx: number, slots: readonly number[]): number; // trackPx × (1 − PRE_SHARE) / (slots.length − 1)
  export function timelineMarks(installed: (id: string) => boolean): SliderMark[];
    // editions: solid if installed (current or stale) else hollow, pageStop true, no label;
    // missing years with no edition that year: hatched, pageStop false; LABEL_YEARS: tone "none", label String(y), pageStop false
  export interface EditionCard {
    heading: string;          // "2000 Edition — TIGER/Line 2000 (Census)" | "No road map before 1992" | "Built-in highways — Natural Earth" | "Detailed — Natural Earth"
    cursor: string | null;    // "1993 — no edition that year; showing the 1992 Edition" | "<missing label>. <reason>" (missing year, no edition that year) | null
    supports: string | null;  // supportsLine(spec), "Highways and directions" for base/Detailed, null when none in effect
    size: string | null;      // missing: formatBytes(bytes) (null when bytes 0); current: "Installed"; stale: "Update available"; base: "On disk"
    action: "Install" | "Update" | null;
    unavailable: string | null; // "Not published yet" (missing, bytes 0) | the package's unavailableReason
    note: string | null;      // a missing reason on a year that has an edition, else the edition's note
  }
  export function supportsLine(e: EditionSpec, directions?: boolean): string;
    // "Streets, addresses and directions"; detail "major" → "Major roads only, …"; !routable → "…, no directions";
    // directions === false (installed, built before routing) → "Streets; directions use the built-in highways"
  export function editionCard(c: MapChoice, status: (id: string) => DiscStatus | null): EditionCard;
  ```

- [ ] **Step 1: Write the failing tests.**

```ts
test("phase 0 slots and a scale that starts at 1790 and ends at 2025", () => {
  expect(timelineSlots(EDITIONS, MISSING_EDITIONS)).toEqual([1980, 1990, 1992, 1994, 1995, 1997, 1998, 2000, 2004, 2005, 2006, 2025]);
  const s = timelineScale(timelineSlots(EDITIONS, MISSING_EDITIONS));
  expect(s[0]).toEqual({ from: 1790, to: 1980, share: 0.2 });
  expect(s.at(-1)?.to).toBe(2025);
});
test("the full planned catalog keeps every slot at least 6 px on the Layers track", () => {
  const years = [1980, 1992, 1995, 1997, 1998, 1999, 2000, 2002, 2003, 2004, 2005, 2006, ...range(2007, 2025)];
  expect(slotWidthPx(LAYERS_TRACK_PX, timelineSlots(years.map((year) => ({ year })), [{ year: 1990 }, { year: 1994 }]))).toBeGreaterThanOrEqual(6);
});
test("cards at the edges and holes", () => {
  const none = () => ({ state: "missing", bytes: 4_800_000_000 });
  expect(editionCard({ map: "year", year: 1790 }, none)).toMatchObject({ heading: "No road map before 1992", action: null });
  expect(editionCard({ map: "year", year: 1990 }, none).cursor).toBe("1990. The first TIGER/Line files. A complete copy survives only in a research archive that needs an account; Atlas does not use logins.");
  expect(editionCard({ map: "year", year: 1993 }, none)).toMatchObject({ cursor: "1993 — no edition that year; showing the 1992 Edition", action: "Install", size: "4.5 GB" });
  expect(editionCard({ map: "year", year: 2005 }, none).cursor).toBe("2005 First Edition. The 2005 First Edition survives only in a research archive that needs an account.");
  expect(editionCard({ map: "year", year: 2006 }, () => ({ state: "missing", bytes: 0 }))).toMatchObject({ action: null, unavailable: "Not published yet" });
});
test("marks: installed solid, not installed hollow, gaps hatched, labels none", ...);
```

- [ ] **Step 2: Run** `bun test apps/atlas/timeline.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `bun test apps/atlas/timeline.test.ts apps/atlas/layers.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** — `feat(atlas): the timeline's axis, marks and edition card`.

### Task 7: The Layers timeline

**Files:**
- Modify: `apps/atlas/panels/layers.ts` (the Edition section is rebuilt; Overlays, Show and Opacity are unchanged), `apps/atlas/context.ts` (`mapChoice`), `apps/atlas/view.ts`, `apps/atlas/help.md` (Layers and Map editions sections)

**Interfaces:**
- Consumes: `showChoice` (Task 3), `timelineScale`/`timelineMarks`/`editionCard` (Task 6), `choiceLabel`/`setMapChoice` (Task 2), `install` and `packages` (`sdk/system/packages.ts`).
- Produces `createYearCursor(opts: { start: number; commit(c: MapChoice): void }): { input(y: number): void; settle(y: number): void; readonly year: ReadSignal<number> }` in `timeline.ts` (`year` follows `input`; `settle` commits `{ map: "year", year }` once, and only when it differs from the last commit).
- Produces, in this order in the Edition section:
  1. A `Segmented` (`variant: "pill"`) with Built-in highways / Detailed / By year (`base` / `detailed` / `year`).
  2. When `year` is chosen: a row with the cursor year (heading type, tabular numbers) and the Play button (Task 8 fills it).
  3. The `Slider` (`min 1790`, `max 2025`, `step 1`, `ariaLabel("Year")`, marks, scale, full width).
  4. The card: a `Frame` in `look("panel")` holding heading, cursor line, supports and size, an Install/Update ghost button, the unavailable line and the note.
- Behavior:
  - `onInput` sets a local `cursor` signal, which drives the year label and the card.
  - `onChangeEvent` (settle) commits: `ctx.mapChoice.set`, `setMapChoice`, `ctx.trip.edited(choiceLabel(prev, c), "map")`, then `showChoice(c, { install: false })`.
  - Install/Update runs `showChoice(c, { install: true })` (Update first runs `install(id)`), then refreshes the statuses.
  - The segmented control, slider, Play and Install are bound to `ctx.trip.editable`.
  - With `map !== "year"`, the slider row and year label are hidden, and the card describes Built-in or Detailed.
- The Help Layers section describes the three choices, the timeline (ticks solid when installed and hollow when not, hatched gaps, Arrow/PageUp/PageDown/Home/End) and the card as the place to install. "Map editions" says a year without its edition installed shows no roads.

- [ ] **Step 1: Write the failing test.** `apps/atlas/timeline.test.ts` gains `test("a settle commits one labelled edit; input does not")`, driving a pure `createYearCursor({ commit })` helper exported from `timeline.ts`: three `input(y)` calls, then one `settle(y)`, produce exactly one `commit` with `{ map: "year", year: y }`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement** the helper and the panel.
- [ ] **Step 4: Verify in the browser** against a reference from `origin/main`. Pre-install the CT 1992 fixture as `atlas-1992`, as `scripts/e2e/atlas-editions-shot.mjs` does. Check off each item in the screenshot:
  - the segmented control;
  - year label, slider and every tick state: solid 1992, hollow 2000/2006, hatched 1990/1994/1995/1997/1998/2004/2005;
  - the decade labels, thinned without overlap;
  - the cards at 1790, 1990, 1993, 2005 and 2006;
  - Install from the 2000 card (the wizard opens);
  - keyboard stepping, with PageUp from 1992 landing on 2000;
  - the map with no roads at 1985 and on 2006 when it is not installed;
  - the status bar text;
  - a read-only peer's disabled controls.

  Measure the slot width at the default column width with `eval` on the slider's bounds. Expected: ≥ 6 px. Capture before and after screenshots.
- [ ] **Step 5: Run** `bun test apps/atlas`, then lint, format and typecheck. Expected: PASS.
- [ ] **Step 6: Commit** — `feat(atlas): the Layers timeline — one place to pick a year`.

### Task 8: Drive the year — Play on the timeline

**Files:**
- Create: `apps/atlas/play.ts`, `apps/atlas/play.test.ts`
- Modify: `apps/atlas/panels/layers.ts` (the Play button), `apps/atlas/view.ts` (plan cache per edition, the stop triggers)

**Interfaces:**
- Consumes: the catalog, `MapChoice`, `showChoice`, `releaseEdition` (Task 3) and the current statuses (Task 7).
- Produces:
  ```ts
  export const PLAY_BEAT_MS = 1500;
  export function playYears(current: (id: string) => boolean, detail: EditionDetail, from: number): number[];
    // years of installed, current, routable editions of `detail`, ascending; starts after `from` if `from` is one of them and not the last, else at the first
  export interface Player { stop(): void; readonly playing: ReadSignal<boolean> }
  export function createPlayer(steps: readonly number[], go: (year: number, signal: AbortSignal) => Promise<void>, opts?: { beatMs?: number }): Player;
    // go(year) resolves once that edition's route has landed or failed; then waits beatMs; stop() aborts the in-flight step
  ```
- The view keeps a plan cache, `Map<string, PlanResult>` keyed by `edition + "\u0000" + JSON.stringify({ stops: resolved lon/lat, roundTrip, options })`. A cached plan is shown without asking the worker. The cache is cleared when stops or options change.
- The Play button is a tool-look icon `Button` (`play`, and `pause` while playing), shown while a route exists and `map === "year"`, with tooltip `Drive the year`. While playing, the cursor moves through `showChoice(…, { install: false })` with no trip write (ruling 6). Stop triggers: the button, a cursor input, a stop or option edit, a choice other than `year`, the window closing or the trip becoming read-only. On stop, the cursor returns to Play's start year and that edition is shown again.

- [ ] **Step 1: Write the failing tests.**

```ts
expect(playYears((id) => ["atlas-1992", "atlas-2006"].includes(id), "streets", 1992)).toEqual([2006]);
expect(playYears((id) => ["atlas-1992", "atlas-2006"].includes(id), "streets", 2006)).toEqual([1992, 2006]);
test("stop during a step aborts it and no later step runs", async () => { /* fake go records years; stop() after first go starts; expect calls ["1992"] and signal.aborted */ });
test("steps run in order, one at a time, each waiting the beat", ...); // fake timers
```

- [ ] **Step 2: Run** `bun test apps/atlas/play.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify in the browser** with two installed editions: the CT fixture under `atlas-1992`, and a statewide CT 2006 build installed as `atlas-2006` (build it with `--states 09 --max-zoom 12`). Play routes Hartford → New Haven on 1992 and then on 2006. With `yore.atlas.timelineDebug` on, the log shows a release of 1992 before 2006 loads. Pressing Stop mid-step returns the cursor, and the trip stays unedited.
- [ ] **Step 5: Run** `bun test apps/atlas`, then lint, format and typecheck. Expected: PASS.
- [ ] **Step 6: Commit** — `feat(atlas): Play drives the route through the installed years`.

### Task 9: Decouple the ISO tool from disc republishing; fix the stale path

**Files:**
- Modify: `.github/workflows/omnia-disc.yml` (delete the `scripts/lib/iso-builder.ts` line from `on.push.paths`), `.github/workflows/atlas-terrain-disc.yml` (same), `.claude/rules/disc-packages.md:226` and `CLAUDE.md` § VFS (`sdk/system/files/internal/iso-builder.ts` → `scripts/lib/iso-builder.ts`), `.claude/hooks/session-start.sh:14` (comment path)

- [ ] **Step 1: Run** `grep -rn "iso-builder" .github CLAUDE.md .claude scripts/check-workflow-paths.mjs`. Expected: only the two trigger lines, the ci.yml comment and the stale doc paths.
- [ ] **Step 2: Edit.** Each workflow keeps its other paths. Add a comment above `paths`: `# Not scripts/lib/iso-builder.ts: a shared ISO-tool change must never republish a disc on merge (owner, 2026-11-18).`
- [ ] **Step 3: Run** `bun scripts/check-workflow-paths.mjs` and `bun run lint`. Expected: pass. Running `grep -rn "files/internal/iso-builder" CLAUDE.md .claude` prints nothing.
- [ ] **Step 4: Commit** — `ci: shared ISO-tool changes no longer republish Omnia or Atlas Terrain`.
- [ ] **Step 5: Close phase 0.** Write the session blog post (`session-blog-post` skill) on this branch, run all four gates (`bun run lint && bun run format:check && bun run typecheck && bun run test`), and open the phase 0 PR with before and after Layers screenshots (`gh pr create --attach`). It merges on its own (ruling 19). Phase 1 continues on a new branch from the merged `main`.

---

## Phase 1 — the fixed-width years

### Task 10: Pin the existing CT builds before touching the reader

**Files:**
- Create: `scripts/atlas/tiger/compare-pin.ts`, `test-fixtures/tiger/pins/atlas-{1992,2000,2006}-ct.json`

**Interfaces:**
- Produces `bun scripts/atlas/tiger/compare-pin.ts <built.iso.json> <pin.json>`. It exits 0 and prints `identical` when `sha256`, `bytes`, `parts` and `counts` are equal (`peakRssMb` and `tools` are ignored). Otherwise it prints each differing key path and exits 1.

- [ ] **Step 1: Mirror CT 1992 and 2000** into the local cache: `bun scripts/atlas/tiger/mirror.mjs --year 1992 --states 09`, and the same for 2000. 2006 is already there.
- [ ] **Step 2: Build all three** on this branch's base commit, before Task 13's refactor: `bun scripts/atlas/build-tiger-edition.mjs --year <y> --states 09 --max-zoom 12 --source dir:~/Library/Caches/pc/tiger-sources --out $TMPDIR/pins/atlas-<y>-ct.iso`. Copy each `<iso>.json` to `test-fixtures/tiger/pins/`.
- [ ] **Step 3: Check the committed fixture.** The built 1992 `sha256` must equal `629f6e6d98cdd29dd35cddbd6bc9fd4fc0b16e564766f78ba2d20819515b35c8` (`test-fixtures/atlas-1992-ct.iso.json`). If it differs, record both values and the tool versions in the task report and stop: the controller decides whether the committed fixture is rebuilt in its own reviewed commit.
- [ ] **Step 4: Run** `compare-pin` on each fresh build against its pin. Expected: `identical` three times.
- [ ] **Step 5: Commit** — `test(atlas): pin the CT 1992/2000/2006 builds before the reader refactor`.

### Task 11: UChicago-first source mirror on the NAS, with a Census oracle

**Files:**
- Create: `scripts/atlas/tiger/uchicago.ts`, `uchicago.test.ts`, `testdata/uchicago-listing.json`
- Modify: `scripts/atlas/tiger/sources.ts` (+ test), `archive.mjs`, `mirror.mjs`, `states.ts` (`stateFips(abbr)`)

**Interfaces:**
- Produces (`sources.ts`):
  ```ts
  export type SourceYear = 1992 | 1999 | 2000 | 2002 | 2003 | 2005 | 2006;
  export const RELEASE_ROOT: Record<SourceYear, string>; // 1992 "TIGER1992/", 1999 "TIGER1999/", 2000 "tiger2k/", 2002 "TIGER2002/", 2003 "TIGER2003/", 2005 "tiger2005se/", 2006 "tiger2006se/"
  export const LISTED_YEARS: readonly SourceYear[]; // [1999, 2002, 2003, 2005] — paths only from listings (ruling 11)
  export type Source = { kind: "census" } | { kind: "uchicago" } | { kind: "dir"; path: string };
  // ManifestFile.source gains "uchicago"; ManifestFile gains `censusChecked?: string` (ISO date); parseManifest accepts both
  export function stateDirs(names: readonly string[], year: SourceYear): Map<string, string>;
    // "09_ct/", "09_CT/" → "09"; "CT/" (1999) → stateFips("CT"); anything else ignored; throws when a state of ALL_STATES has no dir
  export function countyOf(name: string): string | null; // /^tgr(\d{5})\.zip$/i → ssccc
  export function oracleSample(paths: readonly string[], n?: number): string[];
    // sorted; the 09007 file first when present, then evenly spaced by index; n = 10
  export function volumeOf(root: string): string | null; // "/Volumes/mediaz/Data/GIS/tiger-sources" → "mediaz"
  export const NAS_MIRROR = "/Volumes/mediaz/Data/GIS/tiger-sources";
  ```
- Produces (`uchicago.ts`):
  ```ts
  export const UCHICAGO_LIST = "https://datamirror.lib.uchicago.edu/api/files?prefix=tiger/";
  export const UCHICAGO_FILES = "https://pub-a835f667d17f4b6691fafec7e9ede33d.r2.dev/tiger/";
  export const LISTING_CAP = 1000;
  export function parseListing(json: string, prefix: string): { name: string; bytes: number | null }[];
    // names relative to prefix; throws "listing of <prefix> may be truncated" at LISTING_CAP entries
  export function isZipHead(head: Uint8Array): boolean;   // "PK\x03\x04"
  export function isThrottleBody(size: number): boolean;  // size === 17
  ```
- `archive.mjs`: `openArchive` accepts `{ kind: "uchicago" }`. It lists through `UCHICAGO_LIST` (one request per state directory) and fetches at most 4 in parallel. It retries throttle bodies with backoff (15 s × 2ⁿ, up to 6 tries) and fails an HTML or non-ZIP body (`<path>: not a ZIP (HTML challenge?)`). For `LISTED_YEARS`, `counties(st)` comes from listings: the release root, then `stateDirs`, then the state directory and `countyOf`. Archive paths come from that listing.
- `mirror.mjs` gains three flags:
  - `--from uchicago|census` (default `uchicago`);
  - `--mirror <root>`, an alias of `--root`;
  - `--oracle`, which runs automatically after a run that fetched anything from UChicago.

  It refuses a root whose `volumeOf` names a volume that is not mounted (`statSync("/Volumes/<v>").dev === statSync("/").dev`, or a missing directory). The oracle fetches each `oracleSample` path from Census, sequentially, waiting 30 s × 2ⁿ between failed tries and at most 5 tries, with the existing polite user agent and the ZIP sniff. A sha256 equal to the manifest's sets `censusChecked`. A difference prints `STOP: <path> differs from Census (uchicago <sha>, census <sha>); <year> is unchecked until a human looks.` and exits 1, keeping the manifest's UChicago entry as fetched.

- [ ] **Step 1: Capture two real listings**, one request at a time.
  - The release root, `…/api/files?prefix=tiger/TIGER2002/`, saved as `testdata/uchicago-root.json`. It shows whether the API lists directories or recurses into every key. If it recurses, state directories are read from the first path segment of each key, and the root is listed per state prefix (`tiger/TIGER2002/0`, `tiger/TIGER2002/1`, …) so no single listing reaches `LISTING_CAP`. Write `stateDirs`'s input rule from what the response shows, and note it in `uchicago.ts`'s header.
  - The CT state directory that listing names, saved as `testdata/uchicago-listing.json`, trimmed to its first 30 entries in their exact shape.
- [ ] **Step 2: Write the failing tests.**

```ts
expect(parseListing(readFileSync(LISTING, "utf8"), "tiger/TIGER2002/09_ct/").map((e) => e.name)).toContain(/* the Middlesex zip name as listed */);
expect(() => parseListing(listingOf(1000), "tiger/x/")).toThrow(/may be truncated/);
expect(isZipHead(new TextEncoder().encode("<!DOCTYPE html>"))).toBe(false);
expect(isThrottleBody(17)).toBe(true);
expect(stateDirs(["01_al/", "02_AK/", "readme.txt", /* … every state … */], 2002).get("02")).toBe("02_AK/");
expect(() => stateDirs(["01_al/"], 2002)).toThrow(/no directory for 02/);
expect(countyOf("TGR09007.ZIP")).toBe("09007");
expect(oracleSample(paths)[0]).toMatch(/09007/); expect(oracleSample(paths)).toHaveLength(10);
expect(volumeOf("/Volumes/mediaz/Data/GIS/tiger-sources")).toBe("mediaz"); expect(volumeOf("/Users/x")).toBeNull();
expect(() => parseManifest(manifestWith({ source: "uchicago" }), 2002)).not.toThrow();
```

- [ ] **Step 3: Run** `bun test scripts/atlas/tiger/uchicago.test.ts scripts/atlas/tiger/sources.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** the tests. Expected: PASS. Then do a live check: `bun scripts/atlas/tiger/mirror.mjs --year <y> --states 09 --mirror /Volumes/mediaz/Data/GIS/tiger-sources` for each of 1999, 2002, 2003 and 2005 (Tasks 12, 14 and 15 need all four Middlesex zips). Each manifest lists CT's counties with `source: "uchicago"`, and the oracle sets `censusChecked` on its samples. Repeat with the volume unmounted, or with `--mirror /Volumes/nope/x`: it is refused, and nothing is created.
- [ ] **Step 6: Run** the Task 10 pins (`compare-pin` after rebuilding CT 1992). Expected: `identical`, since the existing years' paths are untouched.
- [ ] **Step 7: Commit** — `feat(atlas-build): mirror TIGER from UChicago R2 with a Census sha256 oracle`.

### Task 12: Retrieve and transcribe the 1999, 2002, 2003 and 2005 SE data dictionaries

**Files:**
- Create: `scripts/atlas/tiger/dictionaries/{1999,2002,2003,2005}.json`, `scripts/atlas/tiger/dictionaries.test.ts`

**Interfaces:**
- Produces one JSON file per release, in exactly this shape:
  ```ts
  interface Dictionary {
    year: SourceYear;
    source: { title: string; url: string; sha256: string; released: string | null }; // the PDF/text as fetched; release date as its title page prints it
    records: Partial<Record<"1" | "2" | "4" | "5" | "6" | "7" | "C", {
      length: number;                                        // without line ending
      page: number;                                          // where the layout table is
      fields: { name: string; begin: number; end: number; type: "A" | "N"; page: number }[]; // every field, as printed
    }>>;
    cfccA: string[];                       // every A code the release documents
    imputeFlags: Record<string, string>;   // flag → meaning as printed
    rtcEntity: Record<string, string>;     // RTC ENTITY codes → meaning
    rtcDataYear: string;                   // what DATAYR means, quoted
  }
  ```
- Search order for each release's technical documentation:
  1. the UChicago listing of `tiger/<RELEASE_ROOT>`, for `.pdf`, `.txt` or `.doc` files;
  2. the same paths on Census, sequentially;
  3. Wayback CDX for those URLs.

  **If a release's own documentation cannot be found, stop and report.** That year is dropped from Phase 1 and gets no `layouts.ts` entry. Its reason line is the controller's to write.

- [ ] **Step 1: Find and fetch** each document into `$TMPDIR/tiger-docs/<year>/`, using the throttle rules. Record the URL and sha256.
- [ ] **Step 2: Transcribe** every field of RT 1, 2, 4, 5, 6, 7 and C, the A-code list, the impute flags, the RTC entity codes and DATAYR, citing a page for each. Run `pdftotext -layout` for text, and read the tables by eye where text extraction mangles columns.
- [ ] **Step 3: Write `dictionaries.test.ts`.**

```ts
for (const y of [1999, 2002, 2003, 2005]) test(`${y} dictionary is internally consistent`, () => {
  const d = dictionary(y);
  expect(d.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  for (const [rt, r] of Object.entries(d.records)) {
    // fields ascend, never overlap, lie within [1, length], every page > 0
    // the last field ends at r.length (record fills its length)
  }
  for (const rt of ["1", "2", "4", "5", "6", "7", "C"]) expect(d.records[rt]).toBeDefined();
});
```

- [ ] **Step 4: Run** `bun test scripts/atlas/tiger/dictionaries.test.ts`. Expected: PASS. Also check each record's `length` against the first record of the matching Middlesex file (`unzip -p … | head -1 | wc -c`, minus the line ending).
- [ ] **Step 5: Commit** — `docs(atlas-build): transcribe the 1999/2002/2003/2005 TIGER/Line dictionaries`.

### Task 13: Layout families, with no change to any existing disc

**Files:**
- Modify: `scripts/atlas/tiger/layouts.ts`, `reader.ts`, `county.ts`, `fixture.ts`, `datum.ts`, `build-tiger-edition.mjs` (`TYPES` moves to `layouts.ts`)

**Interfaces:**
- Produces (`layouts.ts`):
  ```ts
  export type Vintage = 1992 | 1999 | 2000 | 2002 | 2003 | 2005 | 2006;
  export type LayoutFamily = "F92" | "L99" | "L02";
  export const FAMILY: Record<Vintage, LayoutFamily>; // 1992 F92; 1999, 2000 L99; 2002, 2003, 2005, 2006 L02
  export const RELEASE_TYPES: Partial<Record<Vintage, readonly RecordType[]>>; // record types read; 1992/2000/2006 as today
  export function layoutFor(type: RecordType, vintage: Vintage): Layout;
    // family table, then per-release overrides; throws `TIGER/Line <v> has no transcribed layout for RT<t>` when absent
  ```
  `county.ts` gains `RELEASE_RULES: Partial<Record<Vintage, { names: "NAM" | "C"; imputeFlags: readonly string[] | null; excludeFlag: string | null }>>`, with the existing 1992/2000/2006 behavior moved unchanged into rows. Every `vintage === 2006` / `vintage === 1992` branch in `layouts.ts`, `reader.ts` and `county.ts` becomes a lookup. `rtcYearUsed` is unchanged. In this task the new years have no rows: every lookup for them throws.

- [ ] **Step 1: Write the failing test** in `reader.test.ts`: `test("a release with no transcribed layout throws on lookup", () => expect(() => layoutFor("1", 2002)).toThrow(/no transcribed layout/))`. Also check that `FAMILY` assigns each vintage as listed.
- [ ] **Step 2: Run** `bun test scripts/atlas/tiger/reader.test.ts`. Expected: FAIL.
- [ ] **Step 3: Refactor.**
- [ ] **Step 4: Run** `bun test scripts/atlas/tiger apps/atlas/tiger`. Expected: PASS. Rebuild CT 1992, 2000 and 2006 statewide exactly as in Task 10, and run `compare-pin` on each. Expected: `identical` three times, with the 1992 sha256 equal to the committed fixture's.
- [ ] **Step 5: Commit** — `refactor(atlas-build): TIGER layouts by family; existing discs unchanged`.

### Task 14: 1999 (family L99)

**Files:**
- Modify: `layouts.ts` (1999 overrides), `county.ts` (`RELEASE_RULES[1999]`), `fetch-ct-fixture.mjs`, `fixture.ts`, `reader.test.ts`, `county.test.ts`, `dictionaries.test.ts`, `apps/atlas/tiger/classes.test.ts`
- Create: `test-fixtures/tiger/09007/1999/*.gz`

**Interfaces:**
- Consumes: `dictionaries/1999.json` (Task 12), `layoutFor` and `RELEASE_RULES` (Task 13).
- Produces: `layoutFor(t, 1999)` for every type in `RELEASE_TYPES[1999]` (`["1","2","4","5","6","7","C"]` unless the dictionary lists differently), with columns copied from the dictionary. `recordFileName(t, 1999, …)` follows the member names inside the Middlesex zip. `RELEASE_RULES[1999]` comes from the dictionary's impute flags.

- [ ] **Step 1: Fetch the fixture.** `fetch-ct-fixture.mjs` gains 1999 (from the NAS mirror; `--mirror`). Commit `TGR09007.RT*.gz` (gzip -9).
- [ ] **Step 2: Write the failing tests.**

```ts
test("every 1999 layout field is in the 1999 dictionary, same columns", () => {
  for (const t of RELEASE_TYPES[1999]!) {
    const L = layoutFor(t, 1999), D = dictionary(1999).records[t]!;
    expect(L.length).toBe(D.length);
    for (const [name, f] of Object.entries(L.fields)) {
      const d = D.fields.find((x) => x.name === (DICTIONARY_NAME[name] ?? name)); // DICTIONARY_NAME: reader name → dictionary name where they differ (e.g. COUSUBL ↔ the 1999 name)
      expect(d, `${t}.${name} is not in the dictionary`).toBeDefined();
      expect([d!.begin, d!.end]).toEqual([f.begin, f.end]);
    }
  }
});
test("Middlesex 1999 record counts per type", ...);           // the counts read from the fixture, pinned
test("one hand-checked chain", ...);                         // Cow Hill Rd, TLID 113891510 if it is filed in 1999; else the first A4 chain of RT1, checked field by field against the raw line
test("strict reader failures", ...);                         // a short line, a non-numeric TLID, an unknown CFCC
test("every A code in the 1999 dictionary is known to classes.ts", ...); // a code outside KNOWN: stop and report for a ruling
```

- [ ] **Step 3: Run** `bun test scripts/atlas/tiger/reader.test.ts scripts/atlas/tiger/county.test.ts scripts/atlas/tiger/dictionaries.test.ts apps/atlas/tiger/classes.test.ts`. Expected: FAIL.
- [ ] **Step 4: Implement** the layouts and rules from the dictionary.
- [ ] **Step 5: Run** the tests. Expected: PASS. Run the Task 10 pins. Expected: `identical`.
- [ ] **Step 6: Commit** — `feat(atlas-build): read TIGER/Line 1999`.

### Task 15: 2002, 2003 and 2005 SE (family L02)

**Files:** the same as Task 14, for 2002, 2003 and 2005 (fixtures under `test-fixtures/tiger/09007/{2002,2003,2005}/`).

**Interfaces:**
- Consumes: `dictionaries/{2002,2003,2005}.json`, the L02 family table (2006's layouts are the starting point only where a dictionary prints the same columns), and `RELEASE_RULES`.
- Produces: `layoutFor(t, y)` and `RELEASE_RULES[y]` for each of the three years. A field that moved in a year is a per-release override, never a family edit that would touch 2006.

- [ ] **Step 1: Fetch** the three fixtures from the NAS mirror (Task 11 mirrors CT for each year first) and commit them.
- [ ] **Step 2: Write the failing tests**, the Task 14 set for each year in a `for (const y of [2002, 2003, 2005])` loop. Add one more test: 2006's layouts are unchanged (`layoutFor(t, 2006)` deep-equals a snapshot taken before this task).
- [ ] **Step 3: Run** the same test files. Expected: FAIL.
- [ ] **Step 4: Implement.** If RT1's place, cousub or coordinate columns moved in 2002, they are overrides with their page cited in a comment.
- [ ] **Step 5: Run** the tests. Expected: PASS. Run the Task 10 pins. Expected: `identical`.
- [ ] **Step 6: Commit** — `feat(atlas-build): read TIGER/Line 2002, 2003 and 2005 SE`.

### Task 16: Build and workflow support for the new years

**Files:**
- Modify: `scripts/atlas/build-tiger-edition.mjs` (years, `--mirror`, `--source uchicago`, listing-derived paths, `source` recorded in `<iso>.json`), `.github/workflows/atlas-vintage-disc.yml`, `.claude/rules/ci-workflows.md` (audit entry), `.claude/rules/disc-packages.md` (mirror section: the NAS root, UChicago first, the oracle)

**Interfaces:**
- Consumes: `SourceYear`, `Source` and the UChicago archive (Task 11), and `RELEASE_TYPES` (Task 13).
- Produces:
  - `build-tiger-edition.mjs --year 1992|1999|2000|2002|2003|2005|2006`. `--mirror <root>` is `--source dir:<root>`, and `--source uchicago` reads R2 directly (CI path; no oracle).
  - `<iso>.json` gains `source: "census" | "uchicago" | "dir"`. `compare-pin` ignores `source`.
  - Workflow:
    - `year` options become `["1992","1999","2000","2002","2003","2005","2006","all"]`, with "all" expanding to all seven, still at `max-parallel: 1`.
    - A new input `source` (`type: choice`, options `["uchicago","census"]`, default `uchicago`) is passed as `--source`.
    - `publish` stays default `false`.
    - The header comment notes that 1999–2005 memory in the 4,500 MiB container is unmeasured.

- [ ] **Step 1: Write the failing test** in `scripts/atlas/tiger/sources.test.ts`: `parseSource("uchicago")` → `{ kind: "uchicago" }`, and `parseSource` of `--mirror`'s value → `{ kind: "dir", path }`.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the test (PASS) and `bun scripts/check-workflow-paths.mjs`. Then build CT 2002 with `--states 09 --max-zoom 12 --mirror /Volumes/mediaz/Data/GIS/tiger-sources`. Expected: exit 0 and a `<iso>.json` with `year: 2002`. Run the Task 10 pins. Expected: `identical`.
- [ ] **Step 5: Commit** — `feat(atlas-build): build 1999–2005 SE editions; workflow years and source`.

### Task 17: Statewide CT checks, then the catalog and registry rows

**Files:**
- Create: `scripts/atlas/tiger/oracle-iso.ts`, `scripts/atlas/tiger/sanity-report.ts`
- Modify: `scripts/atlas/tiger/routing-fixture.ts` (factor `routingFixtureFromIso(iso: Uint8Array): Promise<{ meta, fixture }>` out of `oracle.test.ts`), `oracle.test.ts` (use it), `apps/atlas/catalog.ts`, `sdk/system/packages/internal/registry.ts`, `apps/atlas/help.md`

**Interfaces:**
- Produces:
  - `bun scripts/atlas/tiger/oracle-iso.ts <iso> [--pairs 150] [--far 30000]`. It runs `runOracle` with the statewide test's options, prints `reportLines`, and exits 1 on any `mixed`, `misses` or `noRouteBudget` entry.
  - `bun scripts/atlas/tiger/sanity-report.ts <iso.json>…` prints one row per edition: year, road chains (the sum of `counts.byCfcc` over codes starting with A or P), `parts.graph` bytes and `counts.addressEntries` per state. It marks `CHECK` on any value that differs by more than 20% from the previous year's.
  - Catalog rows `atlas-1999`, `atlas-2002`, `atlas-2003` and `atlas-2005`: kind `tiger-rt`, datum NAD83, routable, addresses, detail streets, `released` from each dictionary's `source.released`, note `null`. Sources are `TIGER/Line 1999`, `TIGER/Line 2002`, `TIGER/Line 2003` and `TIGER/Line 2005 Second Edition`, and labels follow `<year> Edition`.
  - Registry rows in the existing atlas-year shape: `channel: true`, `url …/packages/atlas-<y>/1.iso`, `bytes: 0`, zero sha256, `version: 1`, `title: "Atlas USA <y>"` and `volumeName: "Atlas Data <y>"`.
  - The Help "Map editions" list names all seven years. 2005's card shows the 2005 First Edition reason as its note (Task 6 rule).

- [ ] **Step 1: Build CT statewide** for 1999, 2002, 2003 and 2005 (`--states 09 --max-zoom 12 --mirror <NAS>`), saving each to `$TMPDIR/ct/`.
- [ ] **Step 2: Run the oracle.** Run `oracle-iso` on 2002 with `--pairs 150`, then on 1999, 2003 and 2005 with `--pairs 40`. Expected: exit 0 each time, with zero misses. A miss stops the task; the bar is never loosened.
- [ ] **Step 3: Run** `sanity-report` over the seven CT `<iso>.json` files (the three pins and the four new builds). Read every `CHECK` line, and explain each one in the task report or stop.
- [ ] **Step 4: Write the failing test.** `catalog.test.ts`'s derived-list test now expects the seven ids. Run it: FAIL.
- [ ] **Step 5: Add** the catalog and registry rows and the Help lines. Run `bun test apps/atlas scripts/atlas/tiger/oracle.test.ts`. Expected: PASS.
- [ ] **Step 6: Verify in the browser.** The timeline shows hollow ticks for 1999/2002/2003/2005. 2005 has a tick and no hatch, with its note. The 2002 card reads `Not published yet`, offers no Install, and the map shows no roads. Install the CT 2002 build through the `atlas-editions-shot.mjs` install path: the tick turns solid, Hartford → New Haven routes, and Play steps 1992 → 2002 → 2006 when those three are installed.
- [ ] **Step 7: Commit** — `feat(atlas): the 1999, 2002, 2003 and 2005 editions join the catalog`.

### Task 18: National builds (controller, local, no publish)

The controller runs this by hand. It is not a subagent task.

- [ ] **Step 1: Mirror nationally.** For each new year, run `bun scripts/atlas/tiger/mirror.mjs --year <y> --states all --mirror /Volumes/mediaz/Data/GIS/tiger-sources`. The oracle runs at the end, and any `STOP` halts that year.
- [ ] **Step 2: Build nationally.** For each year, run `ATLAS_PROGRESS=$TMPDIR/atlas-<y>.log bun scripts/atlas/build-tiger-edition.mjs --year <y> --states all --mirror …`. Record the ISO size, sha256, wall time and peak RSS from `<iso>.json`.
- [ ] **Step 3: Run** `sanity-report` over all seven national `<iso>.json` files (fetch the existing three from their channel `latest.json` digests, or from earlier local builds). Explain every `CHECK`.
- [ ] **Step 4: Record and stop.** Put the sizes and checks in the PR body and the blog post. **Stop: publishing waits for the owner's go-ahead, edition by edition** (the subset rule). After a go-ahead, the publish is the workflow with `year=<y> source=uchicago publish=true`, or rclone from the local build per `disc-packages.md`, each first publish with `--no-check-dest`.
- [ ] **Step 5: Open the phase 1 PR** with the blog post, the four gates green and timeline screenshots. It merges only after the owner publishes the four discs, or says to merge anyway (ruling 10).

---

## Self-review notes

- **Spec coverage.**
  - Catalog, `MISSING_EDITIONS` and the catalog test: Task 1.
  - Stored `{ map, year }`, migration and keeping `edition`: Task 2.
  - The no-road state and the non-routable rule: Task 3.
  - Slider marks and scale in both renderers, plus the Timeline fallback: Tasks 4–5.
  - Piecewise axis, 6 px rule and card: Task 6.
  - Segmented control, cursor, keyboard, Install only in the card, peers, settle switching and the status bar: Task 7.
  - Drive the year (Play, a route cached per edition, sequential release): Task 8.
  - iso-builder triggers and the stale path: Task 9.
  - Help for the timeline and missing years: Tasks 1, 7 and 17.
  - Phase 1 pins: Task 10. Mirror and oracle: Task 11. Dictionaries: Task 12. Families: Task 13. The four years: Tasks 14–15. Build and workflow: Task 16. CT oracle and rows: Task 17. National builds: Task 18.
- **Deliberately not here:**
  - Compare with and the matcher (Time project);
  - overlay filtering by year (phase 2);
  - the 2000-era 1% diff (Ruling 4 of the spec's decisions keeps `tiger2k`; the diff runs with the Time project's matcher);
  - NHPN/DIME/shapefile years.
