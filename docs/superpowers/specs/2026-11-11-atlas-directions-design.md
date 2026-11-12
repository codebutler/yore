# Atlas: dockable panels, Find, Directions and the strip map

Status: design, approved in conversation 2026-11-11. Mockups referenced below
were HTML renders over a live Atlas map (not committed; regenerate from this
document if needed).

## Intent

Atlas is today a map with a mode-switching toolbar (Pan / Pushpin / Route),
a city search field with a popup, and a Map Layers menu. Route mode means
"click two points" and reports miles. It is a toy.

This turns it into the program Microsoft AutoMap Streets Plus / Streets &
Trips was — type a start and an end, get a route and an itinerary you can
read — in Yore's branched timeline: **the CD-ROM atlas merged with the motor
club's strip map**. The itinerary is drawn as a straightened vertical ribbon
of the route (shields, towns, state lines, junctions, mileage ticks) beside
the turn-by-turn table. That ribbon is the "why didn't it go this way?"
moment; it is a keeper (decided by Eric).

## Goals

- Dockable panels (`DockLayout`), the map as the fixed center.
- A real **Find** panel replacing the toolbar search field.
- Real **Directions**: typed stops, a route, a turn-by-turn itinerary.
- **Layers** as a panel replacing the Map Layers menu.
- The toolbar back to standard height.
- Fix the city labels, which today render as solid white boxes.

## Non-goals

- Street addresses, geocoding below city level, live traffic, anything
  online. All data is local (`us.json`, installed discs).
- Directions on the TIGER vintage editions (their discs drop road names; see
  Data). Running a trip across years is a possible later feature, not this.
- Printing directions (may follow as a title-list command; not in scope).
- Trip files / YoreLink sharing.

## Anti-goals

- **Two places to do one thing.** Eric's rule for this design: every action or
  setting has exactly one visible home. Keys and the command palette reaching
  the same command are fine; a second widget is not. Concretely: no toolbar
  search field, no toolbar edition picker, no Route From/To buttons in Find,
  route totals shown once.
- Mode buttons. Panning is the only map mode; everything else is a panel or
  the map's right-click menu.
- A nostalgic copy of Streets & Trips' chrome (wizards, clip-art pushpin
  gallery, legend boxes).
- App-specific hacks in shared layers (CLAUDE.md). Anything Atlas needs from
  the toolkit is added generically.

## Why the toolbar is too tall (the bug that started this)

The window toolbar is standard. Its pinned `atlas.search` item is a
`SearchField` (`sdk/gui/internal/widgets/search-field.ts`: `padY(4)` around a
20px input = 28px) beside 22px tool buttons, so the strip grows from 30 to
37px. This design removes the search field from the toolbar, which fixes Atlas.
Whether `SearchField` should also size itself to a toolbar when placed in one
(other apps pin it) is a separate generic fix — builder's call whether to do
it in this branch; if done, it must be generic, not Atlas-keyed.

## Layout

```
┌ ATLAS — San Francisco to Chicago ───────────────────────────────┐
│ [+] [−] [◎ Fit Route]                                           │  toolbar
├───────────────┬─────────────────────────────────────────────────┤
│ Find|Directions|Pins │                                          │
│  (tab group)  │                 MAP (center)                    │
│               │                                                 │
├───────────────┤                                                 │
│ Layers        ├──────────────┬──────────────────────────────────┤
│ (own group,   │ strip ribbon │ itinerary table                  │  Itinerary
│  split below) │              │                                  │
├───────────────┴──────────────┴──────────────────────────────────┤
│ 41.31° N 105.59° W │ I-80 near Laramie, WY │ 1 in ≈ 85 mi │ Edition: Built-in │ [Panels▾] │
└─────────────────────────────────────────────────────────────────┘
```

`DockLayout` with `persistKey: "atlas"`. Default arrangement:

| id | Title | Glyph | Default place |
|---|---|---|---|
| `find` | Find | `search` | Left column, top tab group |
| `directions` | Directions | `directions` | Same group, active tab |
| `pins` | Pins | `map-pin` | Same group |
| `layers` | Layers | `database` | Left column, its own group split **below** the tab group (≈300px) |
| `itinerary` | Itinerary | `list-box` | Bottom of the center column (≈250px), closed until a route exists |

Left column ≈290px. All panels closable/floatable/pinnable as DockLayout
gives them. `dock.panelsButton()` ends the status bar. Atlas joins the list of
DockLayout apps in `.claude/rules/gui-apps.md` (the list is "at Eric's
direction"; this is his direction) — update that sentence.

## Toolbar

`window.toolbar(["atlas.zoom-in", "atlas.zoom-out", "atlas.fit-route"])`.
Nothing else. Fit Route is disabled with no route. Removed: the three mode
commands, Clear (moves to panel menus, below), Map Layers (now a panel), the
search item.

⌘F opens the Find panel (shows it if closed, activates its tab) and focuses
its field — a command `atlas.find` with no toolbar button.

## Find panel

- A `SearchField` (no magnifier — the panel header has one) at the top.
- A dim count line ("9 matches · Enter goes to the first").
- Results as a `ListView`, grouped with section rows: **Cities** (name,
  detail "CO · 587k"), **Highways** (road names, detail state + length; going
  to one fits its extent), **Pushpins** (the user's pins). Ranking by
  `fuzzyFilter` (`sdk/std/fuzzy.ts`), matches marked; replaces
  `matchCities`'s substring match.
- Typing `lat, lon` offers a **Coordinates** row that goes to that point.
- One action: **Go To** (button at the bottom, Enter, double-click). Going to
  a place centers it and shows a callout on the map (name, population, nearest
  highway, coordinates). There are no route buttons here — routing lives in
  Directions and the map menu.

## Directions panel

Top to bottom:

1. **Stops** — an ordered list, lettered A, B, C… with a coloured letter
   (A green, last red, middles amber). Each row: drag grip, letter, a place
   field, remove ×. The place field completes from the same index Find uses
   (a suggestion list under the field; pick with arrows/Enter). Rows reorder
   by drag (`reorderable`). Below: **Add Stop**, **Reverse**, **Optimize**
   (reorders middle stops: nearest-neighbour + 2-opt; fine to ~10 stops).
   An empty field can be filled by the map's right-click (below).
2. **Route** — `Segmented` Quickest / Shortest; checkboxes **Avoid
   beltways** (the only avoid option the data supports — road classes are
   Major Highway and Beltway; do not offer tolls/ferries), **Round trip**.
3. **Get Directions** — primary button. Also re-runs automatically when
   stops/options change once a route exists (builder may decide whether the
   button stays or becomes implicit; it must not duplicate anything).
4. **Summary box** — the one place route totals appear: miles · drive time;
   arrival time and driving days; gallons · fuel cost · states crossed.

**Trip settings** (departure time, mpg, fuel price, driving hours per day)
are not in the panel body (no room under the split); they are a "Trip
Settings…" dialog from the Directions panel's ⋯ menu. Defaults: depart 8:00
AM next day, 24 mpg, $1.98/gal, 8 h/day. Persisted per user.

Directions panel ⋯ menu: Trip Settings…, Clear Route.

## Itinerary panel

A `SplitView`: strip ribbon (left, ≈190px) | table (right). Header shows
"A → B → C · N steps".

**Highway shields are real shapes** (decided by Eric): the Interstate shield,
the US-route badge, a state-route oval, each with the route number set inside,
inline in the instruction text and in the ribbon. Styled text has no such run
today, so this adds a **generic toolkit capability**: a styled-text run that
draws a glyph (from `img/icons/yore/`) with a short label laid over it, sized
to the line. It must work in both the DOM and Skia renderers (Skia admission
must not silently drop it — renderer-boundary rule 2), carry an accessible
label ("Interstate 80"), and know nothing about highways: Atlas supplies the
glyph and text. Draw the three shield glyphs in `img/icons/yore/` and register
them in `css/icons.css`. The ribbon (a Canvas painter) draws the same glyphs.

**Table** (`DataTable`), columns: **#** (step number, or the stop letter on
stop rows, or ☾ on overnight rows), **Instruction** (rich text with highway
shields: "Stay on [80] into **Wyoming** toward Cheyenne"), **Head** (compass
heading), **Leg mi**, **Total**, **Time** (clock time of day, from departure +
drive time + overnight breaks). Special full-width-ish rows: stop arrivals
("Arrive Denver, CO · stop"), state-line crossings, and "Day N ends near
<town> — 8 h driven" overnight rows when hours/day is exceeded.

**Strip ribbon** (a `Canvas` drawn in a painter worker, per the workers
rule): the route straightened into a vertical ribbon. Top to bottom in route
order: stops as lettered squares, towns passed as ticks with names, state
lines as dashed full-width rules labelled with the state entered, highway
shields riding the ribbon where the road changes, junctions as a branch line
off the ribbon labelled with where it goes, cumulative miles on the left.
Vertical scale is distance, compressed where nothing happens (builder's call
on exact compression; it must stay monotonic so miles read top-down).

**Linking:** selecting a table row highlights that leg on the map (white
overdraw) and on the ribbon, and scrolls the ribbon to it; clicking the ribbon
selects the row; Enter (or double-click) zooms the map to the leg; hovering a
leg on the map selects its row.

## Pins panel

The list of pushpins (name, nearest place): click goes to it, F2 renames,
Delete removes. ⋯ menu: Clear Pushpins. (Pins already exist in the engine;
this lists them.)

## Layers panel

- **Edition** — radio list of `ROAD_SOURCES` (`data-source.ts`): Built-in
  highways, Detailed, 2006/2000/1992 Edition; each with its source and install
  state or size, and an inline **Install** that runs the existing
  `ensureDisc`/`ensureApp` flow. A note: "Directions always use the built-in
  highways."
- **Overlays** — checkboxes over `OVERLAY_SOURCES` (Detailed terrain, US
  hydrography), same install affordance.
- **Show** — checkboxes that double as the legend, each with a line sample:
  Interstates, Highways, State lines, Lakes & rivers, City labels (with a
  density choice: Major / All), Pushpins (count), Route. These toggles are new;
  the painter draws all of these today without switches.
- **Opacity** — terrain overlay slider.

This replaces `layersMenu` entirely; the edition shown in the status bar is
read-only.

## The map

- Pan/zoom as today; the pin and route modes are gone.
- **Right-click menu** (built from commands' `menuItem()` where a command
  exists): a dim header naming the spot ("I-25 near Pueblo, CO"), **Route From
  Here**, **Route To Here**, **Add as Stop**, —, **Drop Pushpin…**, **What's
  Here?** (shows the callout), —, **Center Map Here**. Route From/To fill stop
  A / the last stop (creating the route if both exist); Add as Stop inserts
  before the last stop.
- Stops drawn as lettered flags on a pole; dragging a flag moves the stop
  (re-snaps and re-routes). Dragging the route line inserts a via stop at the
  release point.
- Route drawn amber with a dark casing; selected leg overdrawn white.
- **City labels fixed** — readable text on a dark plate, not white boxes.

## Status bar

Cursor lat/lon · nearest road and town under the cursor · scale ("1 in ≈ 85
mi") · edition · Panels▾. **No route totals** (they live in Directions).
Transient messages ("Loading roads…") keep a place here.

## Data (what directions need)

Today `RoadFeature` is `{ pts, cls }` — the road `name` in `us.json` (present
on ~2,093 of 2,165 roads, e.g. `"80"`, `"GSP"`) and `type` are dropped, and
graph edges are `{ to, w }`. Required:

- Carry `name` and class onto every graph edge.
- **Route kind (Interstate / US / State):** `us.json` cannot tell them apart
  today ("101", "1", "30" are US routes, not interstates).
  `scripts/build-mapdata.mjs` drops Natural Earth's `level` field from
  `ne_10m_roads`; regenerate `us.json` keeping it (as a compact `lvl`), so
  shields, instruction text ("US-30", "I-80", "CA-1") and the Layers
  Interstates / Highways toggles are correct. Never guess the kind from the
  number. (My call: rebuild the data rather than degrade the UI.)
- **Legs:** collapse consecutive edges with the same name. At each change,
  the bearing difference picks the verb (continue / bear left|right / turn
  left|right / take the exit onto); leg bearing gives the heading; the nearest
  of the 97 cities ahead along the leg gives "toward …"; the nearest city to
  a leg gives "near …".
- **State crossings:** test leg points against the state rings already in
  `us.json`.
- **Times:** speed by class (Major Highway 65 mph, Beltway 55 mph). Quickest
  weights edges by time, Shortest by miles. Penalise a name change ≈2 min so
  routes don't zig-zag between parallel roads.
- **Junction snapping** merges vertices on a 0.01° grid, so overpasses can
  become junctions; acceptable at this scale with the name-change penalty, or
  merge only at feature endpoints — builder's call.
- **Search performance:** Dijkstra with a linear-scan queue and an O(n)
  nearest-node scan are fine for the base map (~8k vertices). Add a binary
  heap. Multi-stop routing and Optimize run in a worker if any measured run
  exceeds ~50 ms (workers rule).
- **Every disc edition** (Detailed and the TIGER years) drops road names
  (`build-atlas-data-iso.mjs`, `build-tiger-edition.mjs`), and TIGER loads by
  viewport tile. Directions always route on the built-in network; the route
  still draws over whichever edition is shown, and the Layers note says so for
  every disc edition. (My call.)

All of the above is pure, headless, and `bun test`-ed in `store.ts` (or a new
`directions.ts` beside it): graph with names, routing, legs/instructions,
state crossings, times/overnights, optimize.

## Code shape

- `view.ts`: DockLayout + panels, commands, toolbar, status bar. Each panel
  may be its own module (`find-panel.ts`, `directions-panel.ts`, …); view
  code stays UI-only (`.claude/rules/gui-apps.md`).
- `store.ts` / new pure modules: search index, routing, itinerary model,
  trip settings, stops list state.
- `map-canvas.ts` / `map-worker.ts`: drawing route/stops/selection/labels,
  layer visibility, right-click hit info (nearest road/city to a point),
  flag/route dragging.
- `help.md`: rewritten for the new UI.
- Remove: mode commands and `AtlasMode`, the suggestion popup, `layersMenu`.

## Left to the builder

Ribbon compression rule; the glyph-with-label run's exact API name and fluent shape; exact speeds/penalties; whether Get Directions is a
button or implicit; panel module split; whether to also make `SearchField`
toolbar-height generically; the exact wording of instructions within the verb
set above.

## Calls made in conversation (for Eric to confirm while reading)

- Fit Route stays in the toolbar (map view action), not in Directions.
- Route totals appear only in the Directions summary box (not status bar, not
  Itinerary header).
- Find's only action is Go To.
- Trip settings live in a dialog from the Directions ⋯ menu.
- `us.json` is regenerated to carry route kind (Interstate/US/State).
- Directions always route on the built-in highways, whatever edition shows.
