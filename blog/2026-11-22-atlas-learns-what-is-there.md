---
title: "Atlas learns what is there"
date: 2026-11-22T14:56:15Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, places, gnis, national-register, elevation, workers]
summary: >
  Atlas now knows what it is looking at. A new 18.7 MB Places disc gives it
  545,000 named features from GNIS, 94,000 National Register sites, 2010
  census populations and a one-minute elevation grid. With it come place
  cards with an Open in Omnia button, a Places group in Find with a motor
  club's "along route" filter, points of interest on the map, and an
  elevation profile running down the strip ribbon.
---

Until today, right-clicking a hill in Atlas and choosing **What's Here?** got
you a little painted box that said "I-691 near New Haven, CT". That was
correct, and not much use. The hill had a name, a height and a county, and
Atlas had no idea.

This was project 4 of the Atlas redesign, **Places**. The design asked for
four things: place cards, points of interest with an "along route" filter,
an elevation profile beside the strip ribbon, and one new public-data disc
to feed them. The rest of this post covers the data choices, the bug that
made the first card come up empty, and the small rules that keep it honest.

![Before: What's Here? on a Connecticut hill shows a one-line painted callout naming the nearest Interstate.](assets/2026-11-22-atlas-learns-what-is-there/before-route.jpg)

![After: the same click opens a place card for Jackson Hill (a summit in Middlesex County, 512 ft, with Open in Omnia), the map carries parks, historic sites and airports with their names, and the strip ribbon has an elevation trace and named hills down its left edge.](assets/2026-11-22-atlas-learns-what-is-there/after-route.jpg)

## The current gazetteer is the wrong one

The obvious source was the USGS Geographic Names Information System's
national file, and the first download was its current release:
`DomesticNames_National_Text.zip`, 46 MB, dated November 2026. Counting its
classes turned up two problems. The file has **no elevation column**, and
it has **no Park, Airport or Locale classes**: USGS removed the man-made
classes in 2021. A place card without an elevation, and points of interest
without parks or airports, would not have been much of a feature.

The answer was one directory over. GNIS keeps a 2021-08-25 snapshot,
`Archive/MainDomestic/AllStates.zip`, one file per state, with `ELEV_IN_M`
and every class: 70,498 parks, 23,885 airports, 71,122 summits. It is also
the same vintage as the history disc's former places, so the two discs
agree with each other.

That one file also stood in for three of the sources the design named. NPS
boundaries only cover the national parks, and their file server's
robots.txt disallows the download path. The FAA's airport file moves to a
new dated URL every 28 days. No plain-file list of rest areas turned up in
the USDOT atlas. GNIS gives each of these the same id, county and elevation
as every other feature. Each swap is recorded as a ruling in the Places
spec.

Two classes GNIS doesn't have at all: campgrounds and rest areas. Both are
filed as `Locale`, and the only way to tell them apart is the name. The
build counts a Locale named "… Campground" or "… Rest Area" as one, which
finds about 7,450 and 431. Help says so plainly, and also says what isn't
there at all: gas stations and lodging, which no public-domain source
lists.

## Populations by name, because the codes point the wrong way

Place cards should show a town's population. The 2020 Census gazetteer has
no population column, so the source is the 2010 one (`POP10`). Its
`ANSICODE` field looks like a free join to GNIS, since it *is* a GNIS
feature ID. Checking Connecticut showed which feature it points at:

```
 112 Census
  29 Civil
   1 Populated Place
```

The code identifies the census area and the town government, not the dot
on the map. So the join goes by name instead. Strip the LSAD words
("Middletown city" → "middletown"), look for a GNIS populated place of that
name in the same state, and take the nearest one within 15 km. A tie or a
miss gets no population at all. That joined 27,089 of 29,514 gazetteer
places, and the card says "2010 census" so nobody mistakes the year.

## National Register: points, then polygons

Historic sites come from the National Park Service's National Register map
service, paged 2,000 at a time. The first CT build's test looked for
Gillette Castle and didn't find it. The points layer only holds properties
mapped as points. Districts and large sites, 22,905 of them, live in a
separate polygon layer. The fetcher now reads that layer too, simplified to
0.01°, and places each polygon at the centre of its bounding box. A
property mapped both ways keeps its point. That raised the national count
from 71,848 to 94,096 sites. (Gillette Castle is in neither layer, so the
test checks for Gillette's Grist Mill instead.)

Each site keeps its certification year, which allows one rule that fits
Atlas well. On a year's map, a historic site appears only once it was on
the Register. In 1980, Connecticut shows a handful of red diamonds, and the
1986 listings arrive as the timeline is dragged forward. The other POIs
are GNIS 2021 and their age is unknown, so they stay off year maps before
2021, the same "no modern roads under an old year" rule the history disc
follows. Summits and lakes are not dated, so they show on every map.

## Elevation: one 467 MB raster, read as a stream

The design said "USGS elevation resampled to a coarse grid". USGS's own
national products are 1-arc-second GeoTIFFs, about 50 GB for the country,
or downloads behind a login. NOAA's ETOPO1 is one 322 MB zip holding a
plain int16 raster (21,601 × 10,801 samples, north row first), built from
the same SRTM and NED sources. It is the right size for a grade trace.

The builder never inflates the whole raster. It streams it through
`unzip -p` into an `EtopoWindow`, which keeps only the rows and columns of
the 1° cells that hold at least one feature (1,517 of them). The output is
61 × 61 samples per cell, edges shared, each cell deflated on its own. The
test runs the window over a synthetic 5 × 5 grid fed in chunks of 1, 3, 7
and 50 bytes, since chunk boundaries are where a stream reader goes wrong.

The whole national build takes 16 seconds at a 1.4 GB peak. The disc is
18.7 MB: 11.1 MB of columnar features and 7.1 MB of elevation.

## The card that wouldn't load

All four features run in one module worker, so the page never parses
600,000 features. The first browser run looked fine: Find listed "Higby
Mountain · Summit · CT · 614 ft", the map drew its marks, and Go To opened
a card. But the card only showed the fallback text. There was no
elevation, no county and no Omnia button. Calling `card()` from the console
timed out after eight seconds.

Search worked, and so did points of interest, so the worker itself was
alive. The cause was in the message shape:

```ts
// client
w.postMessage({ id, ...m });            // m = { type: "card", id: "place:1", lon, lat }
// worker
const { id, ...m } = e.data;            // id is now "place:1"
```

A card request for a Find hit carries that hit's own `id`. Spreading it
into the message overwrote the request id, so the answer came back under
`"place:1"` and no pending promise ever matched it. The fix nests the
payload, `{ id, req }`. The source now has a test with an echo worker that
sends a card with an `id` of its own. The same test caught a second bug
next to it: the first open was posting the route twice, because the "give
a respawned worker its route back" path also ran on the first open.

## The card and the ribbon

The old callout was drawn by the map's own worker, and a drawn rectangle
can't hold a button. The card is now a toolkit widget laid over the map,
moved with the point on every draw. The map still draws the ring under it.
Without the Places disc, the card shows exactly what the callout used to
show. **Open in Omnia** goes through the URL registry as
`omnia:article?title=Jackson%20Hill%2C%20Connecticut&title=Jackson%20Hill`.
Omnia gained an `openUrl` hook that opens the first title its encyclopedia
has, and otherwise searches for the last. When the Omnia disc isn't
installed, Omnia's own Setup wizard opens, which is what clicking a
reference to an uninstalled CD-ROM should do.

The ribbon's vertical scale is distance, compressed wherever nothing
happens, so a profile with a linear miles axis would not line up with
anything on it. The trace uses the ribbon's own `milesToY`, sampled every
half mile in the worker and drawn in a 36 px column at the left. Gaps
within a mile of the route, and the highest summit within two miles in
each ten-mile stretch, become ribbon items. They give way like towns when
there is no room.

The most motor-club part of the project is the Along route choice under
Find's field. With a route planned, typing "rest area" and choosing
*within 5 mi* lists the rest areas in route order: "mile 132 · on route ·
Rest area · AZ". Category words list the whole class, so "airports",
"summits" and "campgrounds" all work.

![Layers gains Places under Overlays and a Points of interest section, each switch with its map mark drawn by the same function the map worker uses.](assets/2026-11-22-atlas-learns-what-is-there/after-layers.jpg)

## Lessons

- **Count before you trust a "national file".** One `awk` over the classes
  showed the current GNIS release couldn't do the job, before any parser
  was written.
- **A join key can identify a different feature than its name suggests.**
  The Census `ANSICODE` really is a GNIS ID, just for the census area and
  the town government. Check what it points at in one state before joining
  on it.
- **Never spread a payload into an envelope.** `{ id, ...m }` works until
  `m` has an `id` of its own. Nesting it costs one word.
- **A source's own dates decide what it may show on an old map.** Register
  listings carry a year, so they appear as the timeline reaches it. GNIS
  features don't, so they stay off maps before 2021.

The disc's registry row is still unpublished. Once this merges, the
heavy-pool workflow builds the national disc and flips its channel
pointer.
