---
title: "Atlas reads the 1992 census"
date: 2026-11-17T15:05:08Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, tiger, routing, census, data, performance]
summary: >
  Directions and street addresses on the 1992, 2000 and 2006 TIGER/Line
  maps, built from the Census Bureau's original fixed-width files with a
  reader of our own. The data turned out to be in a different datum, planar
  where we wanted interchanges, and full of national quirks one county never
  showed — and the router had to learn to say when its answer is only
  "by main roads".
---

Atlas already had a road atlas you could plan a trip in, on the built-in map.
The vintage editions — the 1992, 2000 and 2006 TIGER/Line road networks, the
whole country street by street — were only pictures: you could look at
1992's Middletown, but not get from it to anywhere. This project made them
real maps: type "181 Cow Hill Rd, Clinton" into Find on the 1992 edition and
go there; plan Milford to Old Saybrook and get "Merge onto I-95 … Take the
exit onto Elm St".

![The 2006 edition: Find has matched "100 Route 81, Clinton"; the route from Milford merges onto I-95 and exits at Elm St in Old Saybrook, with the strip-map ribbon and itinerary below](assets/atlas-reads-the-1992-census/milford-to-old-saybrook-2006.png)

## Reading the files ourselves

The old disc build read TIGER through GDAL's OGR "TIGER" driver — which GDAL
removed in 3.11, so the build already needed an old GDAL pinned through conda.
Pre-2007 TIGER/Line is fixed-width ASCII with published record layouts, so we
wrote a strict Bun reader for the record types directions need: chains,
shape points, alternate names, extra address ranges, place and county
subdivision names. Strict means it never guesses: a short line, a non-numeric
field, an unknown road class fails the build with the file and line.

Reading the 1992 documentation instead of assuming turned up three things the
original plan had wrong. The 1992 codes A00/A01/A05 mean "road, category
unknown", not "local road" — and in Middlesex County they carry numbered
highways, so they're classed by their route names. 1992's "imputed address"
flags are source codes, not imputation, so 1992 addresses are never marked
approximate. And **1992 TIGER is in NAD27**. The same chain in 1992 and 2000
sits a steady 39 m east and 11 m north — not resurvey, the datum. The
published 1992 disc had been drawn 40 m off for months; NOAA's NADCON grids
now shift it, and the median offset against 2000 went from 36.5 m to 0.1 m.

## Planar data and the overpass leak

TIGER is planar: every crossing is a node. That's the opposite of Natural
Earth, whose roads never meet where they cross (the problem the first project
had to solve). Here the trap is the reverse: I-95 shares a node with every
street that passes under it — and in 1992, with the Amtrak line. Route on the
data as filed and you'd "exit" I-95 onto a street forty feet below.

The rule: a limited-access road connects to other roads only through ramps,
or where the freeway itself ends. "Ends" needed care. A chain's route identity
started as one string, and the review found two ways that lied: an unnamed
freeway chain made every node it touched look like an end, and a concurrency
(CT 9 filed with CT 17 as an alternate) looked like CT 17 ending — both
opening exactly the overpass leak the rule exists to stop. Identity became a
*set* of routes, and an unnamed freeway a wildcard. Ramps then paid the
change-of-road penalty twice per interchange, which pushed Quickest away from
exits; ramps became transparent to it.

The honest limit is written into Help: some roads TIGER classes as
limited-access had at-grade signals in those years (CT 9 through Middletown
did), and the data can't tell those crossings from overpasses.

## Exact, or labelled

A national street graph can't sit in a browser worker, so the design was the
classic one: a contracted graph of the major roads nationally, every street
loaded only around the stops. The test that keeps it honest is an oracle —
200+ stop pairs routed both ways and compared with an exhaustive search of
every road.

It failed. Shortest missed back-road shortcuts by up to 11%; on a whole state,
Quickest missed short local links between highways (US 6 to an I-84 ramp) by
up to 8.6%. Rather than loosen the bar, both objectives got the same
machinery: the hierarchical route gives an upper bound, every better route
must lie inside an ellipse around the two stops, so load every tile that
ellipse touches and search exactly. When the ellipse is too big for the
worker's memory budget, the route keeps the hierarchical answer and *says
so*: "Quickest by main roads (long trip)". On Connecticut every labelled
route measured 0% above exact; the worst labelled case anywhere was 17%, on
Shortest in sparse Wyoming.

## The national data

One county is not a country. Middlesex County passed everything; the first
national 1992 run on CI stopped after seven minutes on a record with a blank
sequence number. Instead of fixing one county per run, the next step was a
survey of all 3,141 counties that listed every failure at once: a stray
one-character line at the top of Wisconsin's name file, blank sequence numbers
in eleven Florida counties, a Pennsylvania place code filed under two names,
roads whose two county copies disagree on their class. Each is now handled
explicitly and counted in the disc's build record.

The other reason the builds were slow was the Census FTP: every run
re-downloaded about 3,200 county zips, three at a time, under rate limits.
They now live in a local mirror with a sha256 manifest, and a county that
keeps failing at Census falls back to the Wayback Machine's raw captures,
which hold nearly every TIGER zip for all three years. (A lesson learned the
hard way: `~/Library/Caches` is purgeable — two years of the mirror vanished
under a full disk.)

Was our code slow? The per-stage timings said no: map tiling, in native
tippecanoe, was 52% of a national build, and half of our own merge pass was a
forced garbage collection before each of 4,005 map squares. Collecting only
when the heap grew took that pass from 852 s to 614 s; streaming California's
508 MB address shard let the 2006 national build fit the CI runner's 4.5 GB
cap at 3.6 GB.

![A 1992 route through Middlesex County on TIGER streets](assets/atlas-reads-the-1992-census/route-1992.png)

## What's left

The discs are built but not published — that waits for a go-ahead. The
routing worker's JavaScript heap stays under 256 MB, but the national graph it
holds adds 135–150 MB on 2006 and up to 550 MB on 1992; reading the graph from
the disc on demand is the follow-up. Making every long trip exact would need a
precomputed shortcut network built offline.

## Lessons

- **Read the documentation for the year you have.** The datum, the codes and
  the flags all changed between vintages; assuming the newest meaning was
  wrong three times.
- **Never loosen an oracle's bar to make it pass.** The misses were real;
  exactness plus an honest label is better than a quiet 8%.
- **Survey the whole dataset before the expensive run.** One pass listing
  every failure beat one rerun per failure.
- **Measure before rewriting.** The question was whether to rewrite the build
  in Rust; the profile said the time was a native tool and a garbage-collection
  habit.
