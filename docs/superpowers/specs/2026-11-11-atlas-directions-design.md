# Atlas: a fully-featured road atlas

Status: design, under review (conversation 2026-11-11). Mockups referenced below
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

## Roadmap (agreed with Eric, 2026-11-11)

Five projects, in this order. Each gets its own implementation plan and PR
(this document is the shared design; a project may add a design addendum
before its plan if it needs one).

1. **Foundations** — performance measurement and fixes; dock panels; Find;
   Layers; directions on the built-in map and Detailed (Natural Earth); the
   itinerary, strip-map ribbon and shield runs; measure distance + radius;
   overview inset + scale bar; saved views; keyboard navigation; read
   directions aloud; label fix; toolbar fix.
2. **TIGER** — our own TIGER reader; directions on 1992/2000/2006; address
   search; rebuilt disc format; manual publishing; the national build.
3. **Trips** — `.trip` documents; printed strip-map booklet; YoreLink shared
   trips; Calendar / Mail / `atlas:` links; annotations; Wren scripting.
4. **Places** — place info cards (gazetteer); points of interest with
   "along route"; elevation profile on the ribbon (one new public-data disc).
5. **Time** — Compare years and Drive the year (both on the road matcher).

## Goals

- Dockable panels (`DockLayout`), the map as the fixed center.
- A real **Find** panel replacing the toolbar search field.
- Real **Directions**: typed stops, a route, a turn-by-turn itinerary.
- **Layers** as a panel replacing the Map Layers menu.
- The toolbar back to standard height.
- **Directions on every edition**: the built-in map, Detailed, and the
  1992 / 2000 / 2006 TIGER editions, routed on that edition's own roads.
- **Street-address search** on the TIGER editions ("123 Main St, Middletown,
  CT"), from TIGER's address ranges.
- **Compare years**: run the same trip on two TIGER editions and see what the
  road network changed between them; **Drive the year**: scrub between
  editions and watch the route's roads change.
- **Trips** as documents: saved, printed as a strip-map booklet, shared live
  over YoreLink, sent to Calendar and Mail, opened from `atlas:` links.
- **Place info, points of interest, elevation profile, measure, annotations,
  overview inset, saved views, Wren scripting** (see Additional features).
- Fix the city labels, which today render as solid white boxes.
- Find out why Atlas is sometimes very slow to render, fix it, and keep it fast
  (see Performance).

## Non-goals

- Live traffic, anything online at runtime. All data is local (`us.json`,
  installed discs); sources are downloaded only at build time.
- Addresses on the built-in map or Detailed (Natural Earth has none).
- One-way streets, turn restrictions and speed limits: no source we use has
  them (see "What the data cannot do").
- CSV pushpin import, avoid-area / prefer-road routing, trip schedules
  (dwell times, fuel stops, arrive-by), GPS/NMEA playback, map styles,
  YoreNet neighbors on the map, the detachable "navigator" ribbon window,
  re-routing a mailed trip on the recipient's edition. Offered and not chosen
  (2026-11-11); candidates for a later round.
- Gas stations and lodging as points of interest (no public-domain source).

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

## Correctness bar

Eric's standard for this project: everything is done absolutely correctly.
Concretely:

- Every claim about a data source is checked against the source files, not
  recalled. Field lists below were read from real files (2026-11-11).
- Every derived fact (route kind, connectivity, an address's position, an
  instruction's verb) has a stated rule and known-answer tests.
- The router is tested against an exhaustive search (the oracle, below).
- What the data cannot know is disclosed in the UI, never papered over.

## What the data cannot do (accepted by Eric)

TIGER/Line has **no one-way, turn-restriction, speed or lane attributes**
(FHWA-HRT-10-073 ch. 3: "Nor is there attribute data in TIGER/Line® that
identifies one-way verses two-way road segments or restrictions on turning
movements"; the 2006 Record Type 1 dictionary has no such field; the
commercial navigation datasets added these on top of TIGER). Natural Earth has
none either. So directions follow the data, not the road:

- Directions on any edition show a standing one-line note in the Directions
  panel naming the limit for that edition, e.g. "1992 map: no one-way or turn
  data; times are estimates."
- Drive times are estimates from road class (table below), labelled as such
  in the summary.
- An address the edition's ranges cannot place is "Not found in the 1992
  map" — never a guess or a snap to the street's midpoint.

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
  to one fits its extent), **Addresses** (TIGER editions only; see Address
  search), **Pushpins** (the user's pins). Ranking by
  `fuzzyFilter` (`sdk/std/fuzzy.ts`), matches marked; replaces
  `matchCities`'s substring match.
- Typing `lat, lon` offers a **Coordinates** row that goes to that point.
- Find searches the edition shown in Layers. On an edition without addresses,
  an address-shaped query shows one dim row: "Street addresses need a TIGER
  edition — choose one in Layers."
- Cities come from the edition: `us.json`'s 97 cities on the built-in map,
  Detailed's cities, TIGER's places (RTC names) on a TIGER edition.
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
2. **Route** — `Segmented` Quickest / Shortest; checkboxes **Avoid tolls**
   (Natural Earth editions: its `toll` flag; hidden on TIGER, which has no toll
   attribute), **Avoid ferries** (where the edition marks ferries: Natural
   Earth `featurecla: Ferry`, TIGER CFCC A65), **Round trip**; **Compare with**
   (a `Select`: None, or another installed TIGER edition — see Comparing
   years; shown only when the edition is a TIGER year and another is
   installed).
   Below: the data-limits note for this edition (see above).
3. **Get Directions** — primary button. Also re-runs automatically when
   stops/options change once a route exists (builder may decide whether the
   button stays or becomes implicit; it must not duplicate anything).
4. **Summary box** — the one place route totals appear: miles · drive time
   (labelled "est."); arrival time and driving days; gallons · fuel cost ·
   states crossed. While comparing, it has two rows, one per edition, with
   the difference.

**Trip settings** (departure time, mpg, fuel price, driving hours per day)
are not in the panel body (no room under the split); they are a "Trip
Settings…" dialog from the Directions panel's ⋯ menu. Defaults: depart 8:00
AM next day, 24 mpg, $1.98/gal, 8 h/day. Persisted per user.

Directions panel ⋯ menu: Trip Settings…, Clear Route.

## Itinerary panel

A `SplitView`: strip ribbon (left, ≈190px) | table (right). Header shows
"A → B → C · N steps". While comparing years, a `Segmented` in the header
switches the table between **Steps** and **Changes** (see Comparing years);
the ribbon shows the shown edition's route with changed stretches marked.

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
  `ensureDisc`/`ensureApp` flow. An installed disc built before directions
  existed (no routing graph; see Disc format) is marked "Update for
  directions" with the same Update affordance.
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

## Editions and routing rules

- **The route uses the edition shown in Layers** (one place to choose).
  Switching edition re-routes the current stops on the new edition's roads.
- A stop is stored as what the user gave (a place name, an address, a map
  point) plus the point it resolved to. On an edition switch each stop is
  re-resolved on the new edition: a place or address that does not exist there
  turns its row amber with "Not in the 1992 map" and the route stops at the
  previous stop until it is fixed; a map point re-snaps to the nearest routable
  road.
- Snapping a point to the network uses the nearest routable segment (not the
  nearest node), and the route starts at the projected point on it.

## Data: sources, what we keep, and how

Field names and value sets below were read from the real files on
2026-11-11 (Natural Earth `ne_10m_roads.geojson`; TIGER Middlesex County CT,
FIPS 09007, for 1992, 2000 and 2006).

### Built-in map (`us.json`, Natural Earth)

`scripts/build-mapdata.mjs` keeps only `name` and `type`, and only Major
Highway and Beltway. Natural Earth's US roads carry (7,417 features):
`type` (Secondary Highway 5,110 · Major Highway 2,015 · Beltway 160 · Road 78 ·
Ferry Route 49 · Bypass 5), `level` (Federal 4,287 · State 1,625 · Interstate
1,352 · Ferry 47 · Other 39 · U/C 5 · none 62), `toll` (206), `expressway`
(1,680), `prefix` (US 3,353 · I 96), `namealt`.

Rebuild `us.json` keeping, per road: `name`, `type`, `level`, `toll`,
`expressway`, `namealt`; include Secondary Highways and ferries. Route kind
comes from `level` (and `prefix`), never from the number. Size budget: state
the before/after size; if it grows past ~1.5 MB, split roads into their own
lazily loaded file rather than drop fields. A fresh download may differ from
the June 2026 one: diff the old and new `us.json` and account for every change.

### Detailed (Natural Earth, disc)

`build-atlas-data-iso.mjs` keeps only road points. Rebuild keeping the same
fields as `us.json`, so Detailed routes like the built-in map at higher
density.

### TIGER editions (1992 / 2000 / 2006)

**Reader:** our own Bun reader for the legacy fixed-width TIGER/Line record
files (decided by Eric), replacing the GDAL ≤3.10 OGR TIGER driver
dependency. It reads each record type we use, per vintage layout, and is
unit-tested against each year's documented layout using the CT files as
fixtures. File naming differs (1992 `.F51`… vs 2000/2006 `.RT1`…). The
reader fails the build on a malformed record; it never skips silently.

**Record Type 1** (complete chain; 228 columns, same positions in all three
CT files — verify against each year's dictionary): TLID 6–15, FEDIRP 18–19,
FENAME 20–49, FETYPE 50–53, FEDIRS 54–55, CFCC 56–58, FRADDL 59–69, TOADDL
70–80, FRADDR 81–91, TOADDR 92–102, imputed-address flags 103–106, ZIPL
107–111, ZIPR 112–116, … PLACEL/PLACER, FRLONG/FRLAT 191–209, TOLONG/TOLAT
210–228. Also needed: RT2 (shape points), RT4/RT5 (alternate feature names),
RTC (place names by FIPS), RT6 (additional address ranges) — confirm each
year's layout from its documentation before relying on it.

**Measured in the CT county:**

| | 1992 | 2000 | 2006 |
|---|---|---|---|
| road chains (CFCC A*) | 12,209 | 14,783 | 14,633 |
| named | 10,121 (83%) | 12,086 (82%) | 11,958 (82%) |
| with an address range | 6,582 (54%) | 9,457 (64%) | 9,418 (64%) |
| codes outside the 2006 CFCC list | A01 6,008 · A00 230 · A05 3 | — | — |
| provisional (P-prefix) | — | — | P41 32 |
| A74 driveways | — | 1,532 | 1,521 |

**TLIDs are NOT stable across vintages.** Measured in the CT county: 3,904 of
1992's 12,209 road TLIDs have no road chain with that TLID in 2006 (3,369 are
already gone by 2000); 2000→2006 loses 364. The lost ones include stretches of
roads that plainly still exist (Main St, Boston Post Rd), re-surveyed under new
TLIDs, and their coordinates moved too, so exact geometry does not match
either. Comparing years therefore uses a matcher (see Comparing years).

**Names and route kind.** Normalise the vintages' spellings ("I- 95" in 1992,
"I-95" later; "State Highway 9", "US Hwy 1") into a route kind + number with a
table-driven parser and tests per spelling seen. A chain's display name is its
primary name; a route number may come from an alternate name (Route 9 is filed
as "Chester Bowles Hwy" with "State Highway 9" as an alternate), so
instructions use the route number when one exists: "Take [CT 9] (Chester
Bowles Hwy) north".

**Connectivity — the planar-topology trap.** TIGER is planar: chains meet at
every crossing, so a freeway shares nodes with streets and even railroads that
pass under or over it. Measured: in 2000, 116 of 327 nodes on limited-access
chains (CFCC A1x) are shared with a non-ramp, non-freeway chain; in 1992, I-95
shares a node with Amtrak (filed as a road, A40). Rule: **a limited-access
chain connects to a non-limited-access chain only through a ramp chain (A63),
or at a node where the limited-access road ends** (no other A1 chain with the
same route continues from that node). Railroads and non-road CFCCs are never
in the graph. Test against hand-checked interchanges in the CT fixture (a
real exit, an overpass with no exit, a freeway terminus).

**Road classes (CFCC).** Meanings from the Census CFCC list (A1x primary
limited access — interstates and some toll roads; A2x primary without
limited access, mainly US highways; A3x secondary and connecting, mostly
state highways; A4x local; A5x 4WD trail; A6x special: A61 cul-de-sac, A62
traffic circle, A63 access ramp, A64 service drive, A65 ferry crossing; A7x
other thoroughfare: A71 walkway, A72 stairway, A73 alley, A74 driveway).
Routable: A1–A4, A61–A65 (A65 only unless Avoid ferries), and P-prefix
provisional roads classed by their numeric part (the CFCC list: "The numeric
portion of the CFCC still classifies the street as if an 'A' were
preceding it"). Not routable: A5x, A7x, and every non-A class. The existing
TIGER build keeps only `A*`, so it already drops the P roads; the rebuild
keeps them.

**1992's codes.** 1992 uses A00, A01 and A05, which are not in the 2006 list
(6,241 chains in the CT county, mostly named local roads). Their meaning must
be read from the 1992 TIGER/Line documentation before the build relies on
them; until confirmed the build fails on an unknown code rather than guess.
(Expected, unconfirmed: the older scheme's local-road codes → routable as
A4.)

**Speeds (estimates, labelled as such):** A1 60 mph, A2 50, A3 40, A4 25,
A61/A62/A64 15, A63 ramp 30, A65 ferry: crossing time from length at 10 mph. Natural Earth:
Interstate/expressway 65, other Major Highway 55, Secondary 45, Beltway 55.
One table in code, cited in Help.

### Disc format (all discs)

- `meta.json` gains `format: 2`. A disc without it has no routing data; the
  app keeps drawing it and shows "Update for directions" (Layers) and a
  matching line in Directions — never a broken or silent route.
- A TIGER disc carries, beside the drawing tiles:
  - a **routing graph**: limited-access, primary, secondary, ramp and ferry
    chains nationwide (A1, A2, A3, A63, A65), with names, route kind and
    lengths, as compact binary;
  - **local routing tiles**: every routable chain bucketed by tile, loaded
    around each stop for the first and last miles;
  - an **address index**: per ZIP and per place, normalised street name →
    chains with their ranges, parity and side;
  - place names.
- Measure each part's size on one state before fixing the layout; report the
  national estimate. Publishing rebuilt discs to R2 changes every user's
  install and needs Eric's explicit go-ahead at that time.

#### Measured (project 2)

A one-off measuring tool for the Task 9 layout decision (since deleted: a
built disc's real part sizes, counts and timings are its `<iso>.json`,
written by `scripts/atlas/build-tiger-edition.mjs`) on 2026-11-12. Environment: Apple M1
Pro (10 cores), macOS arm64, Bun 1.4.2, on a shared, loaded host. Window
radius 2 (5×5 tiles, grown to 8), Shortest tile budget 600, both counted in
tiles. Every county of each state is merged by TLID. Address, places and
highways are stand-ins (the real builders are Tasks 10 and 11): one entry per
kept range side under its primary name, the counties' localities and ZIPs,
and one row per graph route. "Nat." scales the state's bytes by 29.5 M
national road chains (the 1992 build note) ÷ the state's road chains:
CT 1992 ×156, CT 2006 ×149, WY ×82.

| Edition | Tile | Tiles | graph.bin | geom | local.bin | Address | Places | Highways | 3×3 mean | Window mean | Window grew | Largest r reached | Unreached: island + cut |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| CT 1992 | 0.025° | 2,371 | 1.46 MB | 0.51 MB | 7.93 MB | 5.67 MB | 7.7 kB | 9.5 kB | 46 kB | 116 kB | 0.4% | 2 | 7 + 0 |
| CT 1992 | 0.05° | 621 | 1.46 MB | 0.51 MB | 7.05 MB | 5.63 MB | 7.7 kB | 9.5 kB | 141 kB | 346 kB | 0.4% | 2 | 7 + 0 |
| CT 1992 | 0.1° | 177 | 1.46 MB | 0.51 MB | 6.77 MB | 5.58 MB | 7.7 kB | 9.5 kB | 443 kB | 1.07 MB | 0.4% | 2 | 7 + 0 |
| CT 2006 | 0.025° | 2,370 | 0.74 MB | 0.28 MB | 8.11 MB | 6.67 MB | 7.8 kB | 12 kB | 49 kB | 120 kB | 0.4% | 2 | 7 + 0 |
| CT 2006 | 0.05° | 621 | 0.74 MB | 0.28 MB | 7.27 MB | 6.61 MB | 7.8 kB | 12 kB | 148 kB | 356 kB | 0.4% | 2 | 7 + 0 |
| CT 2006 | 0.1° | 177 | 0.74 MB | 0.28 MB | 7.03 MB | 6.56 MB | 7.8 kB | 12 kB | 464 kB | 1.12 MB | 0.4% | 2 | 7 + 0 |
| WY 1992 | 0.025° | 39,543 | 1.44 MB | 0.93 MB | 41.2 MB | 1.29 MB | 5.8 kB | 7.4 kB | 15 kB | 44 kB | 15.3% | 8 | 8 + 2 |
| WY 1992 | 0.05° | 10,437 | 1.44 MB | 0.93 MB | 28.2 MB | 1.28 MB | 5.8 kB | 7.4 kB | 36 kB | 88 kB | 3.1% | 5 | 8 + 0 |
| WY 1992 | 0.1° | 2,767 | 1.44 MB | 0.93 MB | 23.4 MB | 1.28 MB | 5.8 kB | 7.4 kB | 99 kB | 248 kB | 0.4% | 2 | 8 + 0 |
| WY 2006 | 0.025° | 36,830 | 0.39 MB | 0.29 MB | 36.9 MB | 2.46 MB | 8.3 kB | 8.6 kB | 16 kB | 101 kB | 52.9% | 8 | 68 + 200 |
| WY 2006 | 0.05° | 10,219 | 0.39 MB | 0.29 MB | 25.3 MB | 2.44 MB | 8.3 kB | 8.6 kB | 36 kB | 140 kB | 31.3% | 8 | 68 + 4 |
| WY 2006 | 0.1° | 2,755 | 0.39 MB | 0.29 MB | 20.9 MB | 2.43 MB | 8.3 kB | 8.6 kB | 95 kB | 289 kB | 8.8% | 5 | 68 + 0 |

"Window grew" is the share of 2,000 random stops whose window grew past
radius 2; "largest r reached" is the largest radius at which a stop reached
the graph. Unreached stops end at radius 8 without reaching it: an "island"
stop's piece of the state holds no graph node at all (at most 227 nodes;
harmless), while a "cut" stop's piece does, so its window was too small and
the composite router finds no route where the exact one does. WY 2006, whose
graph is a fifth of 1992's, has cut stops at 0.05° (4 of 2,000) and 0.025°
(200); 0.1° has none.

National estimates. graph.bin: 228 MB (from CT 1992), 111 MB (CT 2006),
119 MB (WY 1992), 32 MB (WY 2006), all under the 400 MB ceiling.
graph-geom.bin: 23–79 MB. Decoding graph.bin (`decodeGraph`, Bun, median of
7) scaled the same way: at most 0.6 s, under the 10 s ceiling. local.bin at
0.05°: 1.09–1.10 GB (CT-scaled) to 2.1–2.3 GB (WY-scaled). Address stand-in:
0.88–0.99 GB (CT-scaled).

2000 (0.05°, no oracle): CT graph.bin 0.75 MB, local.bin 7.32 MB (national
110 MB and 1.08 GB); WY graph.bin 0.38 MB, local.bin 24.0 MB. Its files
carry impute flag 2, which the 2000 doc does not define (9 sides in CT, 29 in
WY); such sides are kept and counted.

Statewide oracle on CT (150 near pairs within one tile, 150 far pairs more
than 30 km apart; the same far pairs at each tile size). First run, with the
composite route as Quickest's answer:

| Edition | Tile | Quickest far misses (max) | Shortest approximate | Ellipse tiles max / mean | Near |
|---|---|---|---|---|---|
| CT 1992 | 0.025° | 6 (5.21%) | 73 / 150 | 592 / 122.7 | identical |
| CT 1992 | 0.05° | 1 (1.23%) | 0 / 150 | 577 / 99.1 | identical |
| CT 1992 | 0.1° | 0 | 0 / 150 | 161 / 31.0 | identical |
| CT 2006 | 0.025° | 10 (8.58%) | 71 / 150 | 594 / 118.6 | identical |
| CT 2006 | 0.05° | 6 (4.10%) | 3 / 150 | 562 / 87.5 | identical |
| CT 2006 | 0.1° | 3 (2.14%) | 0 / 150 | 222 / 29.7 | identical (1 tie) |

The Quickest misses ran through streets the graph does not hold (three
chains, TLIDs 3513346, 3513226, 3513248, between US 6 and an I-84 ramp, are
in two of 2006's three 0.1° misses), so by ruling Quickest is now exact the
way Shortest is: the composite's time T bounds the best route's length by
T at 60 mph, and the exact search runs over the tiles meeting that ellipse
(`routeLeg`; budget `ROUTE_TILE_BUDGET` = 600 tiles for both objectives;
over it the leg is approximate, "by main roads (long trip)"). When the
windows find no route, rings of tiles grow around the stops that do not
reach the graph, up to the budget, and the leg ends "unroutable" (a stop's
piece of the map is complete and reaches neither the graph nor the other
stop) or "no route within budget".

Second run, at the fixed tile size 0.05° (`TILE_DEG`; `MAX_WINDOW_RADIUS`
8). The bar: every leg whose ellipse fits is identical to exact.

| Edition | Misses | Approximate, Quickest | Approximate, Shortest | Worst approximate excess over exact, Quickest / Shortest | Ellipse tiles, Quickest max / mean | Shortest max / mean | Over-budget Quickest needs, max / mean | Time |
|---|---|---|---|---|---|---|---|---|
| CT 1992 | 0 | 57 / 300 legs (all far) | 0 / 300 | 0.00% / — | 595 / 169.5 | 577 / 99.1 | 1,622 / 901 | 95 s |
| CT 2006 | 0 | 45 / 300 | 3 / 300 | 4.10% / 4.46% | 599 / 177.0 | 562 / 87.5 | 1,836 / 946 | 90 s |
| Middlesex 1992 (test) | 0 | 0 | 0 | — | 483 / 107.1 | 79 / 18.6 | — | 25 s (both years) |
| Middlesex 2006 (test) | 0 | 0 | 0 | — | 490 / 115.3 | 76 / 20.6 | — | |

Every unreached stop was also routed (both objectives) to a stop that
reached the graph: WY 2006's 4 cut stops now route (8 legs, all approximate
— the partner is far — worst excess Quickest 4.98%, Shortest 17.42%), its 68 island stops are "unroutable" (136 legs), and
CT's and WY 1992's unreached stops are all islands, "unroutable" — no leg
disagrees with the exhaustive search. "No route within budget" never
occurred where a route exists. Where no route exists, a stop whose piece
holds a graph node is never proven cut off, so such pairs end "budget"
rather than "unroutable" (on the one-county Middlesex fixture, 4 of 6 such
pairs in 1992 and 2 of 7 in 2006; none on statewide CT). An approximate leg is never cheaper than exact; CT 1992's 57 approximate
Quickest legs all equal it, CT 2006's average 0.23% over (worst 4.10%), and
its three Shortest ones 2.99% (worst 4.46%). The worst seen anywhere is
Wyoming's 17.4% Shortest, which is what "by main roads (long trip)" stands
for. About a third of CT's far Quickest legs are approximate at 600
tiles; covering every CT pair would take about 1,850 tiles, but most of an
ellipse's tiles lie outside the state or over water and are empty, so a
budget counted in loaded bytes would serve better than one in tiles.
CT's far pairs top out near 130 km, so national trips will be approximate
more often.

`TILE_DEG` is fixed at 0.05°: it passes the bar with the smallest windows
that keep Shortest's ellipses within budget (0.025° put half the far
Shortest legs over it) and a third of 0.1°'s window bytes.

#### National builds (Task 18)

`build-tiger-edition.mjs --states all --source dir:~/Library/Caches/pc/tiger-sources`
(the local source mirror; every county archive checked against its sha256
manifest), run locally on 2026-11-12/13: Apple M1 Pro (10 cores, 32 GB),
macOS arm64, Bun 1.4.2, tippecanoe (Homebrew) and xorriso on PATH,
`ATLAS_POOL=8`, `BUCKET_DEG` 0.5, max zoom 14, publish off. Every county of
every state and DC (3,141 a year); none skipped. CI's lima runner built 1992
too (run 43335368399, same ISO size and parts, peak RSS 3,740 MB in Bun on
Linux, 65 min); its sha256 differs only by the Rock Ridge owner fields,
which the ISO builder pins since.

| | 1992 | 2000 | 2006 |
|---|---|---|---|
| ISO bytes | 4,354,932,736 | 4,488,953,856 | 5,920,587,776 |
| sha256 | `c048cd80…06d4` | `bdacd442…c5c7` | `395b5f40…35eb` |
| roads.pmtiles | 2,355,675,720 | 2,334,943,296 | 2,941,077,462 |
| graph.bin / graph-geom.bin | 243,082,306 / 105,137,729 | 76,143,426 / 35,624,038 | 86,742,373 / 62,565,967 |
| local.bin | 1,271,188,918 | 1,319,225,054 | 2,026,147,960 |
| address (51 shards) | 377,056,860 | 720,121,259 | 801,051,094 |
| places.json.gz / highways.json.gz | 1,476,116 / 798,879 | 1,560,130 / 826,151 | 1,624,546 / 841,249 |
| road chains (A/P) | 29,544,698 | 31,973,658 | 39,192,282 |
| by class A0 / A1 / A2 / A3 / A4 | 4,083,857 / 261,045 / 2,151,561 / 5,771,969 / 16,947,948 | — / 242,765 / 897,839 / 1,487,707 / 27,025,677 | — / 328,215 / 997,897 / 1,883,180 / 32,035,756 |
| A5 / A6 / A7 / P (all) | 123,897 / 186,204 / 18,217 / — | 459,202 / 189,512 / 1,649,271 / 21,686 | 621,646 / 311,262 / 2,721,292 / 293,034 |
| routable chains (merged) | 29,400,073 | 29,862,676 | 35,632,106 |
| graph nodes / edges | 2,177,416 / 2,977,140 | 531,111 / 670,569 | 631,579 / 786,183 |
| local tiles | 327,516 | 321,485 | 321,891 |
| address entries | 18,903,554 | 37,097,426 | 42,904,577 |
| a0xRouted | 59,517 | — | — |
| skipped ranges / excluded sides | 71,183 / 0 | 430,264 / 0 | 755,767 / 71,195 |
| boundary copies merged / resolved | 2,524 / 0 | 79 / 0 | 201,973 / 300 (91 P/A, 89 name case, 21 names, 47 ranges, 52 states) |
| left out or renamed | 5 codes named twice (PA place 69336 in 67 counties) | 1 unknown CFCC (P83, MO) | — |
| peak RSS: Bun / tippecanoe | 9,377 MB / 1,866 MB | 5,757 MB / 2,015 MB | 6,359 MB / 2,652 MB |
| wall time | 2,386 s | 2,369 s | 3,112 s |

Where the time goes (2006; 1992 and 2000 are alike in shape):
tippecanoe 1,621 s (2.8 cores), the bucket passes 852 s (1.45 cores), the
county pass 468 s (assembly 293 s, drawing and bucket filing 70 s; unzip
overlapped), address shards 100 s, graph build 9 s, xorriso 7 s. A CPU
profile of New Jersey's build puts half of the bucket pass in the forced
full GC before every bucket (`collectGarbage`, 4,005 buckets nationally),
then JSON parse/stringify of the bucket records and the spool writes.

The route-like names the parser leaves unparsed (top patterns, all years):
county and township highways ("County Hwy N", "Township Highway N"), bare
"Highway N"/"Route N", forest and Indian routes, and some real state and US
spellings, listed as follow-ups: "Illinois Route N", "Vt Rte N", South
Carolina's secondary "State Hwy S-N-N", and the business, bypass and scenic
forms ("US Hwy N (Bus)", "United States Highway N Byp", "US Hwy N Business",
"State Highway N (Scenic)").

#### National follow-ups (Task 18b)

A 2006 rebuild with Task 18b's changes (same machine and mirror, tippecanoe
2.79.0 pinned, xorriso 1.5.8.pl02; 2026-11-13): 5,927,141,376 bytes,
sha256 `b4cad2f6…bdc8`, wall 2,940 s. The bucket passes took 614 s (852 s
before; CPU 632 s instead of 1,231 s): they force a full collection only
once Bun's heap has grown 512 MB, not before every bucket. The new route
spellings give 823,053 graph edges (786,183), 34,038 highway rows (21,636)
and 859,948 unparsed route-like names (1,001,770); places.json.gz carries
each town's `roads` (1,796,448 bytes), which Find ranks by.

The routing worker, measured in the app's own route worker driven through
the page (Task 18b fix round): peak V8 heap / peak typed-array buffers
(graph buffer, cost tables, search state) / total, for one plan.

| Trip | 2006 | 1992 |
|---|---|---|
| Hartford → Boston (by main roads) | 193 / 135 / 318 MB | 167 / 306 / 473 MB |
| Seattle → Miami (by main roads) | 189 / 145 / 330 MB | 200 / 554 / 747 MB |
| Baltimore centre → east (exact, 4.0 MB ellipse) | 219 / 155 / 374 MB | 176 / 305 / 480 MB |
| Boston City Hall point (an island piece in 2006) | 151 / 140 / 286 MB | 172 / 311 / 483 MB |

Before Task 18b (2006, same trips): 380–390 MB of heap on the long trips
and 1.1 GB for the island stop. Resident after a plan: 2006 75–87 MB heap
+ 105 MB buffers, 1992 96 MB + 285 MB. A plan started while another runs
peaks at 208–287 MB of heap (2006) before the first's garbage is collected.
`ROUTE_BYTE_BUDGET` is 4 MB (was 5 MB). Follow-up for the total footprint:
stream graph.bin from its Blob into only the arrays the router reads, instead
of keeping the whole decoded buffer (87 MB in 2006, 243 MB in 1992); 1992's
Seattle → Miami search state reached ~270 MB of typed buffers.

### Connectivity on the Natural Earth editions (decided 2026-11-11, revised 2026-11-12)

Natural Earth lines are only partly noded (in the full file 17,634 of 55,511
distinct endpoints touch no other line), it never nodes a crossing (5 shared
interior vertices in the whole US set), and there are no ramps. The first rule
— roads meet only at endpoints and T-junctions, never at a crossing, and never
T-join an Interstate or expressway — left the largest component at 23% of
nodes (46% of km) on the built-in map and 33% / 57% even on unsimplified data,
so it was replaced (ruling 2026-11-12). Rule (`apps/atlas/network.ts`):

- Every crossing of two roads (any classes; ferries excluded) is a junction:
  both roads are split there.
- Endpoints within 50 m are one node (merged nearest pair first; no node spans
  more than 100 m).
- An endpoint within 50 m of another road's interior is a T-junction: the
  nearest such road is split at the projected point (any class; never a
  ferry).
- A road end still dangling (one edge) is bridged to the nearest point on
  another road within 1 km by a connector edge whose length is the real gap,
  marked so an itinerary never names it. Ferries get no connectors.
- Then every piece of the network other than the largest (by road length) is
  linked to the largest by one more connector: from the piece's non-ferry
  node nearest a non-ferry road of the largest, to the nearest point on it,
  within 10 km (`linkMeters`; ruling 2026-11-12: the islands are fixed in the
  data, not accepted). Before it, Tucson and El Paso snapped to islands (AZ
  210, TX 20) and about 4% of random city pairs could not route.
- Routing reads its own geometry, `apps/atlas/us-routing.json`
  (`node scripts/build-mapdata.mjs <dir> --routing`): every Natural Earth
  vertex at 5 decimals, MultiLineString parts kept apart, the same per-road
  attributes as `us.json` (2.0 MB). Drawing keeps `us.json`, whose 0.015°
  simplification moves interiors up to ~1.6 km.

Measured on `us-routing.json` (7,362 roads, 76,944 vertices; join 50 m;
`bun scripts/atlas/measure-junctions.mjs`; bun on an M1 Pro):

| bridge | link distance | crossings | T-junctions | connectors | island links | dangling ends | components | largest (nodes) | largest (km) | build |
|---|---|---|---|---|---|---|---|---|---|---|
| none | none | 10,364 | 1,044 | 0 | 0 | 4,003 | 409 | 90.2% | 93.47% | 94 ms |
| 1 km | none | 10,364 | 1,044 | 2,762 | 0 | 1,047 | 75 | 98.8% | 99.42% | 107 ms |
| 1 km | 10 km | 10,364 | 1,044 | 2,762 | 63 | 977 | 12 | 99.8% | 99.85% | 118 ms |
| 2 km | none | 10,364 | 1,044 | 3,173 | 0 | 605 | 40 | 99.4% | 99.69% | 100 ms |
| 5 km | none | 10,364 | 1,044 | 3,560 | 0 | 183 | 19 | 99.7% | 99.79% | 118 ms |

The shipped rule is the 1 km bridge plus 10 km island links. What stays off
the main network then is 9 ferries whose ends lie more than 50 m from a road
(Lake Michigan, Long Island and Block Island Sounds, Beaver Island,
Nantucket, Isle Royale, Puget Sound) and two short stretches more than 10 km
from the rest (AZ 89 near -111.88, 34.79; IL 29 near -89.39, 41.21).

1 km is the smallest bridging distance reaching the 98%-of-km target. The join
distance barely matters under this rule (25 / 50 / 100 m all give 99.42% of
km at 1 km bridging), so 50 m stays. The largest pieces left off the main
network by bridging alone (before island links) are listed in the Atlas PR
body for a human to judge (Lake Michigan and Long Island Sound ferries whose ends lie more than 50 m from a road;
stretches of US 70, 27, 81, 90, 57 and 79 with gaps over 1 km).
Known-answer tests on real data (an interchange, an overpass, a T-junction)
come with the router.

### Publishing (decided 2026-11-11)

- Disc workflows (`atlas-data-disc.yml`, `atlas-vintage-disc.yml`) become
  manual-only (`workflow_dispatch`); no push to `main` publishes a disc.
- "Directions on every edition" is done only when the national build has run
  for all three TIGER years and Detailed, with sizes measured and recorded.
  Publishing each disc to R2 still needs Eric's explicit go-ahead at the time.

## Routing

- A* / bidirectional Dijkstra with a binary heap over edges carrying length,
  class, route kind, name and toll/ferry flags. Quickest weights by estimated
  time, Shortest by length; a name/route change costs ≈2 min so routes don't
  zig-zag between parallel roads.
- On TIGER: the long middle on the routing graph, local tiles around each
  stop until the search reaches the graph.
- **Oracle:** on the CT fixture (all chains loaded), the hierarchical router
  is compared with exhaustive Dijkstra over the full network for a fixed set
  of ≥200 stop pairs. Routes within one local-tile radius must be identical;
  longer routes must be within 1% of the exact cost, and any miss is listed
  in the test output.
- Routing runs in a worker (workers rule): graph load, search, legs and
  Optimize. Main thread receives the finished itinerary.

## Itinerary model

- **Legs:** collapse consecutive edges with the same route (or name). At each
  change the turn angle picks the verb from a fixed table (continue ≤ 20°,
  bear 20–60°, turn 60–135°, sharp turn > 135°; onto a ramp "take the exit",
  from a ramp "merge onto"); leg bearing gives the heading (8 points).
- "toward X": the next city or place ahead along the route. "near X": the
  nearest place to the leg.
- State crossings: from the chains' STATEL/STATER on TIGER; ring tests
  against state outlines on Natural Earth.
- Overnights: insert "Day N ends near X" at the leg where cumulative drive
  time passes the hours-per-day setting.
- All pure, headless, `bun test`-ed with known-answer itineraries for CT
  routes and a cross-country base-map route.

## Address search (TIGER editions)

- Parse "number [prefix dir] name [type] [suffix dir][, place|ZIP]" with a
  normaliser shared with the index (street types and directionals per the
  TIGER vocabulary).
- Candidate chains: same normalised name and type, in the ZIP or place (ZIPL/
  ZIPR, PLACEL/PLACER with RTC names); then the side whose range contains the
  number with matching parity.
- Position: linear interpolation of the number along the chain's shape (RT2
  points included) between FR and TO address on that side, offset to that
  side. Imputed-range flags are respected (an imputed range is a match, shown
  with "approx.").
- No match → "Not found in the <year> map". Several → listed in Find for the
  user to pick.
- Known-answer tests from the CT files (hand-checked chains, both sides,
  odd/even, range ends).

## Comparing years

Shown when the edition is a TIGER year and another TIGER year is installed:
Directions › Route › **Compare with**. The stops are resolved and routed on
both editions (each with its own data).

- **Summary:** two rows (each edition's miles · est. time) and the
  difference.
- **Map:** the compared edition's route drawn faint and dashed under the
  shown one.
- **The road matcher** (decided 2026-11-11): two chains from different
  editions are the same road if they share a TLID; otherwise if they have the
  same normalised name and the same CFCC major class and lie within 30 m of
  each other along at least 80% of the shorter one's length (Hausdorff-style,
  on the shape points). The 30 m / 80% figures are measured against the CT
  1992/2000/2006 files before they are fixed, and the matcher has its own
  known-answer tests (a re-surveyed Main St matches; a new bypass does not; a
  renamed street with the same geometry matches as Renamed). Re-surveyed
  stretches are silently the same road.
- **Itinerary › Changes:** one row per difference, in route order, from
  comparing the two routes' chains through the matcher:
  - *Not built yet / Removed*: a stretch that matches nothing in the other
    edition's data;
  - *Renamed*: matched by TLID or geometry, different name ("Main St →
    Martin Luther King Jr Blvd");
  - *Renumbered*: matched, different route number;
  - *Reclassified*: matched, different CFCC class (a road upgraded to a
    limited-access highway);
  - *Different way*: where the two routes diverge onto different roads with
    no data change on the route itself, with the miles and time each way.
  Selecting a Changes row highlights the stretch on map and ribbon.
- All of the above is a pure comparison over two itineraries + both
  editions' chain records, `bun test`-ed with constructed fixtures and the
  real CT 1992/2006 pair.

## Additional features (chosen 2026-11-11)

Each is specified here at the level its project needs to start; the project
may add a design addendum before its plan.

**Foundations project**
- **Measure distance + radius** — map right-click › Measure From Here starts a
  path; each click adds a point; distance and bearing per segment and total
  show in a floating readout on the map; Escape ends. Right-click › Draw
  Radius… asks a distance and draws a circle. Results are temporary unless
  saved in a trip. No mode button (the right-click menu is the one place).
- **Overview inset + scale bar** — an `overview` dock panel (default: closed,
  tab-mate of Layers) showing the whole US with the current view as a
  rectangle; drag the rectangle to pan. A scale bar and north arrow drawn on
  the map's lower-left corner, toggled in Layers › Show.
- **Saved views** — Pins panel gets a "Views" section: Save Current View…
  (⋯ menu), click to go, rename, delete. Persisted per user.
- **Keyboard** — arrows pan, +/− zoom, Tab reaches panels; the itinerary
  table is the accessible description of the route.
- **Read directions aloud** — Directions ⋯ › Read Directions Aloud, through
  `sdk/system/speech.ts`, step by step with the table row selected as it
  reads.

**Trips project**
- **Trip documents** — `.trip` files through `sdk/lib/documents.ts` (document
  window chrome, drafts, recents, history, rename-follow): stops and what they
  resolved to, options, edition, pins, saved views, annotations, map view.
  Opening a trip on a different set of installed editions re-resolves stops
  per "Editions and routing rules".
- **Printed strip-map booklet** — title-list command Print Trip…: page 1 an
  overview map with the route and the summary; then one ribbon segment and
  its steps per page; via `Window.printContent` (Widget print rules).
- **YoreLink shared trip** — the standard `<app>.share` command; stops, pins
  and annotations are the shared state; peers see each other's edits live
  and are read-only until a verified host is present (`.claude/rules/
  yorelink.md`).
- **Calendar, Mail, links** — "Add to Calendar" (one event per driving day,
  through Calendar's published intent), "Mail Directions" (a Mail preview
  renderer showing the ribbon thumbnail and summary), and
  `atlas:route?from=…&to=…[&via=…]` / `atlas:find?q=…` links via the URL
  registry. All through public seams, never cross-app imports.
- **Annotations** — three tools (line, text, highlighter) on the map, saved
  in the trip; started from the map's right-click menu (Annotate ▸).
- **Wren scripting** — Atlas publishes a Wren module (`wrenModule` in its
  manifest; `import "atlas" for Atlas`): `find(query)`, `route(stops,
  options)` returning the itinerary as values, pins (list/add/remove), the
  shown edition, and events for route changes. Generated/typed per
  `.claude/rules/wren.md`.

**Places project** (one new public-domain disc, built at build time)
- **Place info cards** — What's Here? and Find's results open a card: feature
  class, county, elevation, population, and "Open in Omnia" (through the URL
  registry). Find gains summits, lakes, parks. Data: USGS GNIS national file
  and Census gazetteer files.
- **Points of interest** — a Layers › Points of interest group (parks, rest
  areas, airports, campgrounds, historic sites) and Find's "Along route within
  N mi" filter when a route exists. Data: NPS boundaries, National Register of
  Historic Places, FAA airports, USDOT transportation atlas; TIGER landmarks on
  the year editions. Gas and lodging are absent (no public-domain source) and
  Help says so.
- **Elevation profile** — a grade trace beside the ribbon, with passes and
  summits labelled from GNIS. Data: USGS elevation resampled to a coarse grid
  on the disc.

**Time project**
- **Compare years** — as specified in Comparing years.
- **Drive the year** — while comparing, a year scrubber in the Itinerary
  header (1992 ↔ 2000 ↔ 2006, only installed editions); dragging it redraws the
  route's surroundings for each edition and fades matched-but-changed and
  new/removed stretches in and out on map and ribbon. Built on the matcher.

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

## Performance (measure first, then fix)

Atlas is sometimes very slow to render (reported by Eric; cause unknown). This
project measures it before changing anything (CLAUDE.md: instrument before
theorizing; `.claude/rules/freeze-diagnosis.md`), and every new layer
(route, ribbon, labels, toggles, TIGER routing graph) lands inside a budget.

**Instrument (ships, flag-gated):** `localStorage["yore.atlas.perfDebug"]="1"`
→ `[atlas-perf]` lines and a `yoreAtlasPerf.dump()` global recording, per
draw: trigger (pan, zoom, tile arrived, overlay, route, resize), main-thread
time split into tile refresh / projection / step build / `post` (and the posted
frame's vertex count and size), worker paint time, and time to presentation;
per tile: fetch, decode, features; per route query: graph load, search, legs.
Read alongside the frame-clock watch (`yore.canvas.clockDebug`), which says
whether the page's frame clock stalled and whether our thread was busy.

**Benchmark scenarios** (a repeatable agent-browser script, same steps on a
known-good rev and the branch, environment recorded with each number):
cold open; pan sweep and zoom sweep on the built-in map, Detailed, and a
TIGER edition (CT fixture locally, a full disc on a preview deploy) at city
zoom with local streets; overlays on; a cross-country route with the itinerary
open; dark/light switch. Each reports draw p50/p95/max, longest main-thread
task, worker paint p95, and frames shown vs drawn.

**Who checks:** the builder ships the benchmark script and runs it headless
(SwiftShader numbers, labelled as such); Eric runs it on his machine before
each merge, and his numbers are the gate (decided 2026-11-11).

**Budgets:** no main-thread task over 50 ms during pan/zoom; draw p95 under
16 ms main-thread on the built-in map and under 33 ms on TIGER at city zoom;
routing never on the main thread past 50 ms (workers rule). Budgets are
checked on real hardware, not inferred from SwiftShader runs.

**Then fix what the numbers name.** Suspects worth checking, not conclusions:
`draw()` re-projects every vertex of every visible dataset on the main thread
each frame; tile decode (`decodeTile`) runs on the main thread; the whole
frame is structured-cloned to the worker each draw; city label placement.
Each fix ships with its before/after numbers.

## Left to the builder

Ribbon compression rule; the glyph-with-label run's exact API name and fluent shape; exact speeds/penalties; whether Get Directions is a
button or implicit; panel module split; whether to also make `SearchField`
toolbar-height generically; the exact wording of instructions within the verb
set above.

## Calls made in conversation (for Eric to confirm while reading)

- Fit Route stays in the toolbar (map view action), not in Directions.
- Avoid tolls shown only where the edition has toll data; Avoid ferries
  where it marks ferries.
- Limited-access connectivity rule (ramps only, or at a freeway's end).
- Speeds table above; routable/non-routable CFCC classes; 1992's A00/A01/A05
  must be confirmed from the 1992 documentation (build fails until then).
- Oracle tolerance: identical within one local tile, ≤1% beyond.
- Included by default (not on the picker): saved views, keyboard
  navigation, read directions aloud.
- Overview inset is a dock panel, closed by default, tab-mate of Layers.
- Measure, Radius and Annotate are entries in the map's right-click menu.
- Route totals appear only in the Directions summary box (not status bar, not
  Itinerary header).
- Find's only action is Go To.
- Natural Earth junctions: every crossing is a junction; dangling ends bridged within 1 km — the approved endpoint-only rule left 23% connected (ruling 2026-11-12).
- Trip settings live in a dialog from the Directions ⋯ menu.
- `us.json` is regenerated keeping route kind, toll, expressway, alternate
  names, secondary highways and ferries.
