---
title: "Street-Name Lettering at z15 and Five US Atlas Follow-Ups"
date: 2026-12-07T15:46:30Z
author: Antigravity with Eric
tags: [atlas, typography, tiger, routing, printing, streaming]
summary: >
  Turned on road-aligned street-name lettering at zoom 15+ across all street
  discs, streamed graph.bin v3 directly out of deflate Blobs, wired elevation
  profiles into printed strip-map booklets, unlocked Play Years on pre-1980
  history overlays, added progressive route previews while stitching, and moved
  graph-router tests onto modern street fixtures.
---

Once offscreen layer caching settled the base map frame rate, the remaining
unfinished items across `#2544` and `#2511` clustered around details you only
notice once you zoom into a city grid, hit **Print Trip…**, or scrub the
timeline back before 1980.

## Road-aligned street lettering at z15+ (`#2544`)

`apps/atlas/street-worker.ts` already carried a `RoadLabel` path gated on
`if (files.labelRoads && z >= 14)`. That flag was only ever `true` for regional
discs with a separate `streets.json.gz` sidecar — US TIGER discs store every
street name right inside `streets.bin`, so zooming into Hartford or Middletown on
1992 TIGER at z15 and z16 drew thousands of street segments with zero street
names. And even when `labelRoads` fired, those road names were dumped into
`drawCities` as horizontal city-style plates competing for the city label
budget.

Moving street lettering to `z >= 15` across **every** street disc fixed both
halves together:

1. **Arc-length placement and signed screen angles (`street-worker.ts`):**
   `openStreetDrawer` caches decoded tile names in a `namesCache` LRU, walks each
   named non-ramp chain (`totalPx >= 45` px), interpolates the midpoint along arc
   length, and computes the local segment tangent normalized into `[-90°, 90°)` so
   text reads left-to-right or bottom-to-top and never upside down. Candidates are
   ranked per stable world-degree grid cell by screen length weighted by road
   class (`P` > `S` > `A` > `L`/`O`) and deduplicated by name proximity. Regional
   `labelRoads && z === 14` horizontal labels remain intact.
2. **Dedicated live `streetLabels` step (`map-frame.ts`, `map-canvas.ts`, `map-worker.ts`):**
   Angled street names travel in a dedicated `{ op: "streetLabels", labels }`
   step rendered before cities and flags in both `drawSteps` and
   `drawZoomLiveSteps`. `drawStreetLabels` checks rotated axis-aligned bounding
   boxes (`rotatedBox` + `boxesOverlap`), translates to the label midpoint, and
   calls `Painter.rotate(angleDeg)` (in **degrees**, matching `sdk/gui/drawing.ts`).

![Hartford, CT at zoom 15 on 1992 TIGER showing road-aligned street lettering](./assets/atlas-street-lettering-and-followups/hartford-1992-z15.png)

![Hartford, CT at zoom 16 on 1992 TIGER showing street-block lettering along I-84 and downtown streets](./assets/atlas-street-lettering-and-followups/hartford-1992-z16.png)

Real software-GL browser runs on `atlas-1992-ct-street.iso` at `dpr 2` measured
zero long tasks (`paintP95` `4.5 / 5.0 / 4.8 ms` across z14–z16) and confirmed
z14 stays uncluttered while z15 and z16 place labels cleanly along curves and
cross streets.

## Five US engineering follow-ups (`#2511`)

### 1. Streaming `graph.bin` v3 from `Blob`

`openTigerSource` previously materialized the entire decompressed `graph.bin` v3
payload (`inflateRaw` into one giant `Uint8Array`) before allocating the typed
arrays — doubling transient memory during disc open on big editions like 1992
(`243 MB` raw) and 2006 (`87 MB` raw). Adding `decodeGraph3Blob` in
`apps/atlas/tiger/graph3.ts` wraps
`blob.slice(12).stream().pipeThrough(new DecompressionStream("deflate-raw"))` in a
small compacting `StreamByteReader` that fills directly into the final `node*`,
`edge*`, `tlid*`, and `memberReversed` arrays, while keeping byte-for-byte
validation and error-location parity with `decodeGraph3`.

### 2. Elevation profiles in printed strip booklets

`ribbon-worker.ts` already knew how to draw a `PROFILE_W` (`36 px`) green
elevation trace when `frame.profile` was set, but `print.ts` never fetched or
sliced it. `layoutRibbonRange` now accepts `marks: readonly RibbonMark[]` (so
passes and summits appear on printed strip pages and yield alongside towns when a
page crowds), and `profilePointsForRange` maps whole-trip samples onto each
page's `[startMiles, endMiles]` range — interpolating boundary samples cleanly
across page breaks while keeping the full trip's `{ low, high }` scale consistent
across pages.

Moving `PROFILE_W` out of `ribbon-worker.ts` into pure `apps/atlas/ribbon.ts`
fixed an immediate test crash we hit along the way: importing a value from
`ribbon-worker.ts` in `print.ts` executed `workerCanvas()` on module load in
non-worker tests.

### 3. Play Years on pre-1980 history overlays

Because `playableYears` filtered for `routable` editions (`>= 1992`), clicking
**Play Years** while browsing any decade before 1980 was permanently disabled.
With `historyPlayYears` (`apps/atlas/play.ts`), pre-1980 US maps (`mapChoice.map
=== "year" && !region && year < 1980`) check whether `atlas-history` is installed
and step chronologically across `HISTORY_YEARS` (`1790–1970`) directly through
`playback.year` (`historyYear` + `selectedPoliticalYear`), with a dedicated
`"Showing 1850 history — the trip keeps its own year."` note in Directions.

### 4. Progressive route preview while stitching

Long TIGER routes settle quickly in `routeLeg` / `planTiger`, then spend extra
time reading tile geometry via `src.line(s.edge)` for every contracted graph
edge before building turn instructions. Adding `previewCoords` and an optional
`onPreview` callback in `planTiger` → `route-worker.ts` → `route-client.ts` →
`directions-model.ts` lets `AtlasEngine.setRoutePreview` paint a dashed route
polyline from solved node/window geometry while stitching runs in the worker,
clearing as soon as the stitched plan arrives or a newer request supersedes it.

### 5. Retiring `routing-codecs.ts` from `graph-router.test.ts`

Porting `apps/atlas/tiger/graph-router.test.ts` off `routingFixture(2006)` and
`routing-codecs.ts` onto `streetRoutingFixture(2006)` exposed three places where
the old tests relied on `local.bin`'s `(tx, ty)` ordering: `loops[0]`,
`streets[0]`, and `fx.all[0]` landed on isolated or neighborless chains under
`streets.bin` Hilbert ordering. Searching for connected pairs on `fx.exact.net`
and looking up Springbrook Rd (`113876043`) via `fx.tlidOf` got all 12 suite
cases (`57,929` assertions) passing directly on the real v3 street store format.
