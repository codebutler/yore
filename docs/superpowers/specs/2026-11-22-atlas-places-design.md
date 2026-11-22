# Atlas: Places (project 4) — design addendum

Status: rulings for project 4 of `2026-11-11-atlas-directions-design.md`
("Places project"). That document stays binding; this one settles what it
left open, each choice a ruling with its reason. The owner asked for
autonomous work (2026-11-22), so these were made without a review round.

## What ships

1. **Place cards.** What's Here? and Go To in Find open a card on the map:
   the feature's class, county and state, elevation, population, a historic
   site's listing year, the nearest highway and the coordinates, and **Open
   in Omnia**.
2. **Find gains a Places group**: summits, lakes and reservoirs, parks,
   gaps and passes, falls, glaciers, arches, craters, islands, beaches,
   airports, campgrounds, rest areas and historic sites. Typing a category
   ("rest area", "airports") lists that category.
3. **Points of interest** on the map: a Layers › Points of interest group
   (Parks, Rest areas, Airports, Campgrounds, Historic sites), and Find's
   **Along route** filter (within 1, 5, 10 or 25 mi) once a route exists,
   which lists matches in route order with their mile.
4. **Elevation profile** beside the strip ribbon, with gaps (passes) and
   summits near the route labelled.

All four come from one new overlay disc, **`atlas-places`** ("Places",
Layers' Overlays), and work only while it is installed and switched on, as
the history disc's former places do.

## Rulings

1. **GNIS 2021 archive, not the current file.** The current
   `DomesticNames_National` (Nov 2026) has no elevation column and dropped
   the anthropogenic classes (Park, Airport, Locale, School…). The
   2021-08-25 `Archive/MainDomestic/AllStates.zip` carries `ELEV_IN_M` and
   every class, and is the same vintage as the history disc's former places.
   One source gives every feature its county, state and elevation.
   Like the National Register, it is kept to the 50 states, DC and Puerto
   Rico; the territories' files (Guam, American Samoa…) are counted and
   dropped.

2. **GNIS classes stand in for the NPS, FAA and USDOT sources.** The design
   named NPS boundaries, FAA airports and the USDOT transportation atlas.
   - NPS boundaries cover only NPS units, and IRMA's download path is
     disallowed by its robots.txt.
   - FAA's NASR subscription changes every 28 days under a dated path.
   - No plain-file rest-area list was found in the USDOT atlas.
   GNIS 2021 has Park (70,498 features), Airport (23,885), and names its
   campgrounds and rest areas. Every POI then has the same kind of id,
   county and elevation.

3. **Campgrounds and rest areas are named, not classed.** GNIS has no
   class for either; both are `Locale` features. A Locale whose name ends in
   `Campground`, `Campgrounds` or `Camp Ground` is a campground (≈7.8k); one
   ending in `Rest Area`, `Rest Stop` or `Roadside Rest` is a rest area. The
   rule is stated in Help; no other Locale is a POI.

4. **Historic sites are the National Register's points and polygons**, read
   from the NPS `cultural_resources/nrhp_locations` MapServer: layer 0
   (74,636 points) and layer 1 (22,905 properties mapped as polygons —
   districts and large sites — fetched simplified to 0.01° and placed at
   their box's centre; a property mapped both ways keeps its point), paged
   2,000 at a time with `resultOffset`, sequentially, with a generic
   User-Agent (the host has no robots.txt). That service is the only route:
   IRMA's file downloads are robots-disallowed. It counts as easily
   downloadable (plain GETs, no key). The result changes upstream, so its
   sha256 is recorded per fetch, never pinned. Each site keeps its
   certification year and the National Historic Landmark flag.

5. **Populations: the 2010 Census gazetteer (`Gaz_places_national`,
   `POP10`).** The 2020 gazetteer has no population column. Its `ANSICODE`
   points at GNIS's Civil and Census features, not the Populated Place
   (checked on Connecticut: 112 Census, 29 Civil, 1 Populated Place), so the
   join is by name: a gazetteer place joins the GNIS Populated Place of the
   same name (its `LSAD` word removed, case folded) in the same state whose
   point lies within 15 km of the gazetteer's internal point, the nearest
   one. A place with two candidates at the same distance, or none, gets no
   population; nothing is guessed. Cards say "2010 census".

6. **Elevation grid: NOAA ETOPO1 (ice surface, grid-registered, 1 arc
   minute).** The design said "USGS elevation resampled to a coarse grid".
   USGS's own national products are 1 arc-second GeoTIFF tiles (≈50 GB for
   the country) or behind EarthExplorer's login. ETOPO1 is one 322 MB file
   whose US land surface is built from the same SRTM and USGS NED sources.
   It is kept at its native 1 arc-minute (≈1.8 km) for every 1° cell that
   holds a GNIS feature (the land and coast of the 50 states and Puerto
   Rico). A point's elevation read off the grid is shown as approximate
   ("≈ 1,240 ft · 1-minute grid"); a GNIS feature shows its own
   `ELEV_IN_FT`.

7. **One places worker.** Search, the along-route filter, the nearest
   feature, POIs for the view and elevation sampling all need the same
   600k-feature file, so one module worker (`places-worker.ts`, owned by
   `places-source.ts`) holds it, rather than splitting it between the route
   worker (as former places are) and a drawing worker. The page sends it the
   route's line when a plan lands.

8. **The card replaces the callout.** The callout is painted by the map's
   worker and cannot hold a link, so the card is a toolkit widget over the
   map (both renderers), placed at the point and moved with it. The map
   still draws the ring on the point. Without the Places disc the card shows
   what the callout showed (name, detail, nearest road, coordinates), so
   there is one card, never two.

9. **Open in Omnia** dispatches `omnia:article?title=<Name, State>&title=<Name>`
   through the URL registry. Omnia gains an `openUrl` hook (published
   intent, no import): it opens the first title its encyclopedia resolves,
   and otherwise searches the encyclopedia for the last one, so a missing
   article still lands somewhere useful. Without the Omnia disc, Omnia's
   own install flow runs.

10. **Modern POIs stay off old maps.** The history plan's rule is that an
    old year shows no modern features. GNIS 2021's parks, airports,
    campgrounds and rest areas draw (and are offered by Find) on the
    built-in map, Detailed, and year maps from 2021 on. Before 2021 the
    edition's own TIGER landmarks stand in, as the design says; they already
    draw. Historic sites draw on a year's map only when listed by that year
    (the certification year), which is the one POI whose age is known.
    Natural features (summits, lakes, gaps…) are timeless and always shown.

11. **Along route** is a `Select` under Find's field, shown only while a
    route exists: Anywhere (default), or within 1, 5, 10 or 25 mi. It
    filters the Places, Cities and Former places groups to points within that
    distance of the route's line, sorts them by route mile and adds "mile
    N" to each detail. A category query with the filter on ("rest area",
    within 5 mi) is the motor-club use. Highways and pins are not filtered
    (a highway is not a point; pins are the user's).

12. **The profile lives on the ribbon's own scale.** It is a filled trace in
    a 36 px column left of the mile figures, x the elevation (the route's
    lowest to highest point), y `milesToY` of the ribbon's compressed scale,
    so it lines up with every tick. Samples are taken every 0.5 mi of route
    (at most 2,000) in the places worker. Gaps within 1 mi and summits within
    2 mi of the route become ribbon items (kinds `pass` and `summit`) that give
    way like towns. The printed booklet does not carry the profile in this
    project.

13. **No Wren change.** `Atlas.find` keeps its groups; Places is a
    page-and-worker feature this round. Listed as a follow-up.

14. **Unpublished row; publish after merge.** The registry row
    `atlas-places` is a channel row with `bytes: 0` and a zero sha256. The
    owner authorized publishing, so after the merge the
    `atlas-places-disc.yml` workflow (heavy runner, its own concurrency
    group) is dispatched with `publish: true`.

## Disc format (`atlas-places`, meta.format `"places"`)

```
/meta.json             { format: "places", places: { file, elevation }, built, sources }
/places/features.json.gz   columnar features (below)
/places/elevation.bin      "ATE1" grid tiles
```

Measured (2026-11-22, macOS, M1 Pro): the national build reads 2,287,557
GNIS rows and keeps 539,406 GNIS features (duplicates across state files and
5,607 territory rows dropped) and 94,096 National Register sites, writes
1,396 elevation cells, and is 17.8 MB on disc (features 11.0 MB, elevation
6.4 MB) in 18 s at a 1.3 GB peak. In the worker it opens in about 0.9 s
(103 MB of heap); a two-letter search takes about 110 ms, a category or
along-route search 1–165 ms, and a dense metro's POIs 8 ms (bun, headless).
In the browser (DOM renderer, headless Chromium, M1 Pro, dpr 1, national
disc, New York at zoom 12): the overlay attaches in 0.2 s, the first search
(which opens the worker) answers in 0.5 s, a card in 2 ms; 50 pans with
Places on take p50 0.1 ms and p95 3.6 ms of main thread (one rebuild when
the POI box changed) against p95 0.1 ms with it off. Printed maps carry no
POIs (the loaded ones are the window's view's).
The Connecticut fixture is 655 KB.

`features.json.gz` is one JSON object of parallel columns, sorted by class,
then state, then name: `classes`, `states`, `counties` (string tables),
`id`, `name`, `cls`, `st`, `co`, `lon`/`lat` (1e-5 degree integers),
`elev` (metres, −9999 unknown), `pop` (0 unknown), `year` (NRHP
certification year, 0 none) and `flag` (bit 0 National Historic Landmark).

`elevation.bin`, little-endian: `"ATE1"`, u16 samples per degree (60), u32
cells, then per cell i16 west, i16 south, u32 offset, u32 length; then each
cell's 61 × 61 int16 grid (north row first, shared edges), deflate-raw.
A missing cell is no data.

## Testing

- Build modules (GNIS parse, the population join, NRHP paging, the ETOPO1
  window, the writer) have known-answer tests on small inputs.
- The disc is deterministic (two builds, one sha256) and a Connecticut
  fixture (`test-fixtures/atlas-places-ct.iso`) is committed.
- The worker's pure halves (search, along-route, nearest, profile) are
  bun-tested; the card, POIs, Find and the profile are checked in
  agent-browser on both renderers against origin/main.
