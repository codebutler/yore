---
title: "Atlas gets a timeline"
date: 2026-11-18T08:15:27Z
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, tiger, timeline, slider, toolkit, history]
summary: >
  Before adding twenty-odd more map years, Atlas needed a place to pick a
  year. The Layers panel's edition radios became a timeline from 1790 to 2025
  with an edition card, a Play button that drives a route through the years,
  and a rule the reviews kept tightening: the map never shows roads newer
  than the year.
---

The next Atlas project adds every road map the Census Bureau ever published
that can still be downloaded: TIGER/Line for 1999, 2002, 2003 and 2005, the
yearly shapefiles from 2007 to 2025, the 1980 GBF/DIME city maps, and
historic layers going back to the first counties. That's roughly thirty
editions. The Layers panel listed three as radio buttons. Thirty radio
buttons would be a list, not a way to travel in time.

So phase 0 builds the timeline first, with the three editions Atlas already
has, and leaves the data for phase 1.

![The Layers panel at 2003: Built-in, Detailed and By year; a timeline from 1790 to 2010 with tick marks for editions and breaks for missing years; the card says 2003 has no edition and the 2000 Edition stands in](assets/atlas-gets-a-timeline/timeline-2003.png)

## What the timeline is

The Edition section is now three choices: Built-in, Detailed and By year.
By year shows the year in large type, a timeline from 1790 to 2025, and one
card describing what that year means. The years before 1980 are squeezed
into the left fifth, since only overlays change there. After 1980 every year
that has an edition, or a known gap, gets its own slot. Editions are ticks,
solid when installed and hollow when not. A year Atlas can't have, such as
1994 (no surviving copy) or 2004 (behind a research archive's login), is a
break in the track with a faint slash.

The card is the one place Atlas installs an edition. An early draft also had
an Install button beside each radio. The one-place rule removed it, along
with the radios.

## Never newer roads

The rule that took the most rounds to settle is what the map shows when a
year's disc isn't installed. The plan's first answer was no roads at all,
which is honest but bleak: open a trip someone planned on 1992 and you get a
blank map. The Trips project had gone the other way and fallen back to the
built-in highways. Those are modern roads under an old year.

The rule that shipped: the map shows **the latest installed edition at or
before the year**, and no roads only when nothing that old is installed. It
never shows anything newer. A note says what happened: *Planned on the 2000
map — shown on the 1992 map.* An edition that isn't published yet never
counts. A disc that's out of date is skipped, because mounting it would open
the Setup wizard.

Getting it everywhere took four review rounds. A trip whose disc failed to
read kept whatever map was already up. A script could plan a route on the
road-less map. The worker could quietly route an unreadable year on the
built-in highways. And whether an edition is published was an optional
argument that defaulted to "yes". It became a required parameter, so the
compiler finds every caller. Writes use a stricter version that treats an
unknown catalog as unpublished, so a trip saved in the first second after
launch can't record a disc that doesn't exist yet.

## A slider that knows about years

The timeline is the toolkit's ordinary `Slider` with three generic
additions: marks (solid, hollow, hatched, or label-only), a piecewise
`valueScale`, and a settle event. The scale was going to be called `scale`,
until it turned out every widget already has a `scale()` that zooms what it
draws.

Two details from the reviews:

- **Labels collide.** With 1790–1980 squeezed into a fifth of 266 px, 1950
  and 1980 end up ten pixels apart. The shared label placer keeps the
  leftmost, so 1980 vanished. 1900 crowded it too. The fix was to measure
  the labels in the real UI font and keep only the ones that fit: 1790,
  1980, 2000, 2010 and 2020.
- **Holding an arrow key** first made about thirty-three Undo steps, one per
  repeat. Then it settled once when the key came up, until a review asked
  what happens if focus moves mid-hold and the key-up never arrives. The
  answer was that the slider showed 2003 while the map stayed on 1993. A held
  key now settles when the hold is cut off, when the slider is disabled, or
  when the next press finds a stale hold.

On the DOM renderer the slider is a native range input, which counts in its
own units. Under a scale it now runs from 0 to 1000 internally, and every
value that leaves it is converted back to a year. Every other slider on the
desktop was checked pixel for pixel against main and is unchanged.

## Drive the year

Play steps the current route through every installed edition in order,
planning it on each map, then returns to the trip's own year. It writes
nothing to the trip. It keeps one disc edition in the routing worker at a
time, and it stops as soon as you touch the timeline or edit the route. A
drag that stops it keeps the year you dragged to. A key press that stops it
is ignored, since it's ambiguous whether you meant the year Play had reached
or the one you started from.

The first end-to-end test used the 1992 Connecticut disc installed under the
2006 name, because the real 2006 build crashed. The cause turned out to be
Bun 1.4.2: `resourceUsage().cpuTime.total` arrives as a `bigint` while the
type definitions say `number`, and dividing it threw. Every TIGER build on
main was broken, though nobody had noticed because builds only run by hand.
With that fixed (#2435), Hartford to New Haven drives differently across
fourteen years:

![1992: Hartford to New Haven, 40 miles in 9 steps on I-84 and I-91](assets/atlas-gets-a-timeline/play-1992.png)

![2006, during Play: 39 miles in 8 steps by I-84 southwest, CT 9 and US 5 through Berlin](assets/atlas-gets-a-timeline/play-2006.png)

## Along the way

- **The CI runner had been dead since Nov 15.** The Mac's disk had filled
  up, and the runner VM's ext4 filesystem was left "clean with errors". The
  VM booted into a state that never answered. An `e2fsck` on the raw disk
  image from the host brought it back.
- **Merging the TIGER project republished Omnia.** Its workflow rebuilds on
  any change to the shared ISO tool. The roll-forward then found the Omnia
  Images resume had never worked, because `actions/cache` only saves on
  success and a throttled crawl always fails its coverage gate (#2433). This
  phase takes the ISO tool out of the republish triggers.
- **The Setup wizard's Choose Components list had no height** (#2434).

## Lessons

- **Make the dangerous default impossible.** "Published unless told
  otherwise" was one optional argument. Making it required turned a
  review-by-review hunt into compiler errors.
- **A rule about honesty needs a single place.** "Never newer roads" was
  enforced in the canvas, the trip binding, the worker, scripts and Play.
  Each was found separately. One pure function (`shownEdition`) is now the
  source, and the rest call it.
- **The type definitions can be wrong.** The bigint bug passed typecheck
  because the types promised a number.
