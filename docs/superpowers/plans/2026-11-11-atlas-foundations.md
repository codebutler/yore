# Atlas Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Project 1 of the Atlas roadmap — measured performance, dock panels (Find, Directions, Pins, Layers, Itinerary, Overview), directions with a typed stop list on the built-in map and Detailed, the itinerary table and strip-map ribbon with real highway shields, measure/radius, scale bar, saved views, keyboard, read-aloud, label and toolbar fixes.

**Architecture:** Pure, headless, `bun test`-ed modules beside `apps/atlas/` hold the data model (road network, router, itinerary, stops, search index, perf recorder); routing runs in a module worker; `view.ts` composes a `DockLayout` of panel modules that are UI-only; `map-canvas.ts` stays the engine (projection, pointer, draw steps) and `map-worker.ts` paints. One generic toolkit addition: a styled-text **badge run** (an icon with a short label set inside it), realized in DOM and Skia.

**Tech Stack:** TypeScript (no build step), `sdk/gui` toolkit, Solid-style signals, CanvasKit painter workers, Bun tests, agent-browser for verification.

**Spec:** `docs/superpowers/specs/2026-11-11-atlas-directions-design.md` (read it first; this plan covers its **Foundations** project only).

## Global Constraints

- One visible place per action or setting; keys and the command palette may also reach a command (spec, Anti-goals).
- No mode buttons; panning is the only map mode.
- Toolbar holds exactly `atlas.zoom-in`, `atlas.zoom-out`, `atlas.fit-route`.
- Route totals appear only in the Directions summary box.
- Every drive time is labelled "est."; the Directions panel shows the edition's data-limits line.
- Natural Earth junction rule: endpoints within 50 m are one node; an endpoint within 50 m of another road's interior is a T-junction except onto `level: Interstate` or `expressway: 1`; mid-line crossings are never junctions. Measure 25/50/100 m before fixing 50.
- Speeds (est.): NE Interstate or expressway 65 mph, other Major Highway 55, Beltway 55, Secondary Highway 45, Road 35, Ferry 10.
- Name/route change penalty ≈ 2 min.
- Expensive work (>~50 ms) runs in a worker (`.claude/rules/workers.md`); routing always does.
- Apps are DOM-free; no cross-app or `internal/` imports; native toolkit rules in `.claude/rules/gui-apps.md`; colours are theme tokens.
- Shared layers (toolkit, renderers) never know about Atlas or highways.
- Disc workflows become `workflow_dispatch`-only; never publish to R2 (Eric's go-ahead needed).
- Perf budgets: no main-thread task > 50 ms during pan/zoom; draw p95 < 16 ms main thread on the built-in map. Headless numbers are labelled SwiftShader; Eric's machine run is the gate.
- Debug flags: `localStorage["yore.atlas.perfDebug"]="1"` → `[atlas-perf]` + `yoreAtlasPerf.dump()`; `yore.atlas.routeDebug` → `[atlas-route]`.
- Before each commit that touches code: `bun run lint && bun run format:check`; before pushing: all four gates (`bun run typecheck`, `bun run test`) — targeted `bun test <paths>` locally while iterating.
- Stage files by explicit path; never `git add -A`.

## Review Focus

1. A stop typed as a place that matches several cities ("Springfield") — the field must offer the choices, never silently pick one. Test in Task 9.
2. Two stops that snap to the same point, or a stop on a road with no connection (an island segment) — "No route between B and C" naming the stops, not a crash or a straight line. Test in Task 6.
3. Pan/zoom while a route request is in flight, and editing stops faster than routes return — only the latest request's result is shown. Test in Task 8.
4. A route crossing a state line exactly on a vertex, or along a border road — one crossing row, not two or zero. Test in Task 7.
5. Window resized very small with every panel open — panels keep their minimum widths, the map keeps ≥ 200 px, nothing overlaps. Checked in Task 22's browser run.

---

## File map

| File | Responsibility |
|---|---|
| `apps/atlas/perf.ts` (+test) | Pure perf recorder: spans, per-draw records, percentiles, dump |
| `apps/atlas/network.ts` (+test) | Build the routable network from Natural Earth roads (junction rule) |
| `apps/atlas/router.ts` (+test) | Snap, binary-heap A*, weights, avoid options, oracle |
| `apps/atlas/itinerary.ts` (+test) | Legs, instructions, headings, states, overnights, times |
| `apps/atlas/route-worker.ts`, `route-client.ts` (+test) | Off-thread routing + latest-wins client |
| `apps/atlas/stops.ts` (+test) | Stop list model, reverse, optimize, trip settings |
| `apps/atlas/search-index.ts` (+test) | Find index: cities, highways, pins, coordinates |
| `apps/atlas/shields.ts` (+test) | Route kind → shield badge run + spoken label |
| `apps/atlas/panels/*.ts` | find, directions, itinerary, ribbon, layers, pins, overview — UI only |
| `apps/atlas/ribbon-worker.ts` | Strip-ribbon painter |
| `apps/atlas/view.ts` | DockLayout, commands, toolbar, status bar |
| `apps/atlas/map-canvas.ts`, `map-worker.ts`, `map-frame.ts` | Engine: draw, menu, drags, overlays |
| `sdk/gui/styled-text.ts`, `sdk/platform/renderer/dom/dom-styled-text.ts`, Skia paragraph/painter | Badge run |
| `img/icons/yore/shield-{interstate,us,state}.svg`, `css/icons.css` | Shield glyphs |
| `scripts/build-mapdata.mjs`, `scripts/build-atlas-data-iso.mjs`, `scripts/atlas/bench-atlas.mjs`, `scripts/atlas/measure-junctions.mjs` | Data + tooling |

---

### Task 1: Perf recorder and instrumentation

**Files:**
- Create: `apps/atlas/perf.ts`, `apps/atlas/perf.test.ts`
- Modify: `apps/atlas/map-canvas.ts` (wrap `draw()`, tile refresh, `post`), `apps/atlas/map-worker.ts` (time paint, post back `{ paintMs }`)

**Interfaces:**
- Produces: `createPerfRecorder(now: () => number): PerfRecorder` with `begin(trigger: DrawTrigger): DrawSpan`, `DrawSpan.mark(phase: "tiles"|"project"|"steps"|"post")`, `DrawSpan.end(extra: { vertices: number; bytes: number })`, `paint(ms: number)`, `summary(): PerfSummary` (`{ draws, p50, p95, max, longestMain, paintP95, byTrigger }`), `records(): DrawRecord[]` (ring buffer, 500). `type DrawTrigger = "pan"|"zoom"|"tile"|"overlay"|"route"|"resize"|"theme"|"other"`.
- Global when flag on: `yoreAtlasPerf.dump()` returns `summary()` plus last 50 records.

- [ ] **Step 1: Write failing tests** — `perf.test.ts`: `"phases sum to the draw's main-thread time"` (fake clock 0,2,5,9,10 → `{tiles:2,project:3,steps:4,post:1, mainMs:10}`); `"p95 over 100 draws"` (draws 1..100 ms → `p95 === 95`); `"ring buffer keeps the newest 500"`; `"byTrigger counts"`.
- [ ] **Step 2: Run** `bun test apps/atlas/perf.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `perf.ts`**; wire into `map-canvas.ts` so every `draw()` call passes its trigger (callers: pointer move → `pan`, wheel/zoom → `zoom`, tile `onLoad` → `tile`, overlay → `overlay`, route → `route`, resize → `resize`). Flag `yore.atlas.perfDebug` gates logging and the global; recording itself is always cheap (no allocation per vertex).
- [ ] **Step 4: Run** tests → PASS; open Atlas in agent-browser with the flag, pan, `eval yoreAtlasPerf.dump()` → non-empty `byTrigger.pan`.
- [ ] **Step 5: Commit** `feat(atlas): flag-gated draw perf recorder`.

### Task 2: Benchmark script and baseline

**Files:**
- Create: `scripts/atlas/bench-atlas.mjs`

**Interfaces:**
- Consumes: Task 1 global.
- Produces: `bun scripts/atlas/bench-atlas.mjs --url <base> [--session <id>] [--out <json>]` → runs, per scenario, a fixed sequence through agent-browser (open with `?user=Bench&saver=0&welcome=0`, set `yore.atlas.perfDebug=1`, open Atlas via `/scripts/e2e/agent-open.ts`, drive raw CDP mouse drags and wheel per `reference_agent_browser_wheel_pointer_cdp` memory) and prints a table of p50/p95/max/longestMain/paintP95/framesShown÷drawn plus the environment (`renderer`, cores, dpr, GL vendor).
- Scenarios: `cold-open`, `pan-sweep-base`, `zoom-sweep-base`, `pan-sweep-detailed` (skipped with a note when not installed), `pan-sweep-tiger-ct` (installs `test-fixtures/atlas-1992-ct.iso` via the e2e fixture path), `overlays-on`, `route-open` (after Task 14), `theme-switch`.

- [ ] **Step 1:** Write the script; it exits non-zero when any scenario recorded zero draws (no vacuous pass — freeze-diagnosis rule).
- [ ] **Step 2:** Run it on `origin/main` (reference worktree, `git worktree add /tmp/pc-ref origin/main`, second `dev-server.py` port) and on this branch; save both JSONs under `$TMPDIR`.
- [ ] **Step 3:** Commit the script `chore(atlas): pan/zoom benchmark harness`; record the baseline table in the PR description draft (`$TMPDIR/atlas-pr.md`).

### Task 3: Fix what the baseline names

**Files:** decided by the measurement (expected in `map-canvas.ts`, `map-worker.ts`, `tiled-source.ts`).

- [ ] **Step 1:** From Task 2's baseline, list the top three costs by total main-thread ms per scenario. Write them into `$TMPDIR/atlas-pr.md` with the numbers.
- [ ] **Step 2:** For each, write the change and re-run only its scenario. Candidates the spec names (check, don't assume): `draw()` runs synchronously per pointer move (route pan/zoom through the existing rAF `scheduleDraw` coalescing); every vertex re-projected each frame (cache world-space flat arrays per dataset once, transform in the worker with a view matrix); main-thread `decodeTile` (move to a worker); full-frame clone per draw (post only changed layers).
- [ ] **Step 3:** Keep a change only if its scenario improves and no other scenario regresses > 5%. Record before/after.
- [ ] **Step 4:** `bun test apps/atlas` PASS; commit each kept fix separately `perf(atlas): <what> (<scenario> p95 X→Y ms)`.

### Task 4: Rebuild `us.json` with full road attributes

**Files:**
- Modify: `scripts/build-mapdata.mjs`, `apps/atlas/us.json`
- Create: `scripts/build-mapdata.test.js`

**Interfaces:**
- Produces: each road in `us.json`: `{ pts, name, type, lvl, toll?: 1, xw?: 1, alt?: string }` where `lvl ∈ "I"|"US"|"S"|"O"|"F"` (Interstate, Federal, State, Other/None/U/C, Ferry), `type` unchanged strings, now including `"Secondary Highway"`, `"Road"`, `"Bypass"`, `"Ferry Route"`.

- [ ] **Step 1: Failing test** — `"keeps level, toll, expressway and alt name"`: run the script's exported `convertRoads(features)` on three hand-written NE features (an Interstate expressway, a toll Federal road, a Ferry Route) and assert the exact output objects above.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Export `convertRoads`; keep Secondary Highways and ferries; use `sov_a3 === "USA"` plus the existing bbox.
- [ ] **Step 4:** Regenerate from a fresh download (`bun scripts/atlas/fetch-sources.mjs $TMPDIR/ne` — NE file already fetched at `$TMPDIR/atlas-src/ne/roads.json` may be reused). Write a diff report (counts per layer old→new, size old→new, any state/lake/city changes) into `$TMPDIR/atlas-pr.md`. If `us.json` exceeds 1.5 MB, split roads into `apps/atlas/us-roads.json` loaded by `loadBase()` in parallel.
- [ ] **Step 5:** Tests PASS; Atlas still draws (agent-browser screenshot); commit `feat(atlas): us.json keeps route kind, toll, expressway, secondary highways`.

### Task 5: Road network with the junction rule

**Files:**
- Create: `apps/atlas/network.ts`, `apps/atlas/network.test.ts`, `scripts/atlas/measure-junctions.mjs`
- Modify: `apps/atlas/store.ts` (delete `buildRoadGraph`/`nearestGraphNode`/`findRoute` and their tests once Task 6 lands)

**Interfaces:**
- Produces:
  ```ts
  type RouteKind = "I" | "US" | "S" | "O" | "F";
  interface NetRoad { pts: [number, number][]; name: string; type: string; lvl: RouteKind; toll: boolean; expressway: boolean; alt?: string }
  interface Edge { from: number; to: number; meters: number; road: number; seg: [number, number] } // seg = pts index range
  interface Network { nodes: Float64Array /* lon,lat pairs */; edges: Edge[]; out: Uint32Array /* CSR offsets */; roads: NetRoad[] }
  function buildNetwork(roads: NetRoad[], opts: { joinMeters: number }): Network
  function limitedAccess(r: NetRoad): boolean // lvl === "I" || expressway
  ```
  Edges are directed pairs (both directions; no one-way data). Interior split points come from T-junctions.

- [ ] **Step 1: Failing tests** — `"endpoints within 50 m join"`, `"endpoints 60 m apart do not"`, `"T-junction splits the other road"`, `"no T-junction onto an Interstate"`, `"no T-junction onto expressway"`, `"mid-line crossing is not a junction"` (two crossing lines, no shared endpoints → 0 shared nodes), `"edge meters are haversine sums"` (1° of latitude ≈ 111,195 m ± 1).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with a spatial grid (cell ≈ joinMeters) for endpoint and segment proximity; nodes deduped by union-find.
- [ ] **Step 4:** `measure-junctions.mjs` prints, for 25/50/100 m on real `us.json`: node count, joined pairs, T-junctions, connected components and largest component share. Run it; record the table; keep 50 unless the numbers show a fault (e.g. largest component < 95% at 50 but ≥ 99% at 100) — then change `joinMeters` and note why in the spec's Calls list.
- [ ] **Step 5:** Tests PASS; commit `feat(atlas): routable network from Natural Earth with the junction rule`.

### Task 6: Router

**Files:**
- Create: `apps/atlas/router.ts`, `apps/atlas/router.test.ts`

**Interfaces:**
- Consumes: Task 5.
- Produces:
  ```ts
  interface Snap { edge: number; t: number; lon: number; lat: number; meters: number } // projected point on nearest routable edge
  function snap(net: Network, lon: number, lat: number): Snap | null
  type Objective = "quickest" | "shortest";
  interface RouteOptions { objective: Objective; avoidTolls: boolean; avoidFerries: boolean }
  interface PathResult { edges: number[]; meters: number; seconds: number } // seconds are estimates
  function route(net: Network, a: Snap, b: Snap, o: RouteOptions): PathResult | null
  function speedMph(r: NetRoad): number // table in Global Constraints
  const CHANGE_PENALTY_S = 120;
  ```
  A* with a binary heap; heuristic = straight-line distance ÷ 65 mph for quickest, distance for shortest. Avoid = edges on toll/ferry roads cost ∞ (route fails rather than using them).

- [ ] **Step 1: Failing tests** — tiny hand-built networks: `"shortest takes the shorter road"`, `"quickest takes the faster road"`, `"avoid tolls"`, `"avoid ferries"`, `"change penalty prefers staying on one road at equal time"`, `"snap projects onto the segment interior"`, `"disconnected stops return null"` (Review Focus 2), `"same snap returns zero-length path"`.
- [ ] **Step 2: Oracle test** `"A* equals Dijkstra on us.json"`: load `apps/atlas/us.json`, build the network, 200 fixed pseudo-random city pairs (seeded), assert identical cost to a plain textbook Dijkstra (in the test file) for both objectives.
- [ ] **Step 3:** Run → FAIL; implement; run → PASS. Assert the full oracle runs under the CI test timeout (split into batches if needed).
- [ ] **Step 4:** Commit `feat(atlas): A* router with objectives, avoid options, segment snapping`.

### Task 7: Itinerary model

**Files:**
- Create: `apps/atlas/itinerary.ts`, `apps/atlas/itinerary.test.ts`

**Interfaces:**
- Consumes: Tasks 5–6; `us.json` states (rings) and cities.
- Produces:
  ```ts
  type StepKind = "depart" | "continue" | "bear" | "turn" | "sharp" | "exit" | "merge" | "state" | "stop" | "overnight" | "arrive";
  interface Step { kind: StepKind; side?: "left" | "right"; road?: RoadRef; toward?: string; near?: string; state?: string; heading: Compass8; legMeters: number; totalMeters: number; clock: number /* epoch ms */; path: [number, number][] }
  interface RoadRef { kind: RouteKind; number?: string; name: string } // number from name/alt when numeric
  interface Itinerary { steps: Step[]; meters: number; seconds: number; days: number; states: string[]; gallons: number; fuelCost: number }
  function buildItinerary(net: Network, legs: PathResult[], stops: ResolvedStop[], ctx: { states: StateRing[]; cities: City[]; trip: TripSettings }): Itinerary
  const VERB_DEGREES = { continue: 20, bear: 60, turn: 135 } // > 135 sharp
  ```
  Exit/merge: Natural Earth has no ramps — "exit" is used when leaving a limited-access road onto a non-limited one, "merge" for the reverse.
- [ ] **Step 1: Failing tests** — `"collapses same-road edges into one step"`, `"verb by angle"` (19°/21°/59°/61°/134°/136°), `"exit and merge on limited-access changes"`, `"heading 8 points"`, `"toward = next city ahead along route"`, `"state crossing row once at a vertex on the line"` (Review Focus 4), `"overnight inserted when hours/day passes"`, `"clock times from departure"`, `"fuel = miles / mpg × price"`, and known-answer `"SF→Denver→Chicago"` asserting the step road sequence `[I-80 … I-25 …]`, state list `[California, Nevada, Utah, Wyoming, Colorado, Nebraska, Iowa, Illinois]`, total miles within 2% of 2,258 (Directions mockup) — adjust the reference only after checking the route on the map by eye and recording why.
- [ ] **Step 2:** Run → FAIL; implement; → PASS. Commit `feat(atlas): itinerary model — legs, verbs, states, overnights, fuel`.

### Task 8: Route worker and latest-wins client

**Files:**
- Create: `apps/atlas/route-worker.ts`, `apps/atlas/route-client.ts`, `apps/atlas/route-client.test.ts`

**Interfaces:**
- Produces: `createRouteClient(spawn: () => WorkerLike): RouteClient` with `plan(req: PlanRequest): Promise<PlanResult | Superseded>` where `PlanRequest = { edition: string; stops: { lon: number; lat: number }[]; options: RouteOptions; trip: TripSettings; roundTrip: boolean }`, `PlanResult = { itinerary: Itinerary; failedLeg?: number }`, and `optimize(stops): Promise<number[]>` (Task 9's algorithm, run in the worker). Protocol `{ id, ...}` → `{ id, result }|{ id, error }`; on worker error reject in-flight, terminate, respawn next call (workers rule). The worker loads `us.json` (or the Detailed shards) itself.
- [ ] **Step 1: Failing test** `"an older plan resolves Superseded once a newer one is sent"` and `"worker death rejects in-flight and respawns"` with a fake worker.
- [ ] **Step 2:** → FAIL; implement; → PASS. **Step 3:** Commit `feat(atlas): off-thread routing with latest-wins requests`.

### Task 9: Stops, trip settings, optimize

**Files:**
- Create: `apps/atlas/stops.ts`, `apps/atlas/stops.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type StopSource = { kind: "place"; query: string } | { kind: "point"; lon: number; lat: number; label: string };
  interface Stop { id: string; source: StopSource; resolved: ResolvedStop | null; candidates: Candidate[] }
  interface ResolvedStop { lon: number; lat: number; label: string }
  interface TripSettings { departHour: number; departMinute: number; mpg: number; fuelPrice: number; hoursPerDay: number }
  const DEFAULT_TRIP: TripSettings = { departHour: 8, departMinute: 0, mpg: 24, fuelPrice: 1.98, hoursPerDay: 8 };
  function createStops(): StopsModel // signals: stops, add(at?), remove(id), move(id, index), reverse(), setSource(id, src), resolve(id, index) 
  function optimizeOrder(dist: (i: number, j: number) => number, n: number): number[] // keeps first and last; nearest-neighbour + 2-opt
  ```
  Trip settings persist via `sdk/system/prefs.ts` under `atlas.trip`.
- [ ] **Step 1: Failing tests** — `"new stop list has A and B empty"`, `"reverse"`, `"move"`, `"ambiguous place keeps candidates and stays unresolved"` (Review Focus 1: "Springfield" → ≥ 3 candidates, `resolved === null`), `"optimize keeps ends and beats input order on a zig-zag"`, `"optimize is a no-op for ≤ 3 stops"`.
- [ ] **Step 2:** → FAIL; implement; → PASS; commit `feat(atlas): stop list model, trip settings, optimize`.

### Task 10: Search index

**Files:**
- Create: `apps/atlas/search-index.ts`, `apps/atlas/search-index.test.ts`
- Modify: `apps/atlas/store.ts` (delete `matchCities`/`bestCityMatch`, suggestion signals)

**Interfaces:**
- Produces: `buildSearchIndex(src: { cities: City[]; roads: NetRoad[]; pins: Pin[] }): SearchIndex`; `search(index, query: string, limit = 50): SearchResult` → `{ groups: { kind: "cities"|"highways"|"pins"|"coordinates"; items: Hit[] }[]; total: number }`, `Hit = { id: string; label: string; detail: string; marks: number[]; lon: number; lat: number; extent?: [number, number, number, number] }`. Ranking `fuzzyFilter` from `sdk/std/fuzzy.ts`; ties by population. Coordinates: `/^\s*(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)\s*$/` within the US bbox. Highways grouped by `RoadRef` display ("I-80"), one hit per highway per state.
- [ ] **Step 1: Failing tests** — `"spring finds Colorado Springs first by population among Springs"`, `"marks the matched characters"`, `"I-80 groups as one highway per state"`, `"coordinates row"`, `"out-of-bbox coordinates give no row"`, `"empty query gives no groups"`.
- [ ] **Step 2:** → FAIL; implement; → PASS; commit `feat(atlas): Find index`.

### Task 11: Badge run (toolkit) and shield glyphs

**Files:**
- Modify: `sdk/gui/styled-text.ts` (+ its test), `sdk/platform/renderer/dom/dom-styled-text.ts`, `sdk/platform/renderer/skia-paragraph.ts`, `sdk/platform/renderer/skia-painter.ts`, `sdk/platform/renderer/glyph-layout.ts` as needed, Skia admission tests, `css/icons.css`, `scripts/build-icon-manifest.py` output
- Create: `img/icons/yore/shield-interstate.svg`, `shield-us.svg`, `shield-state.svg`; `apps/atlas/shields.ts` (+test)

**Interfaces:**
- Produces (toolkit, generic): `badge(icon: string, label: string, opts?: { spoken?: string }): Run` — an inline icon sized to the line's height × the icon's aspect, with `label` centred inside in the run's font at a size that fits (min 8 px; shrinks, never overflows), accessible text `spoken ?? label`. `plainText` yields `label`. Wren binding regenerated (`bun run build:wren-bindings`).
- Produces (Atlas): `shieldRun(r: RoadRef): Run | string` (`I` → `badge("shield-interstate", "80", { spoken: "Interstate 80" })`, `US` → `shield-us`/"US Route 30", `S` → `shield-state`/"State Route 1", else the road name as text).
- [ ] **Step 1: Failing tests** — `styled-text.test.ts`: `"badge plainText is its label"`, `"badge rejects a bad icon name"`; DOM renderer test: badge renders one element with the icon mask and the label text and `aria-label` = spoken; Skia: `skia-degradation`/admission test proves a badge run is painted, not refused or dropped; `shields.test.ts` for the three kinds and a name-only road.
- [ ] **Step 2:** → FAIL. **Step 3:** Draw the three 24×24 pixel glyphs (interstate shield outline, US badge, state oval) in the pixelarticons style; register `px-shield-*` and run `python3 scripts/build-icon-manifest.py`. Implement the run in both renderers.
- [ ] **Step 4:** Tests PASS; agent-browser screenshot of a `Text` with three badges in DOM and `?renderer=skia`, compared side by side. Commit `feat(gui): badge run — an inline icon with a label set inside it`.

### Task 12: Dock shell, toolbar, commands, status bar

**Files:**
- Modify: `apps/atlas/view.ts`, `apps/atlas/store.ts` (remove `AtlasMode`, `mode`, `query`, `suggestions`), `apps/atlas/map-canvas.ts` (remove `setMode`, `layersMenu`, `searchCities`, `searchEnter`, mode-dependent pointer branches), `apps/atlas/commands.test.ts`, `.claude/rules/gui-apps.md` (add Atlas to the DockLayout list)
- Create: `apps/atlas/panels/` (stub modules exporting `build<Name>Panel(ctx): Widget`)

**Interfaces:**
- Produces: `AtlasContext` (one object passed to every panel builder): `{ window, engine, stops: StopsModel, routeClient, plan: Signal<PlanResult | null>, selectedStep: Signal<number | null>, index: Signal<SearchIndex | null>, edition: Signal<string>, layers: LayerVisibility, dock: DockLayout }` defined in `apps/atlas/context.ts`.
- Layout: `dockLayout(dockSplit("x", [dockSplit("y", [dockTabs(["find","directions","pins"], "directions"), dockTabs(["layers","overview"], "layers")], [1, 300]), dockSplit("y", [dockCenter(), dockTabs(["itinerary"])], [1, 250])], [290, 1]))` with `itinerary` and `overview` closed via `closePanel`. `persistKey: "atlas.dock"`, `.floating()`.
- Commands: `atlas.zoom-in` (+/=), `atlas.zoom-out` (-), `atlas.fit-route` (disabled without a plan), `atlas.find` (mod+f: show/activate Find, focus field). Toolbar `["atlas.zoom-in","atlas.zoom-out","atlas.fit-route"]`. Status bar: coords · nearest road & town · scale "1 in ≈ N mi" · edition · `dock.panelsButton()`.
- [ ] **Step 1: Failing test** — update `commands.test.ts`: the toolbar defaults equal exactly the three ids; no command id starts with `atlas.mode-`; `atlas.find` has `mod+f`.
- [ ] **Step 2:** → FAIL; implement; → PASS. **Step 3:** agent-browser: toolbar strip height is 30–31 px (measure as in this session); screenshot. Commit `feat(atlas): dock layout, three-tool toolbar, Find command`.

### Task 13: Find panel

**Files:** Create `apps/atlas/panels/find.ts`. **Consumes:** Task 10, `AtlasContext`.

- [ ] **Step 1:** `SearchField({ magnifier: false })` → `search()`; dim count line "N matches · Enter goes to the first"; `ListView` with section header rows per group, `detail` and `marks`; Go To button at the bottom (the panel's only action; Enter and double-click do the same). Go To centres the map and opens the place callout (Task 18 provides `engine.showCallout(hit)`).
- [ ] **Step 2:** agent-browser: type "spring", arrow down twice, Enter → map centred on the third hit, callout shown; screenshot. Commit `feat(atlas): Find panel`.

### Task 14: Directions panel and Trip Settings

**Files:** Create `apps/atlas/panels/directions.ts`, `apps/atlas/panels/trip-settings.ts`. **Consumes:** Tasks 8–10, 11.

- [ ] **Step 1:** Stop rows: grip (`reorderable`), coloured letter (A `success`, last `danger`, middles `warn` tokens), place field with a suggestion `ListView` under it fed by `search()` (cities + pins + coordinates only), remove ×. Add Stop / Reverse / Optimize row. Route section: `Segmented` Quickest/Shortest; Avoid tolls; Avoid ferries; Round trip. Data-limits line: "Natural Earth map: no one-way or turn data; times are estimates." Get Directions (primary) — runs `routeClient.plan`; afterwards edits re-plan automatically, and the button stays as the explicit trigger for the first plan only (hidden once a plan exists — no duplicate). Summary box: "N mi · H h MM m est.", arrival + days, gallons · $fuel · K states. Ambiguous stop: row turns amber with "Choose a place" and the suggestion list open (Review Focus 1). Failed leg: "No route between B and C" under the summary (Review Focus 2).
- [ ] **Step 2:** Panel `menu`: Trip Settings… (a `customDialog` with the five `TripSettings` fields, validated: mpg 1–150, price 0–20, hours 1–24), Read Directions Aloud (Task 21), Clear Route.
- [ ] **Step 3:** agent-browser: type San Francisco / Denver / Chicago, Get Directions → summary within 2% of Task 7's known answer; reorder B↔C by drag → re-plan; screenshot. Commit `feat(atlas): Directions panel and Trip Settings`.

### Task 15: Itinerary panel and linking

**Files:** Create `apps/atlas/panels/itinerary.ts`. **Consumes:** Tasks 7, 11, 16.

- [ ] **Step 1:** `SplitView` (ribbon `slotPx: 190`, `persistKey: "atlas.itinerary"`) | `DataTable` columns `#`, Instruction (styled runs with `shieldRun`), Head, Leg mi, Total, Time; stop/state/overnight rows muted style. The panel opens (`dock.show("itinerary")`) when the first plan arrives.
- [ ] **Step 2:** Selecting a row sets `selectedStep`; the engine overdraws that step's `path` white; the ribbon scrolls to it; Enter / double-click zooms the map to the step's bounds; hovering the route on the map sets `selectedStep` (engine hit-test against step paths, 6 px).
- [ ] **Step 3:** agent-browser run of select → highlight → Enter; screenshot. Commit `feat(atlas): Itinerary panel linked to map and ribbon`.

### Task 16: Strip ribbon

**Files:** Create `apps/atlas/ribbon.ts` (pure layout, +test), `apps/atlas/ribbon-worker.ts`, `apps/atlas/panels/ribbon.ts`.

**Interfaces:**
- Produces: `layoutRibbon(it: Itinerary, height: number): RibbonItem[]` — items `{ y, kind: "stop"|"town"|"state"|"shield"|"junction", label, miles }` with a monotonic distance→y mapping that compresses gaps longer than 60 px of nothing to 60 px (spec: monotonic; exact rule builder's call — this is it).
- [ ] **Step 1: Failing tests** — `"y is monotonic in miles"`, `"no two labels overlap"`, `"state rule at the crossing's mileage"`, `"long empty stretch compressed to 60 px"`.
- [ ] **Step 2:** → FAIL; implement; worker draws with the Painter (ribbon band, mileage ticks, town ticks, dashed state rules, shield glyphs via the same `px-shield-*` images, junction branches, selection band from `selectedStep`); canvas `onClick` → nearest item's step. **Step 3:** → PASS; screenshot vs mockup `1-directions.png`. Commit `feat(atlas): strip-map ribbon`.

### Task 17: Layers panel and layer visibility

**Files:** Create `apps/atlas/panels/layers.ts`, `apps/atlas/layers.ts` (+test). Modify `map-canvas.ts`, `map-worker.ts`, `data-source.ts`.

**Interfaces:**
- Produces: `LayerVisibility` signals `{ interstates, highways, stateLines, water, cityLabels: "major"|"all"|"off", pins, route, scaleBar, terrainOpacity }` persisted under `atlas.layers`; the engine skips hidden step groups.
- [ ] **Step 1: Failing test** `layers.test.ts`: defaults all on, `cityLabels: "major"`, `terrainOpacity: 0.6`; persistence round-trip.
- [ ] **Step 2:** Panel: Edition radio list over `ROAD_SOURCES` with source and size/installed state and inline Install (existing `loadEdition` path); Overlays checks; Show checks with line-sample swatches; Opacity `Slider`. Remove the old menu entirely.
- [ ] **Step 3:** → PASS; agent-browser toggles each Show item and screenshots one off; commit `feat(atlas): Layers panel replaces the Map Layers menu`.

### Task 18: Map: right-click menu, callout, labels, flags and route dragging

**Files:** Modify `map-canvas.ts`, `map-worker.ts`, `map-frame.ts` (+`map-frame.test.ts`).

**Interfaces:**
- Produces on `AtlasEngine`: `showCallout(hit: Hit | { lon: number; lat: number }): void`, `nearestRoadAndTown(lon, lat): { road?: RoadRef; town?: string }`, `fitRoute(): void`, `zoomAt(dir)`, `setPlan(plan)`, `setSelectedStep(i)`, `panBy(dx, dy)`.
- [ ] **Step 1:** Right-click (`Canvas` context event → `openContextMenu`): dim header (`nearestRoadAndTown`), Route From Here, Route To Here, Add as Stop, —, Drop Pushpin…, What's Here?, Measure From Here, Draw Radius…, —, Center Map Here. Route From/To set stop A / last; Add as Stop inserts before last.
- [ ] **Step 2:** City labels: worker draws text on a `bgWindow` plate with a 1 px `fg(0.25)` border; test in `map-frame.test.ts` that the cities step carries plate colours as theme tokens, and a screenshot proves readable labels (the white-box bug).
- [ ] **Step 3:** Stop flags (lettered, pole) hit-testable; drag moves the stop (source becomes a point) and re-plans on release; dragging the route line inserts a via stop at the release point before the dragged leg's end.
- [ ] **Step 4:** agent-browser exercises every menu row and both drags (raw CDP pointer per memory); commit `feat(atlas): map context menu, callout, labels, stop and route dragging`.

### Task 19: Measure and radius

**Files:** Create `apps/atlas/measure.ts` (+test); modify `map-canvas.ts`.

- [ ] **Step 1: Failing tests** — `"path distance sums haversine"`, `"bearing of due east is 90°"`, `"radius circle points are radius from centre"`.
- [ ] **Step 2:** Measure: each click adds a point, readout floats near the last point ("12.4 mi · 087°, total 31.0 mi"), Escape ends; Draw Radius…: `promptDialog` for miles, circle drawn until Clear (map menu gets "Clear Measurements" while any exist). → PASS; commit `feat(atlas): measure distance and radius`.

### Task 20: Pins panel, saved views, overview inset, scale bar, keyboard

**Files:** Create `apps/atlas/panels/pins.ts`, `apps/atlas/panels/overview.ts`, `apps/atlas/views.ts` (+test); modify `map-canvas.ts`.

- [ ] **Step 1: Failing tests** `views.test.ts` — save/rename/delete/persist (`atlas.views` pref); `"scale bar picks 1/2/5×10ⁿ miles ≤ 120 px"`.
- [ ] **Step 2:** Pins panel: pins list (click go, F2 rename, Delete), Views section; menu: Save Current View…, Clear Pushpins. Overview: a small `Canvas` painter of the base map with the view rectangle, drag to pan. Scale bar + north arrow drawn lower-left (Layers › Show › Scale bar). Keyboard on the focused map: arrows pan 1/8 view, +/− zoom.
- [ ] **Step 3:** → PASS; screenshots; commit `feat(atlas): pins and saved views, overview inset, scale bar, keyboard`.

### Task 21: Read directions aloud

**Files:** Modify `apps/atlas/panels/directions.ts`; create `apps/atlas/speak.ts` (+test).

- [ ] **Step 1: Failing test** `"spoken text for a step uses spoken shield names"` (`"Stay on Interstate 80 east toward Cheyenne for 378 miles"`).
- [ ] **Step 2:** Menu row toggles reading via `createVoice()` from `sdk/system/speech.ts`; selects each step's row as it reads; stops on Clear Route, window close, or a second click. → PASS; commit `feat(atlas): read directions aloud`.

### Task 22: Detailed edition routing, disc workflow, help, verification, PR

**Files:** Modify `scripts/build-atlas-data-iso.mjs` (+test: roads keep the Task 4 fields), `.github/workflows/atlas-data-disc.yml` and `atlas-vintage-disc.yml` (drop `push:` triggers; keep `workflow_dispatch`), `.claude/rules/ci-workflows.md`/`disc-packages.md` (note manual-only), `apps/atlas/route-worker.ts` (load Detailed shards when edition `atlas-data`), `apps/atlas/help.md`, `blog/YYYY-MM-DD-*.md`.

- [ ] **Step 1:** Failing test for the Detailed builder keeping fields; implement; rebuild the local fixture disc; route on it in the browser.
- [ ] **Step 2:** Disc meta gets `format: 2`; a format-1 disc shows "Update for directions" in Layers and Directions (spec, Disc format).
- [ ] **Step 3:** Rewrite `help.md` for the new UI.
- [ ] **Step 4:** Full verification: enumerate every visible element from the spec per panel and check each off on screenshots (DOM and `?renderer=skia`), compare against a `origin/main` reference render for the unchanged map look, run Task 2's bench on both revs and paste the table; Review Focus 5 at a 640×480 window.
- [ ] **Step 5:** All four gates green; blog post via `session-blog-post`; open the PR with `gh pr create --attach` screenshots and the bench tables, noting the Detailed disc is rebuilt locally but not published (Eric's go-ahead) and perf is gated on Eric's machine run.
