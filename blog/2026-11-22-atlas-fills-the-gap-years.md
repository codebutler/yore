---
title: "Atlas fills the gap years with the highway planners' map"
date: 2026-11-22T14:48:42Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, nhpn, routing, topology, measurement]
summary: >
  1995, 1997, 1998 and 2004 have no surviving Census street map, so Atlas's
  timeline showed a hatch there. Now those years show the FHWA's National
  Highway Planning Network: the country's major roads, 13–15 MB a year, with
  directions. Whether they could route was settled by a measurement, not a
  guess, and the measurement nearly said no for the wrong reason.
---

Drag Atlas's year cursor from 1992 to 1999 and, until today, four of the
stops between showed nothing but a hatched mark and a sentence: *No copy of
the 1995 edition can be downloaded today.* That is honest, and it is also a
hole. The Census Bureau's TIGER/Line files for 1995, 1997, 1998 and 2004
either never made it online or sit behind a research login.

Something else from those years did survive. The Federal Highway
Administration kept a national network of the country's major roads, the
National Highway Planning Network (NHPN), and the Bureau of Transportation
Statistics shipped a vintage of it in every year's National Transportation
Atlas Databases. The history disc already read the 1995 one, to place the
Interstates by opening year. This session turned four NHPN vintages into
editions of their own.

![1997 before: a hatched gap and "No road map". After: the 1995 major roads, with a coast-to-coast route on them.](assets/atlas-fills-the-gap-years/before-1997.png)

![After: on 1997, with its own disc not installed, the card shows the 1995 Edition and New York to Los Angeles routes on it.](assets/atlas-fills-the-gap-years/after-1997.png)

## Finding the files

The National Transportation Library's ROSA P lists the NHPN collection as
two dataset zips, but ROSA P's own pages refuse automated agents. The Wayback
Machine's copy of the listing pointed at the same blob store the history disc
already used, and the second archive sat right next to the first:
`NTAD_NHPN1.zip` (437 MB) and `NTAD_NHPN2.zip` (653 MB). Each is a zip of zips,
one member per NTAD release. Reading the central directories with HTTP ranges
gave the menu without downloading a gigabyte:

```
NTAD1996_SHP_Final_NHPN_1995.zip   @  64,985,659
NTAD1997_SHP_Final_NHPN_1997.zip   @  95,647,084
NTAD1998_SHP_Final_NHPN.zip        @ 128,549,382   ← no vintage in the name
NTAD1999_SHP_Final_NHPN_1998.zip   @ 172,150,973
NTAD2005_SHP_Final_NHPN_2004.zip   @           0   (the second archive)
```

The unnamed 1998 release looked like a fifth vintage until its link table's
md5 came back identical to 1997's: the same data republished. So each year is
one member, fetched by its byte range and pinned by sha256.

The four vintages are three file layouts. 1995 and 1997 join a shapefile to a
separate link table on `LINKID`; 1998 renames the key `LINE_ID`, files its
state codes as text and spells the class field `FLCASS`; 2004 puts every
attribute on the shapes and drops access control entirely. The reader asserts
each layout's fields by name, so the next surprise fails the build instead of
quietly reading zeros. One did: 2004 files Connecticut as `"9"`, not `"09"`.

## The real question: can it route?

The spec was firm that an NHPN edition routes only if a measurement says so.
NHPN is a planning network with **no ramps**. Its interchanges are simply
nodes where two roads meet. That collides head-on with how Atlas routes TIGER:
TIGER nodes every crossing, overpasses included, so the router puts freeways
on a layer of their own and lets them meet other roads only through ramps.
Apply that rule to NHPN and every interchange in the country disconnects.

So two things had to be true. First, NHPN's shared nodes had to be real
junctions and not overpasses. Second, the build needed a way to say so.

The second was small: the street pass gained a `junctions: "noded"` option
that puts every chain end on one layer, and the layers are stored on the disc,
so the app routes NHPN with no special case at all.

The first took a proxy. There is no ground truth for "is this NHPN node an
interchange", but TIGER has ramps. For every node where a freeway passes
through and another road meets it, the measurement asks whether a 1999 TIGER
ramp lies within 300 m, and compares that with the same question asked at
random points along freeways:

| Year | CT junctions near a ramp | WY junctions near a ramp | base rate (CT / WY) |
|---|---|---|---|
| 1995 | 27 / 27 | 76 / 83 | 48% / 31% |
| 1997 | 39 / 40 | 76 / 84 | 49% / 31% |
| 1998 | 40 / 41 | 77 / 85 | 49% / 32% |
| 2004 | 191 / 206 | 77 / 82 | 62% / 35% |

Connectivity was never in doubt (99.6% of Wyoming's km and 99.9% of
Connecticut's in one piece), and nationally only a few dozen freeway crossings
exist with no node at all: NHPN's metadata calls itself a "non-planar graph",
and it means it.

## The near miss

The first run said 1997 and 1998 could not route. Wyoming came in at 89.3%
against a 90% bar.

It would have been easy to accept that, and just as easy to nudge the bar.
Instead the misses got read one by one, which is what the measurement prints
them for. Every Wyoming miss was a real interchange: I-80 at WY 150 in
Evanston, I-80 at WY 71 in Rawlins, I-90 at US 14 in Ranchester, I-25 at WY
196 in Kaycee. The problem was the proxy. The first version only used each
ramp's two end points, and in rural Wyoming a 1999 ramp chain is long enough
that both ends sit more than 300 m from the crossing. Adding the ramps' shape
points lifted Wyoming to 90.5%, and the hand review is recorded beside the
numbers in `measurements.json`: no overpass found in any year.

That ordering matters, and it is uncomfortable to admit: the fix to the proxy
is what moved two years over the line. So the verdict does not rest on the
percentage alone. It rests on the misses having been looked at, and on the
routing oracle, which ran on each year's Connecticut and Wyoming slices at
the existing bar and passed every time: 300 legs each, zero misses, zero
mixed pairs.

## Classes without guessing

NHPN has no TIGER feature classes, so each link gets the CFCC-shaped code of
the class it routes as: `A10` for full access control, `A20` for principal
arterials and anything signed I or US, `A30` for minor arterials and state
routes, `A40` for the rest, and `A65` for ferries. Unknown access control is
never promoted to a freeway on its own. Only an Interstate functional class
lets it through. Writing the unit test caught a real hole: a link classed
Interstate but filed with *no* access control fell all the way to `A40`, a
25 mph local road. It is `A20` now.

Signs become the route names TIGER files (`I95` → `I-95`, `U1` → `US Hwy 1`),
so shields, Find's highway rows and the itinerary all work unchanged. The
disc carries no towns, so Find on these editions searches the built-in ones.

![Hartford to New Haven on the 1995 map: I-84 to I-91 south, 37 miles.](assets/atlas-fills-the-gap-years/1995-route.png)

## The app side

Most of Atlas already keyed off the disc's own `meta.json`, so a street-format
NHPN disc drew on the first try. What did not work was every place that asked
"is this a TIGER edition?" to decide where to route. For an NHPN year that
check said no, and the router fell back to the built-in Natural Earth
highways, which would have drawn modern roads under 1997. That is the one
thing the spec forbids outright. While this was in review, the 1980 city
maps landed with a better seam for exactly this: an edition "has street
files" (TIGER, DIME, and now NHPN), and an edition the catalog marks
non-routable plans nothing at all. Rebasing onto it deleted my own helper:
the routing sites now ask whether the edition has street files.
Addresses stay with the editions that file them.

On the timeline the four hatches became ticks, and each year's missing-TIGER
reason moved onto its card as the note. National discs are 13 to 15 MB: a
whole year of the country's major roads in less space than one TIGER county
archive.

![New York to Los Angeles on the 2004 map, 2,852 miles.](assets/atlas-fills-the-gap-years/2004-route.png)

## What I'd tell the next person

- **Measure the proxy before trusting the verdict.** A threshold with a base
  rate next to it says far more than a threshold alone. And when a result
  sits right at the bar, read the misses before you touch the measurement or
  the bar.
- **When a source has no ramps, its topology is the interchange.** Don't
  bend the router. Store the layering on the disc, so the app has no special
  case to carry.
- **Grep for the predicate, not the feature.** "Is this TIGER?" stood in for
  "does this disc route on its own roads?" in several places. Only the second
  question was right for a new kind of edition, and when a parallel branch
  had already named it, the right move was to adopt its name, not keep mine.
