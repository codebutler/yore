# Atlas Trips (project 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Atlas windows become `.trip` documents — saved with the shared document chrome, printed as a strip-map booklet, shared live over YoreLink, sent to Calendar and Mail, opened from `atlas:` links, annotated on the map, and scriptable from Wren with `import "atlas" for Atlas`.

**Architecture:** One Atlas window per trip, made by a `lib/documents` kind (`content: "json"`). A pure codec (`trip-file.ts`) turns the trip value into the models project 1 built (stops, options, Trip Settings, pins, saved views, measurements) plus new annotations, and back. A binding (`trip-doc.ts`) writes the value only on user edits, each a named `set` (same-label edits within `DOCUMENT_STEP_MS` may merge into one Undo step), and applies values from Undo, Revert and peers without writing back. Print, links, Calendar and Mail are thin views over the plan and the codec. Wren comes last, through a generic generator extension for app services.

**Tech Stack:** TypeScript on the `sdk/gui` toolkit, `sdk/lib/documents.ts` value documents, `sdk/net/yorelink.ts` sessions (through the kind), painter workers (`map-worker.ts`, `ribbon-worker.ts`), the Wren bindings generator (`scripts/build-wren-bindings.mjs`), and `bun test`.

**Spec:** `docs/superpowers/specs/2026-11-11-atlas-directions-design.md`, which covers Roadmap 3, "Editions and routing rules", "Additional features › Trips project" and Foundations' "Measure distance + radius" ("Results are temporary unless saved in a trip"). The binding rulings from projects 1–2 are in `.superpowers/sdd/2026-11-11-atlas-foundations/progress.md` and `.superpowers/sdd/2026-11-12-atlas-tiger/progress.md`, and every task brief carries those files' `common.md`.

## Global Constraints

- **One visible place per action.** Print Trip…, Add to Calendar…, Mail Directions… and YoreLink… are title-list commands (`window.titleCommands`). New, Open…, Save…, History and Revert to ▸ are the kind's `doc.*` commands. No new toolbar buttons are added: the toolbar stays `["atlas.zoom-in", "atlas.zoom-out", "atlas.fit-route"]`. Annotate ▸ appears only in the map's right-click menu.
- **Trip file:** record `type: "trip"`, so the file name ends `.trip`. Drafts live in `/Home/Library/Trips/Drafts/` and saved trips in `/Home/Documents/Trips/` (kind `label: "Trips"`). The value is JSON with `format: "yore.atlas.trip"` and `version: 1` (schema in Task 2).
- **A trip with a `version` greater than 1, or with an unknown `format`, refuses to open.** The kind's `onOpen` throws `TripFormatError` with the message `This trip was saved by a newer Atlas (version N).` or `This file is not an Atlas trip.`. No window opens and nothing is written. An empty value (`{}`, a new draft) is an empty trip.
- **`document.set` is called only for user edits, each with a label from the table in Task 4.** Pan and zoom, re-resolving stops, plan results, a remote change, Undo, Revert and opening a trip never call it.
- **Opening a trip never installs a disc.** The edition is the trip's when that disc is installed. Otherwise it is the user's active edition (`getActiveEditionId()`) when that is installed, and otherwise `"base"`. Stops re-resolve per "Editions and routing rules", and the Directions note reads `Planned on the <map name> map — shown on the <map name> map.`, using `editionMapName`.
- **Peers are read-only until a verified host is present** (`document.editable`). While a window is not editable, every control that edits the trip is disabled or hidden.
- **No cross-app imports.** Calendar is reached through `loadAppModule("calendar").addEvent(...)`, Mail through `loadAppModule("mail").openCompose(...)`, and Mail previews through the manifest's `mailKinds` plus the instance's `registerMailPreviews`. Links go through `sdk/system/urls.ts`.
- **Colours are theme tokens** (`map-inks.ts`). Annotation inks are `Color.accent` (line), `Color.warning.withOpacity(0.35)` (highlighter, 14 px) and `Color.foreground` on the label plate (text).
- **Wren bindings are generated.** No hand-written Wren wrapper or prelude is added for Atlas.
- **Routing stays in the worker.** Each trip window owns its own `RouteClient`, as `view.ts` already does.
- **Debug:** a new flag, `localStorage["yore.atlas.tripDebug"]="1"`, logs `[atlas-trip]` lines for each set (label, keys changed), each remote or undo apply (keys), each re-resolve on open (edition from → to), and each skipped write.
- **Environment:** run targeted tests only (`bun test <paths>`). Before each commit run `bun run lint` and `bun run format:check`, and run `bun run typecheck` before each task's final commit. Stage files by explicit path. End commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use at most one agent-browser session and close it afterwards. Open URLs with `?user=X&saver=0&welcome=0`.

### Rulings this plan makes (for Eric to confirm)

1. **TypeScript apps get a `Program`.** `kind(program, …)` needs one, and no TypeScript app had one: only Wren runtimes call `makeProgram`. Task 1 adds `AppFactoryContext.program`, made by the registry for each process. Cost if wrong: none for other apps, which ignore it.
2. **YoreLink… is the kind's `document.share` command**, not an `atlas.share` id. That command is the standard for `lib/documents` kinds. Cost: the command id differs from Text and Brush.
3. **Merge units.** The kind shares a JSON map key by key. Pins, annotations and measurements are therefore one top-level key per item (`pin:<id>`, `note:<id>`, `measure:<id>`), so two peers adding items at once both keep theirs. `stops`, `options`, `settings`, `views` and `edition` are one key each, and the last writer wins. Cost: two peers editing stops at the same moment lose one edit.
4. **Map view.** The trip stores `view`, but panning and zooming never write it. It is written with the next real edit and applied only when the trip opens. Remote `view` changes are ignored. Cost: a trip reopens where it was at its last edit, not its last pan.
5. **Pins and saved views move into the trip.** They were per user (`/Home/Documents/Atlas Pushpins.json`, prefs `"atlas"/"views"`). The first trip window opened after this change imports the legacy pins and views once (pref `"atlas"/"legacyImported" = true`) and leaves the old file in place. Cost: pins are no longer global across trips.
6. **Measurements are trip content.** Finishing a path or drawing a radius is an undoable edit, and Clear Measurements removes them. "Temporary unless saved in a trip" becomes "kept with the trip until cleared", because every window is a trip. Cost: none.
7. **Edition.** Choosing an edition in Layers is a trip edit (`Edition → 1992`) and still becomes the user's default for new trips. Trip Settings likewise belong to the trip, and the dialog also saves them as the user's default for new trips.
8. **Mail payload.** The letter body is plain text in a fixed format that ends in an `atlas:route?…` link, and the preview renderer parses it. Mail's `openCompose` gains an optional `kind`. Cost: the thumbnail shows stops and mileage, not towns and shields.
9. **App Wren services.** `wren.md` says an app's `wrenModule` runs only in the app's own VMs (Buzz). Task 10 adds a second, generated mechanism: `apps/<id>/wren.ts` tagged `@wren-service`. It is generated into `sdk/wren/generated/apps/<id>/` (apps may not import the bindings) and reaches the app through `loadAppModule`. Its module is served to every VM, so `import "atlas" for Atlas` works in Scribe and Wrench. There is no manifest `wrenModule` for it, and Buzz is unchanged. Cost: a generic generator extension. This needs Eric's yes before Task 10 starts.
10. **Atlas is one window per trip**, not a singleton. A Start-menu launch shows the frontmost trip, or starts the kind (drafts, else a new draft).

## Review Focus

1. **Opening a trip planned on an edition this machine lacks** (a `1992` trip on a base-only desktop) → no Setup wizard, the map shown on the fallback, stops re-resolved (missing ones amber), the Directions note naming both maps, and the document still unedited. Test in Task 4.
2. **A newer or damaged trip file** (`version: 2`; truncated JSON) → refused with the copy above, no window, and the file bytes unchanged. Tests in Tasks 2 and 4.
3. **Two peers adding pins in the same second** → both pins survive on both sides, and a peer's own re-resolve sends nothing. Test in Task 7.
4. **Undo across kinds of edit** (add a stop, drop a pin, draw a line, then Undo ×3) → each step reverses exactly one thing, no step is added by the plan that re-runs, and Redo restores them. Test in Task 4.
5. **Printing a long trip** (the cross-country base-map fixture, 100+ steps) → every step printed exactly once and in order, with each page's ribbon covering that page's miles. Test in Task 6.

---

## File map

New in `apps/atlas/`:

- `trip-file.ts` (+ `.test.ts`): schema types, `decodeTrip`, `encodeTrip`, `tripId`, `TripFormatError`. Pure.
- `trip-doc.ts` (+ `.test.ts`): `bindTrip`, which connects one `WindowDocument`-shaped value to the window's models (edit labels, apply rules, re-resolve on open). Pure apart from signals.
- `annotations.ts` (+ `.test.ts`): annotation types, hit test and labels. Pure.
- `booklet.ts` (+ `.test.ts`): pagination of an itinerary. Pure.
- `print.ts`: builds the booklet widget tree and prints it.
- `links.ts` (+ `.test.ts`): `parseAtlasLink` and `routeLink`. Pure.
- `share-out.ts` (+ `.test.ts`): `calendarDays`, `directionsMailBody` and `parseDirectionsMail`. Pure.
- `mail-card.ts`: the Mail preview renderer.
- `wren.ts`: the Atlas Wren service (TypeScript source of the bindings).

Modified: `index.ts` (kind lifecycle), `view.ts` (document, binding, commands, editable gating), `context.ts`, `stops.ts`, `map-canvas.ts`, `map-worker.ts`, `map-frame.ts`, `map-menu.ts`, `views.ts`, `panels/{directions,pins,layers,trip-settings}.ts`, `ribbon.ts`, `manifest.ts`, `help.md`. Generic: `sdk/system/apps/internal/app-registry-types.ts` and its composition, `sdk/system/windows/toolkit-context.ts`, `sdk/lib/documents/internal/kind.ts`, `apps/mail/index.ts`, `sdk/wren/stdlib.ts`, `scripts/build-wren-bindings.mjs`, `sdk/wren/gen/*` and `sdk/wren/generated/apps/atlas/` (generated), plus possibly `sdk/gui/internal/widgets/print-host.ts` (Task 6, conditional).

---

### Task 1: The seams a TypeScript document app needs (generic)

**Files:**
- Modify: `sdk/system/apps/internal/app-registry-types.ts` (`AppFactoryContext.program`), the code that composes `AppFactoryContext` (find it from `create(context)`'s call site in `sdk/system/apps/internal/app-runtime.ts`), `sdk/system/windows/toolkit-context.ts` (`ToolkitWindowManifest.document`), the mount path that turns a manifest into a `Window` (follow `ToolkitAppWindowContext.mount`), and `sdk/lib/documents/internal/kind.ts` (`create()`)
- Test: `sdk/system/apps/internal/app-runtime.test.ts` and `sdk/lib/documents/internal/kind.test.ts`

**Interfaces:**
- Produces: `AppFactoryContext.program: Program`. It is made once per process record with `makeProgram({ title: manifest.label, path: "", app: appId, end: () => quitApp(appId) })`, and the same object is passed to every `create` of that record.
- Produces: `ToolkitWindowManifest.document?: WindowDocument | null`, passed through to the `Window` options' `document`.
- Produces: `DocumentKind.create(): Promise<boolean>`. It makes a new draft (`deps.createDraft(cfg)`) and opens it through `onOpen`, returning false when the kind's signal has aborted. It is public and documented, so the Wren bindings regenerate.

- The kind refuses a second window for a document itself (`#checkAttachable`), so the manifest needs no `instanceKey`.

- [ ] **Step 1: Write the failing tests.** `kind.test.ts › "a window mounted with a document gets the chrome once"`: mounting through the real `ToolkitAppWindowContext.mount` with `document` installs the `doc.*` commands exactly once, and a second mount for the same document rejects with code `DOCUMENT_SHOWN` (put this test beside the mount path if `kind.test.ts`'s fakes cannot mount). `app-runtime.test.ts › "a factory context carries one Program per process record"`: two `create` calls on one record see the same `context.program`, `app(program) === appId` (`sdk/system/program.ts`), and a relaunched record gets a new one. `kind.test.ts › "create opens a new draft through onOpen"`: with fake deps, `await kind.create()` resolves true, `createDraft` was called once, and `onOpen` heard a document whose `isDraft` is true. `kind.test.ts › "create after the signal aborts opens nothing"`: it resolves false and makes no draft.
- [ ] **Step 2: Run them and see them fail.** `bun test sdk/system/apps/internal/app-runtime.test.ts sdk/lib/documents/internal/kind.test.ts`. Expected: FAIL (no `program`, no `create`).
- [ ] **Step 3: Implement the three seams.** The manifest's `document` reaches `new Window({ …, document })`. Nothing else changes for apps that do not pass one.
- [ ] **Step 4: Regenerate the bindings and rerun.** Run `bun run build:wren-bindings`, then the Step 2 tests, then `bun run typecheck`. Expected: PASS, and the `Documents` signatures show `create()`.
- [ ] **Step 5: Commit** (`feat(apps): a TypeScript app's Program, document windows and DocumentKind.create`).

### Task 2: The trip file — schema and codec

**Files:**
- Create: `apps/atlas/trip-file.ts`, `apps/atlas/trip-file.test.ts`
- Modify: `apps/atlas/trip.ts` (re-exported only; no change to `TripSettings`)

**Interfaces:**
- Consumes: `StopSource`, `ResolvedStop` and `TripSettings` (`trip.ts`, `stops.ts`), `RouteOptions` (`router.ts`), and `ViewPlace`/`SavedView` (`views.ts`).
- Produces:

```ts
export const TRIP_FORMAT = "yore.atlas.trip";
export const TRIP_VERSION = 1;
export type LonLat = [number, number];
export interface TripStop { id: string; source: StopSource; resolved: ResolvedStop | null; resolvedOn: string | null }
export interface TripPin { id: string; lon: number; lat: number; label: string; n: number }
export type Annotation =
  | { id: string; kind: "line"; points: LonLat[]; n: number }
  | { id: string; kind: "highlight"; points: LonLat[]; n: number }
  | { id: string; kind: "text"; at: LonLat; text: string; n: number };
export type Measure =
  | { id: string; kind: "path"; points: LonLat[]; n: number }
  | { id: string; kind: "radius"; centre: LonLat; miles: number; n: number };
export interface Trip {
  edition: string; stops: TripStop[]; roundTrip: boolean; options: RouteOptions;
  settings: TripSettings; view: ViewPlace | null; views: SavedView[];
  pins: TripPin[]; annotations: Annotation[]; measures: Measure[];
}
export class TripFormatError extends Error {}
export function emptyTrip(settings: TripSettings, edition: string): Trip;
export function decodeTrip(value: JsonValue, defaults: { settings: TripSettings; edition: string }): Trip; // throws TripFormatError
export function encodeTrip(trip: Trip): { [key: string]: JsonValue };
export function tripId(): string; // 8 lowercase hex chars from crypto.getRandomValues
```

On disk, `encodeTrip` writes `format`, `version`, `edition`, `stops`, `roundTrip`, `options`, `settings`, `view`, `views`, and one key per item: `pin:<id>`, `note:<id>` and `measure:<id>`, each holding the item without its `id`. `decodeTrip` gathers the prefixed keys back into arrays sorted by `(n, id)`. It drops a damaged item (non-finite coordinates, unknown kind, empty points) and keeps the rest. The new item's `n` is `max(n) + 1` among its kind.

- [ ] **Step 1: Write the failing tests** in `trip-file.test.ts`:
  - `"round-trips a full trip"`: `decodeTrip(encodeTrip(t), d)` deep-equals `t` for a trip with 3 stops (place, point, unresolved), 2 pins, one annotation of each kind, a path and a radius, and 1 saved view.
  - `"an empty value is an empty trip"`: `decodeTrip({}, d)` equals `emptyTrip(d.settings, d.edition)`, with two empty place stops and `options` `{ objective: "quickest", avoidTolls: false, avoidFerries: false }`.
  - `"a newer version is refused"`: `{ format: TRIP_FORMAT, version: 2 }` throws `TripFormatError` with message `This trip was saved by a newer Atlas (version 2).`
  - `"another format is refused"`: `{ format: "x" }` throws with `This file is not an Atlas trip.`
  - `"items are separate keys"`: `Object.keys(encodeTrip(t))` contains `pin:<id>` once per pin and no `pins` key.
  - `"damaged items are dropped, the rest kept"`: a `pin:` with `lon: "a"` is gone and the other pin stays.
  - `"order follows n then id"`.
  - `"tripId is 8 hex chars and differs"`: 1000 ids, all match `/^[0-9a-f]{8}$/`, no duplicates.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/trip-file.test.ts`.
- [ ] **Step 3: Implement** `trip-file.ts` (pure, headless, no `sdk/system` import).
- [ ] **Step 4: Run them and see them pass.**
- [ ] **Step 5: Commit** (`feat(atlas): the .trip file format`).

### Task 3: Models that load and report edits

**Files:**
- Modify: `apps/atlas/stops.ts`, `apps/atlas/views.ts`, `apps/atlas/map-canvas.ts`, `apps/atlas/map-menu.ts`, `apps/atlas/panels/pins.ts`
- Test: `apps/atlas/stops.test.ts`, `apps/atlas/views.test.ts`, `apps/atlas/measure.test.ts`

**Interfaces:**
- Produces, on `StopsModel`:
  - `load(stops: TripStop[], roundTrip: boolean): void` replaces the rows and keeps each stored `resolved`. It does not resolve.
  - `snapshot(): TripStop[]`.
  - `onEdit(fn: (label: string) => void): () => void`, fired by `add` ("Add Stop"), `remove` ("Remove Stop"), `move` ("Move Stop"), `reverse` ("Reverse Stops"), `setSource` ("Change Stop <letter>"), `choose` ("Change Stop <letter>"), `roundTrip.set` through a new `setRoundTrip(on)` ("Round Trip"), and a new `applyOrder(ids)` ("Optimize Stops"). It is never fired by `reresolve`, `indexLanded`, `indexUnavailable` or `load`.
- Produces `StopsOptions.newId?: () => string`. The default stays the counter (`stop-N`); Atlas passes `tripId`.
- `TripStop.resolvedOn` is set to the edition a row resolved on (the `edition` passed to `reresolve`/`indexLanded`, or the shown edition for `setSource`/`choose`).
- Produces, on `ViewsModel` (`views.ts`): `load(views: SavedView[])`, `list()` and `onEdit(fn)`, with labels "Save View", "Rename View" and "Delete View". The prefs store is removed, and `ViewStore` and `loadViews` are deleted.
- Produces, on `AtlasEngine`:
  - `setPins(pins: TripPin[])` and `onPinsEdit(fn: (pins: TripPin[], label: string) => void)`, with labels "Drop Pushpin", "Rename Pushpin", "Remove Pushpin" and "Clear Pushpins". Pins become id-based: `renamePin(id, label)` and `removePin(id)`.
  - `setMeasures(m: Measure[])` and `onMeasuresEdit(fn: (m: Measure[], label: string) => void)`. Finishing a path is labelled `Measure <formatMiles(total)>`, drawing a radius `Radius <formatMiles(miles)>`, and Clear Measurements "Clear Measurements". An open (unfinished) path is not reported.
  - `setEditable(on: boolean)`: when false, flag and route drags do nothing.
  - `showEdition(id: string): Promise<boolean>` switches the map to an edition only when its disc is installed (or `id` is `"base"`), never installing. It returns false otherwise. `selectEdition` (which installs) stays for the user's own Layers pick.
- Test for `showEdition`: `"showEdition never installs"` in a new `apps/atlas/map-editions.test.ts`, with the install and ensureDisc seams faked: an uninstalled id returns false and ensureDisc is called 0 times. If the engine cannot be built headless, extract the decision into a pure `canShowEdition(id, installed)` and test that.
- The engine no longer reads or writes `PINS_PATH`. Task 4 owns the legacy import.

- [ ] **Step 1: Write the failing tests:**
  - `stops.test.ts › "load keeps stored places and resolves nothing"`: `lookup` is called 0 times.
  - `stops.test.ts › "user operations report one labelled edit each"`: the labels sequence is exactly `["Add Stop","Change Stop B","Move Stop","Reverse Stops","Round Trip","Remove Stop"]`.
  - `stops.test.ts › "re-resolving and the index landing report no edit"`.
  - `stops.test.ts › "newId names new rows"`.
  - `views.test.ts › "load, save, rename, delete report labels"`.
  - `measure.test.ts › "measure labels"`: `Measure 412 mi`-style text from `formatMiles`.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/stops.test.ts apps/atlas/views.test.ts apps/atlas/measure.test.ts`.
- [ ] **Step 3: Implement.** The Pins panel (rename/delete by id) and `map-menu.ts` follow the new engine API. Until Task 4, `view.ts` keeps working: it loads `emptyTrip` into the models and ignores edits.
- [ ] **Step 4: Run the tests and `bun run typecheck`, and see them pass.**
- [ ] **Step 5: Commit** (`refactor(atlas): models load trips and report labelled edits`).

### Task 4: Trip documents — windows, binding, editions

**Files:**
- Create: `apps/atlas/trip-doc.ts`, `apps/atlas/trip-doc.test.ts`
- Modify: `apps/atlas/index.ts`, `apps/atlas/view.ts`, `apps/atlas/context.ts`, `apps/atlas/panels/directions.ts`, `apps/atlas/panels/trip-settings.ts`, `apps/atlas/panels/layers.ts`, `apps/atlas/manifest.ts`

**Interfaces:**
- Consumes: Task 1 (`context.program`, `ToolkitWindowManifest.document`, `kind.create`), Task 2 (codec) and Task 3 (`load`/`onEdit`/`set*`).
- Produces:

```ts
export interface TripDoc { readonly value: JsonValue; set(value: JsonValue, label: string): void;
  onChange(fn: () => void): void; readonly editable: boolean; onShareChange(fn: () => void): void }
export interface TripModels { stops: StopsModel; views: ViewsModel; engine: Pick<AtlasEngine,
  "setPins"|"onPinsEdit"|"setMeasures"|"onMeasuresEdit"|"currentView"|"restoreView"|"setAnnotations"|"onAnnotationsEdit"|"setEditable"|"showEdition">;
  options: Signal<RouteOptions>; settings: Signal<TripSettings>; edition: Signal<string> }
export interface TripBinding { editable: ReadSignal<boolean>; editionNote: ReadSignal<string | null>;
  edited(label: string): void; dispose(): void }
export function bindTrip(doc: TripDoc, models: TripModels, env: { installed(edition: string): boolean;
  activeEdition(): string; defaults(): { settings: TripSettings; edition: string } }): TripBinding;
```

`setAnnotations` and `onAnnotationsEdit` arrive in Task 5. Until then the binding passes the trip's annotations through unchanged.

- `kind(context.program, { type: "trip", label: "Trips", icon: "earth", content: "json" }, signal)` lives in `index.ts`. `share` is added in Task 7. `onOpen` decodes first, so an unreadable trip throws before any window exists. It then mounts through `context.windows.mount({ app: "atlas", title: "Atlas", document: e.document, width: 1040, height: 660, minWidth: 720, minHeight: 540 })` and builds the view with `buildAtlasView(window, { document: e.document })`. `show()` runs `kind.start()` once and afterwards activates the frontmost trip window. `openFile(entry)` calls `kind.open(path)`. `openUrl(url)` with `rest` starting `join?` calls `kind.join(url)`, and anything else is Task 8's.
- Edit labels: Task 3's labels, plus "Route Options" (any option checkbox or segment), "Trip Settings" and `Edition → <editionMapName>`. Every set encodes the whole trip with `view` taken from `engine.currentView()`. Plans and selection never set.
- Apply rule (open, Undo, Revert, remote): decode, then run `load` on each model with the binding's `applying` guard set, so no `onEdit` reaches `set`. `view` is restored only on the first apply after open. `edition` is applied when installed, and otherwise the env fallback with `editionNote` set. Stops whose `resolvedOn` differs from the shown edition are re-resolved (`stops.reresolve(shown)`), which writes nothing.
- The legacy import (ruling 5) runs once, in `index.ts`, for the first window opened whose document is a draft with a file (never a peer's copy or an existing trip): if pref `"atlas"/"legacyImported"` is not true, it reads `/Home/Documents/Atlas Pushpins.json` and prefs `"atlas"/"views"`. When either is non-empty and the trip has no pins or views, they are added as one edit labelled "Import Pushpins". The pref is then set to true.
- Directions note: `editionNote` is shown on the existing data-limits line, under it. It is not a new widget area.

- [ ] **Step 1: Write the failing tests** in `trip-doc.test.ts`, using a fake `TripDoc` (value plus a list of `set` calls) and fake models:
  - `"opening applies the trip and writes nothing"`: `set` is called 0 times after bind plus re-resolve.
  - `"opening on a missing edition falls back and notes it"`: the trip's edition is `"atlas-1992"`, `installed` returns false for it, and `activeEdition` is `"base"`. Then `edition` is `"base"`, `editionNote` is `"Planned on the 1992 map — shown on the built-in map."`, `set` is called 0 times, and the map was switched with `showEdition("base")`, never `selectEdition` (the fake `selectEdition` was called 0 times).
  - `"one user edit is one labelled set"`: adding a stop gives exactly one `set` with label `"Add Stop"`, and the value's `stops` has 3 entries.
  - `"remote or undo values apply without writing back"`: `doc.value` changes and `onChange` fires, the models hold the new stops and pins, and `set` is called 0 times.
  - `"remote view is ignored after open"`.
  - `"undo across kinds"` (Review Focus 4): add stop, drop pin, measure. Applying the three earlier values in turn restores stops, then pins, then measures, with 3 sets in total.
  - `"a plan result never writes"`.
  - `"not editable disables engine edits"`: `setEditable(false)` was called while `doc.editable` is false.

  In `index` or a kind-level test (`apps/atlas/trip-open.test.ts`), add `"a version-2 trip opens no window"`: `onOpen` rejects with `TripFormatError` and `mount` is called 0 times.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/trip-doc.test.ts apps/atlas/trip-open.test.ts`.
- [ ] **Step 3: Implement** `bindTrip`, the `index.ts` lifecycle and the `view.ts` wiring (`AtlasContext` gains `trip: TripBinding`). Panels call `ctx.trip.edited(label)` for options, settings and edition. Layers' edition pick still calls `engine.selectEdition`, which may install, because that is a user pick.
- [ ] **Step 4: Run the tests and `bun run typecheck`, and see them pass.**
- [ ] **Step 5: Check it in the browser.** Open Atlas and type two stops. A `Draft.trip` appears under `/Home/Library/Trips/Drafts`. Rename it in the title, close it, and reopen it from Recents: the stops, route and pins come back. Undo and Redo each act on one step. Open a hand-written trip with `"edition": "atlas-1992"` on a profile without that disc: no Setup wizard appears and the note shows. Screenshot it.
- [ ] **Step 6: Commit** (`feat(atlas): trips are documents`).

### Task 5: Annotations

**Files:**
- Create: `apps/atlas/annotations.ts`, `apps/atlas/annotations.test.ts`
- Modify: `apps/atlas/map-canvas.ts`, `apps/atlas/map-frame.ts`, `apps/atlas/map-worker.ts`, `apps/atlas/map-menu.ts`, `apps/atlas/map-inks.ts`, `apps/atlas/trip-doc.ts`

**Interfaces:**
- Produces:
  - `hitAnnotation(list: Annotation[], lon: number, lat: number, pxPerDeg: number): string | null`, which uses 6 px for line and highlight and the label box for text (box given as `{w,h}` in px from the worker's last measure, or 8 px per character when unknown).
  - `annotationLabel(a: Annotation): string`, which returns "Draw Line", "Highlight" or "Add Text".
  - `simplifyStroke(points: LonLat[], tolPx: number, pxPerDeg: number): LonLat[]`, a Douglas–Peucker pass that keeps the endpoints.
- `AtlasEngine` gains:
  - `annotateStart(kind: "line" | "highlight", lon, lat)`. Line adds a point per click and ends on Escape or Finish. Highlight is freehand from press to release.
  - `annotateText(lon, lat, text)`.
  - `setAnnotations(list)` and `onAnnotationsEdit(fn: (list: Annotation[], label: string) => void)`.
  - `removeAnnotation(id)` ("Delete Annotation") and `clearAnnotations()` ("Clear Annotations").
  - `annotationAt(lon, lat): string | null`.
- New map steps in `map-frame.ts`: `{ op: "annotations"; lines: number[][]; highlights: number[][]; texts: { x: number; y: number; text: string }[] }`, drawn by `map-worker.ts` in the inks from Global Constraints. Text uses the city-label plate.
- Right-click menu: an `Annotate ▸` submenu after Draw Radius… holds Line, Highlighter, Text…, then a separator, then Delete This Annotation (shown when `annotationAt` hits) and Clear Annotations (shown when any exist). The submenu is hidden while `trip.editable` is false, and so are Measure From Here and Draw Radius….

- [ ] **Step 1: Write the failing tests:** `"hit a line within 6 px, miss at 8"`, `"hit text inside its box"`, `"simplify keeps ends and drops collinear points"` (a 100-point straight stroke becomes 2), and `"labels per kind"`.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/annotations.test.ts`.
- [ ] **Step 3: Implement.** Highlighter strokes are simplified at 2 px before they are reported. Each finished annotation is one edit.
- [ ] **Step 4: Run the tests and typecheck, and see them pass.**
- [ ] **Step 5: Check it in the browser.** Draw a line, a highlight and a text, then Undo each. Reload the trip: all three come back. Switch to dark mode: the inks repaint. Screenshot it.
- [ ] **Step 6: Commit** (`feat(atlas): map annotations saved in the trip`).

### Task 6: Print Trip… — the strip-map booklet

**Files:**
- Create: `apps/atlas/booklet.ts`, `apps/atlas/booklet.test.ts`, `apps/atlas/print.ts`
- Modify: `apps/atlas/ribbon.ts` (+ `ribbon.test.ts`), `apps/atlas/map-canvas.ts`, `apps/atlas/view.ts`
- Conditional, generic: `sdk/gui/internal/widgets/print-host.ts` (+ its test) and `sdk/gui/internal/widgets/canvas.ts`

**Interfaces:**
- Produces:

```ts
export const STEPS_PER_PAGE = 16;
export interface BookletPage { from: number; to: number; startMiles: number; endMiles: number } // steps [from, to)
export function bookletPages(it: Itinerary, perPage?: number): BookletPage[];
export function layoutRibbonRange(it: Itinerary, fromStep: number, toStep: number, height: number): RibbonItem[]; // ribbon.ts
```

- `AtlasEngine.printFrame(width: number, height: number): MapFrame` returns the route fitted with a 24 px margin, the shown layers, and no callout, measure preview or selection.
- `print.ts`: `printTrip(ctx: AtlasContext, title: string): void` builds the pages and calls `ctx.window.printContent(pages, { title, orientation: "portrait", margin: "normal" })`.
  - Page 1 has a `Text.style("heading1")` title (the document name), `summaryLines` (the three lines), the lettered stops, and a 680×520 `Canvas` painted by `map-worker.ts` with `printFrame(680, 520)`.
  - Each later page (`pageBreakBefore()`) is a row with a 190×860 `Canvas` painted by `ribbon-worker.ts` with `layoutRibbonRange`, beside a `Table` with the Itinerary's columns (#, Instruction with shields, Head, Leg mi, Total, Time).
  - The print workers end when the next print starts or the window closes.
- Command: `new Command("atlas.print", "Print Trip…").icon("printer").group("Trip").shortcut("mod+p")`. It is enabled while the plan has steps, and it is first in `titleCommands`.

- [ ] **Step 1: Write the failing tests:**
  - `booklet.test.ts › "every step once, in order"` (Review Focus 5): on the cross-country fixture route that `itinerary.test.ts` builds, concatenating each page's `[from, to)` gives `0..steps.length` exactly, and `pages.length === Math.ceil(steps / 16)`.
  - `"a page's miles cover its steps"`.
  - `"a short trip is one page"`.
  - `ribbon.test.ts › "range layout stays in range and monotonic"`.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/booklet.test.ts apps/atlas/ribbon.test.ts`.
- [ ] **Step 3: Implement** `bookletPages`, `layoutRibbonRange`, `printFrame` and `print.ts`.
- [ ] **Step 4: Measure whether canvases reach paper.** Set `localStorage["yore.print.hold"]="1"`, plan San Francisco → Chicago, run Print Trip…, and screenshot the held print document. Pass means the page-1 map and the page-2 ribbon both show pixels. If both paint, skip Step 5.
- [ ] **Step 5 (only if Step 4 shows blank canvases): make the print host wait for canvases, generically.** Add `Canvas.whenPainted(): Promise<void>` to `sdk/gui`, which resolves on the first presented frame after the latest post or refresh. `PrintHost` then awaits every descendant `Canvas`'s `whenPainted()` alongside its images, capped by the same `IMAGE_WAIT_MS`. Test: `print-host.test.ts › "print waits for a canvas's first frame"`, using a fake canvas that resolves after 100 ms, so print is called after it and not before. Repeat Step 4.
- [ ] **Step 6: Run the tests and typecheck, read the PNGs, and enumerate** title, summary, stops, map, and on every later page the ribbon plus table. Save the screenshots for the PR.
- [ ] **Step 7: Commit** (`feat(atlas): Print Trip… strip-map booklet`).

### Task 7: YoreLink shared trips

**Files:**
- Modify: `apps/atlas/index.ts` (`share: true, scheme: "atlas"`), `apps/atlas/view.ts`, `apps/atlas/trip-doc.ts`, `apps/atlas/panels/{directions,pins,layers}.ts`, `apps/atlas/map-menu.ts`
- Test: `apps/atlas/trip-share.test.ts`

**Interfaces:**
- Consumes: the kind's `document.share` command (added automatically) and `TripBinding.editable`.
- `titleCommands` gains `"separator", "document.share"` at the end.
- Read-only gating (all from `ctx.trip.editable`):
  - The Directions panel's stop fields, Add Stop, Reverse, Optimize, route options and Trip Settings… use `bindEnabled`.
  - Pins and Views rename, delete and Save Current View… are disabled.
  - Layers' edition radios are disabled for a peer.
  - On the map menu, Route From/To, Add as Stop, Drop Pushpin…, Measure, Draw Radius… and Annotate ▸ are hidden. What's Here? and Center Map Here stay.
  - The engine gets `setEditable`.
- The status bar shows the document's share status through `ShareStatus` (`.show(info)`/`.clear()`, click → `doc.showShareInfo()`), placed before Panels▾.

- [ ] **Step 1: Write the failing tests.** The real-session merge test is generic and lives beside the value document (apps may not import `sdk/wren/runtime/` or `internal/` modules): `sdk/lib/documents/internal/value-document.test.ts › "host and peer adding different keys at once both keep both"`, over `sdk/wren/runtime/test-session.ts`'s in-memory session. The Atlas tests in `apps/atlas/trip-share.test.ts` bind `bindTrip` to two fake `TripDoc`s joined by a per-key relay that mirrors that semantics (last writer per top-level key), with fake models:
  - `"a peer cannot edit before the host is verified"`: the peer's `editable` is false and its `setEditable(false)` was called.
  - `"pins added at once on both sides both survive"` (Review Focus 3): the host adds `pin:a` and the peer `pin:b` in one tick, and after the flush both sides' pins are `[a, b]`.
  - `"a peer's re-resolve sends nothing"`: the session map's write count is unchanged after the peer's `reresolve`.
  - `"remote view never moves the map"`.
  - `"an edition the peer lacks keeps its own map and notes it"`.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/trip-share.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and typecheck, and see them pass.**
- [ ] **Step 5: Check it in two browser contexts on one agent-browser session** (`?mocknet=1`). The host shares, and the peer opens the `atlas:join?…` invite: the peer is read-only until verified, then sees a stop the host adds. A pin the peer drops appears on the host. Screenshot both. (Real relays: on the PR preview.)
- [ ] **Step 6: Commit** (`feat(atlas): YoreLink shared trips`).

### Task 8: `atlas:` links

**Files:**
- Create: `apps/atlas/links.ts`, `apps/atlas/links.test.ts`
- Modify: `apps/atlas/index.ts` (`openUrl`), `apps/atlas/trip-doc.ts` (seeding)

**Interfaces:**
- Produces:

```ts
export type AtlasLink = { kind: "route"; stops: StopSource[] } | { kind: "find"; query: string };
export function parseAtlasLink(url: string): AtlasLink | null; // null: not route/find, or malformed
export function routeLink(stops: readonly StopSource[]): string;
```

- Route form: `atlas:route?from=<q>&to=<q>[&via=<q>]…`. `via` repeats, and its stops go between from and to in order. A `<q>` matching `/^-?\d+(\.\d+)?,\s*-?\d+(\.\d+)?$/` is a point (`lat,lon`, label `"<lat>, <lon>"` until resolved). Anything else is a place query. `routeLink` writes points with 5 decimals.
- Find form: `atlas:find?q=<text>`.
- `openUrl` handling: `join?…` goes to the kind (Task 4). A route sets a pending seed and calls `kind.create()`. The new window's binding loads the seed as one edit, "Route from Link", then calls `directions.getDirections()`. A find shows the frontmost trip window (or `kind.create()` when there is none), then runs the `atlas.find` command and puts `q` in the Find field through `findRequested` plus a new `findQuery: Signal<string>` in `AtlasContext`. A malformed link logs `[atlas-trip] ignored link` and returns false.

- [ ] **Step 1: Write the failing tests:** `"from/to/via in order"`, `"lat,lon is a point"`, `"encoded commas and spaces"` (`Denver%2C%20CO`), `"routeLink round-trips"` (`parseAtlasLink(routeLink(s))` gives the same sources), `"find query"`, and `"malformed is null"` (no `to`, unknown verb, `atlas:` alone).
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/links.test.ts`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and typecheck, and see them pass.**
- [ ] **Step 5: Check it in the browser.** `dispatchUrl("atlas:route?from=Denver%2C%20CO&to=Cheyenne%2C%20WY")` opens a new trip with a route. `dispatchUrl("atlas:find?q=Laramie")` fills Find.
- [ ] **Step 6: Commit** (`feat(atlas): atlas:route and atlas:find links`).

### Task 9: Add to Calendar and Mail Directions

**Files:**
- Create: `apps/atlas/share-out.ts`, `apps/atlas/share-out.test.ts`, `apps/atlas/mail-card.ts`
- Modify: `apps/atlas/index.ts` (`registerMailPreviews`), `apps/atlas/manifest.ts` (`mailKinds: ["atlas-directions"]`), `apps/atlas/view.ts`, `apps/mail/index.ts` (`openCompose` option `kind`)

**Interfaces:**
- Produces:

```ts
export interface CalendarDay { title: string; start: string; end: string; location: string; notes: string } // ISO local "YYYY-MM-DDTHH:MM"
export function calendarDays(it: Itinerary, stops: string[], departMs: number, link: string): CalendarDay[];
export interface DirectionsMail { title: string; summary: string[]; stops: string[]; steps: { text: string; miles: number; total: number }[]; link: string }
export function directionsMailBody(m: DirectionsMail): string;
export function parseDirectionsMail(body: string): DirectionsMail | null;
export const DIRECTIONS_KIND = "atlas-directions";
```

- Day rule: day N starts at the departure clock time on the Nth calendar day and ends at the time of the day's overnight row (the last day ends at arrival). The title is `Drive: <from> → <to> (Day N of D)`, where from/to are the day's first stop or overnight town and its end town or stop. `location` is the day's start, and `notes` is that day's step texts, one per line, then `link`.
- Mail body format (exact):

```
Directions: <stop A> → … → <last stop>
<summary line 1>
<summary line 2>
<summary line 3>

A  <stop A>
<n>. <instruction text> — <leg> mi (<total>)
…
B  <stop B>

Open in Atlas: <routeLink>
```

  Miles use `formatMiles` without the unit.
- Commands, both in the "Trip" group and enabled while the plan has steps, placed in `titleCommands` after Print Trip…:
  - `atlas.add-to-calendar` ("Add to Calendar…", icon `calendar`) confirms `Add D driving days to Calendar?`, then calls `addEvent({ ...day, category: "travel" })` per day.
  - `atlas.mail-directions` ("Mail Directions…", icon `mail`) calls `openCompose({ subject: m.title, body, kind: DIRECTIONS_KIND })`.
- Mail change: `openCompose(opts.kind?: string)` keeps `kind` on the compose entry and passes it to `saveDraft`/`send`. Test in `apps/mail` (`compose keeps a kind through send`).
- `mail-card.ts`: `renderDirectionsCard(envelope: unknown): Widget` parses `body`. It shows the summary, a 160×240 `Canvas` ribbon thumbnail (`ribbon-worker.ts` with items for stops and step ticks built from the parsed miles), and an Open in Atlas button that calls `dispatchUrl(link)`. When parsing fails, it shows the body as plain text.

- [ ] **Step 1: Write the failing tests:**
  - `"days split at overnights"`: on the cross-country fixture with `hoursPerDay` 8, `days.length === it.days`, day 1 starts at the departure time, and each day starts on the next date.
  - `"one-day trip is one event"`.
  - `"mail body round-trips"`: `parseDirectionsMail(directionsMailBody(m))` deep-equals `m`.
  - `"foreign text is null"`.
  - The mail test above.
- [ ] **Step 2: Run them and see them fail.** `bun test apps/atlas/share-out.test.ts apps/mail`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run the tests and typecheck, and see them pass.**
- [ ] **Step 5: Check it in the browser.** Add to Calendar creates D events in Calendar. Mail Directions to yourself shows the card in Mail's preview, and Open in Atlas opens the route. Screenshot it.
- [ ] **Step 6: Commit** (`feat(atlas): Add to Calendar and Mail Directions`).

### Task 10: Generated app Wren services (generic; needs ruling 9 confirmed)

**Files:**
- Modify: `scripts/build-wren-bindings.mjs`, `sdk/wren/gen/module-path.ts` (+ `gen.test.ts`), `sdk/wren/gen/program.ts`, `sdk/wren/stdlib.ts`, the host-dispatch lookup that reads `GENERATED_BINDINGS`, `sdk/wren/language/library.ts`, and `.claude/rules/wren.md`
- Test: `sdk/wren/gen/gen.test.ts` and `sdk/wren/modules.test.ts`

**Interfaces:**
- Location rule: the generator reads `apps/<id>/wren.ts` with a file-level `@wren-service <Class>` and writes into `sdk/wren/generated/apps/<id>/`, never into the app. Apps may not import `sdk/wren/bindings/` or `sdk/wren/generated/` (`check-public-imports`), and `sdk/` may not import `apps/`. The generated host adapter therefore reaches the app at run time only: `(await loadAppModule("<id>")).wrenService.<member>(…)`. The generator is the type check. It fails when the app's `create()` instance type has no `wrenService` whose members match `wren.ts`'s exports (it reads both). The Wren module name is `<id>` (`wrenModulePath("apps/atlas/wren.ts") === "atlas"`). Every other rule (types, records, bus properties, tags, docs, examples) is the same as for `sdk/` services. A bus property's topic is shared through `sdk/system/bus.ts` as usual.
- No manifest field is needed. The generated root index (`GENERATED_MODULES` / `GENERATED_BINDINGS`) gains the app services like any module, and the language library and Help read them from there. This deviates from the spec's "`wrenModule` in its manifest", because a manifest cannot import the generated tree.
- VMs: every VM's module map includes the app services (lazily compiled on first `import`, like other generated modules). The host adapter throws `UNKNOWN_APP` when the app is not installed. Apps with a hand-written `wrenModule` (Buzz) stay in their own VMs.
- Each call from a program first asks the existing Apps-control permission for that app id (the one `Apps.tell` asks; reuse its function).
- `--check` covers `apps/*/generated/` as well. `docs/wren/SIGNATURES.md` lists the app services.

- [ ] **Step 1: Write the failing tests.** In `gen.test.ts`: `"an app service's module is its app id"` and `"generation of a fixture app service"` (a fixture `wren.ts` under `sdk/wren/gen/fixtures/apps/demo/` gives class `Demo` with one method). In `modules.test.ts`: `"a VM imports an app service"`: `import "demo" for Demo` compiles in a plain VM and `Demo.echo("x")` reaches the fixture host.
- [ ] **Step 2: Run them and see them fail.** `bun test sdk/wren/gen/gen.test.ts sdk/wren/modules.test.ts`.
- [ ] **Step 3: Implement**, and add the rule to `wren.md` § "Wren mirrors the TypeScript tree".
- [ ] **Step 4: Run `bun run build:wren-bindings`, the tests and `bun run typecheck`.** Expected: PASS, and `--check` is clean.
- [ ] **Step 5: Commit** (`feat(wren): generated app services reach every VM`).

### Task 11: The Atlas Wren service

**Files:**
- Create: `apps/atlas/wren.ts`, `sdk/wren/generated/apps/atlas/**` (generated)
- Modify: `apps/atlas/index.ts` (the instance's `wrenService` and `scriptTarget`), `apps/help/wren-examples.test.ts` (stubs)

**Interfaces:**
- Produces (`wren.ts`, `@wren-service Atlas`, every export documented with a Wren `@example`):

```ts
export interface AtlasPlace { name: string; detail: string; lon: number; lat: number; kind: "city" | "highway" | "address" | "pin" | "coordinates" }
export interface AtlasStep { text: string; heading: string; miles: number; totalMiles: number; clock: string }
export interface AtlasRoute { stops: string[]; edition: string; miles: number; minutes: number; approximate: boolean; steps: AtlasStep[] }
export interface AtlasRouteOptions { objective?: "quickest" | "shortest"; avoidTolls?: boolean; avoidFerries?: boolean; roundTrip?: boolean }
export interface AtlasPin { id: string; label: string; lon: number; lat: number }
export function find(query: string): Promise<AtlasPlace[]>;
export function route(stops: readonly string[], options?: AtlasRouteOptions): Promise<AtlasRoute>;
export function pins(): Promise<AtlasPin[]>;
export function addPin(lon: number, lat: number, label: string): Promise<AtlasPin>;
export function removePin(id: string): Promise<void>;
export function edition(): Promise<string>;
export const shownRoute: BusProperty<AtlasRoute | null>; // property("yore.atlas.route", null) → Atlas.shownRoute, Atlas.onShownRouteChange
```

- The instance publishes `wrenService` (the `wren.ts` functions). Each function acts on the frontmost trip window through the instance's `scriptTarget(): Promise<AtlasScriptTarget>`. When no window is open, it shows Atlas (as Calc's `targetEngine` does).
- `route` plans in that window's route client on its edition and does not change its trip. A stop string resolves like a stop row, and one that does not resolve aborts with `NOT_FOUND: <stop>`.
- `addPin` and `removePin` are trip edits ("Drop Pushpin", "Remove Pushpin"), refused with `READ_ONLY: this trip is shared read-only` on a peer.
- The view publishes `shownRoute` whenever its plan changes, but only from the active trip window.

- [ ] **Step 1: Write the failing test.** `apps/atlas/wren.test.ts › "route answers values"`: with a fake target whose route client returns a fixture plan, `route(["Denver, CO", "Cheyenne, WY"])` has `steps.length > 0`, `miles` within 1 of the plan, and `stops` as given. Also add `"an unknown stop is NOT_FOUND"` and `"addPin on a read-only trip is refused"`.
- [ ] **Step 2: Run it and see it fail.** `bun test apps/atlas/wren.test.ts`.
- [ ] **Step 3: Implement `wren.ts`, regenerate, and wire `scriptTarget` in `index.ts`.** The Help examples get `stub`s, so `apps/help/wren-examples.test.ts` runs them headless.
- [ ] **Step 4: Run the tests, `bun run build:wren-bindings` and `bun run typecheck`, and see them pass.**
- [ ] **Step 5: Check it in Scribe** with `import "atlas" for Atlas`, then `System.print(Atlas.route(["Denver, CO", "Cheyenne, WY"]).miles)`. The permission prompt appears once and the miles print. Completion offers `Atlas.` members.
- [ ] **Step 6: Commit** (`feat(atlas): import "atlas" for Atlas`).

### Task 12: Help and full verification

**Files:**
- Modify: `apps/atlas/help.md` (Trips: saving, opening on other editions, printing, sharing, links, Calendar/Mail, annotations, measurements kept in the trip, scripting with one example)

- [ ] **Step 1: Write Help.** It states the edition fallback, that a peer is read-only until the host is verified, and that the mail thumbnail shows stops and miles only.
- [ ] **Step 2: Run the CI gates.** `bun run lint && bun run format:check && bun run typecheck` and `bun test apps/atlas sdk/lib/documents sdk/wren/gen apps/mail`.
- [ ] **Step 3: Verify against the known-good revision.** Use a reference render from `origin/atlas-tiger` (a worktree plus a second `dev-server.py` port), and check every item on the screenshots:
  - the same panels and toolbar;
  - the title palette listing Print Trip…, Add to Calendar…, Mail Directions… and YoreLink…;
  - the Document section;
  - Annotate ▸ in the right-click menu;
  - a reopened trip with stops, pins, annotations and measurements;
  - the printed pages;
  - a peer window read-only.

  Run the project-1 benchmark script on a cross-country route. Draw p95 must be no worse than the reference, with the numbers labelled SwiftShader.
- [ ] **Step 4: Commit** (`docs(atlas): Trips help`). The controller writes the blog post and opens the PR.

---

## Self-review

- **Spec coverage.** Trip documents with chrome, drafts, recents, history and rename-follow are Tasks 1 and 4. Contents (stops and resolutions, options, edition, pins, saved views, annotations, map view) are Task 2. Re-resolve on another machine is Task 4. The booklet is Task 6. YoreLink is Task 7. Calendar and Mail are Task 9. `atlas:` links are Task 8. Annotations are Task 5. Wren (find, route, pins, edition, route events) is Tasks 10–11. Saveable measurements are Tasks 3 and 4 (ruling 6).
- **Types.** `TripStop`, `TripPin`, `Annotation` and `Measure` are defined in Task 2 and used unchanged in Tasks 3–11. `setAnnotations`/`onAnnotationsEdit` are named in Task 4's `TripModels` and built in Task 5. `kind.create()` is defined in Task 1 and used in Task 8.
- **Review Focus.** Each line has its test: 1 and 2 in Task 4 (and 2 in Task 2), 3 in Task 7, 4 in Task 4, and 5 in Task 6.
