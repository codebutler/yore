---
title: "Atlas learns to finish your street"
date: 2026-11-24T22:12:31Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, rich-turkey"
tags: [atlas, tiger, workers, search, performance]
summary: >
  Typing "199 cow" in Atlas now offers "199 Cow Hill Rd · Clinton, CT
  06413" before you finish. The address shards were never built for
  prefix search. The fix is a street index built in the route worker one
  state at a time, while you type the house number, which leaves the disc
  format unchanged.
---

Before today, Atlas could find an address only when you gave it all of
one: "181 Cow Hill Rd, Clinton". If you typed "199 cow" it asked you to
"Add a town or ZIP code to find a street address." Find was already a
combobox for towns, highways and businesses. Streets were the one thing it
couldn't complete.

![Before: Find with "199 cow" shows only the request for a town or ZIP](assets/2026-11-24-atlas-street-autocomplete/before-find.png)

![After: the same text lists Cow Hill Rd in Clinton and Groton with the number kept, and the streets that can't hold 199 are dimmed](assets/2026-11-24-atlas-street-autocomplete/after-find.png)

## What the disc already knew

Every street-format year disc has one ATA3 address shard per state. Each
shard has a dictionary section, and the last part of that section lists
every street "core" in the state, sorted and prefix-compressed. This is
what made the job look easy. A prefix search over a sorted list is a
binary search, and the cores are read when the shard opens.

Before choosing a design I measured the national 1992 disc:

- 51 shards, 94 MB, 831,733 cores. Opening them all takes 319 ms.
- "COW" matches 342 cores nationally. "MA" matches 20,561.
- The postings hold what a suggestion actually needs: the town, the ZIP
  and the house ranges. Reading them is where the cost is. One pass over
  California's shard took 313 ms for 1.94 million ranges. A national pass
  took 5.3 seconds and produced 2.8 million (street, town) pairs.

So the cheap part tells you only that some state has a street starting
"MA". Ranking those streets near the middle of the map needs the
expensive part. Reading postings on every keystroke means thousands of
block reads for "199 ma" centred on Los Angeles. Building a national index
up front means five seconds of work on the route worker's single request
queue, ahead of every route plan.

## One state at a time, while the number is typed

The design came out of that measurement. The worker builds a **street
index per state**, lazily: one row per street per town, holding the first
ZIP, the centre of its chains' home tiles, and the lowest and highest
house numbers. It is stored in typed arrays. California comes to 266,218
rows and 8.8 MB, Connecticut to 1.6 MB. To build it without creating an
object per range, the shard reader gained a numeric `walk`. It shares one
block parser with the existing `lookup` and `scan`, so a format change
can't make the three disagree. The disc format itself didn't change.

The timing trick is that people type the house number first. Every
suggest request starts the index builds for the states around the map's
centre, including requests too short to answer such as "1" and "19", and
it doesn't wait for them. By the time "199 cow" arrives, Connecticut and
New York are already indexed, and the answer comes from memory. A final
pass then settles the best 16 rows with one real lookup per core. It
places the number on the range that holds it, or dims the street when no
range does.

## The bugs only a national disc shows

The CT fixture passed every test early on. Every serious bug came from
the national disc, or from someone other than me looking at it.

**"Clint" is a town.** Typing "cow hill, clint" built Texas's index on
that keystroke, half a second of work, because Clint, TX is an exact
match for the partial word. Towns typed after a comma now never build an
index. Their states are read with direct lookups instead, and by that
point the street name is mostly typed.

**The rest of the country froze.** Once the indexed states were
exhausted, the first version opened more shards until it had eight
results. In Chrome that one keystroke took 807 ms. The second version
capped the work: one new shard per answer, within 60 ms. Review then
pointed out the flaw. The page asks only when the text changes, so if
the user stops typing, the list stays short forever. The fix is an answer
that says `more` when it hit its bounds with states left unread, and the
page asks again. Lookups are cached between answers, so each repeat
continues from where the last one stopped.

**"Cow hill, clinton" from Kansas found nothing.** The code picked a
typed town's states by distance from the map's centre, keeping the
nearest three. Clinton, CT is not near Kansas. Now every state with a
town of that exact name is searched, nearest first, using the same `more`
mechanism.

**Enter started picking streets.** On main, "Clinton, CT" plus Enter in a
stop field settled on the town. After my change, the first street
suggestion was pre-selected, so Enter made the stop a point on Clinton
Ave in Stamford. "500 Cow Hill Rd, Clinton" was worse: a Groton Cow Hill
Rd holds 500, so Enter quietly routed to Groton. The fix was to define
what *dim* means: not what was typed. A street is dimmed if it can't
hold the number, or if it lies outside the town you named. Enter only
defaults to a suggested street when the text is address-shaped and the
row isn't dimmed. Otherwise Enter commits the text, as before, and gets
the honest "Not found in the 1992 map".

## Making a pick the address it claims to be

A stop row doesn't keep coordinates. It keeps a label and looks it up
again whenever the edition changes. A suggestion is therefore only
correct if `searchAddress("199 Cow Hill Rd, Clinton, CT")` finds the same
place. The first round-trip test caught a 6 km miss. Essex has two "12
Main St"s: the search accepts a side whose *place or county subdivision*
is the town, while my index grouped by the displayed town. Suggestions
now place the number exactly the way the search does. A test sends every
numbered suggestion back through the search on the 1992 disc and on a
Middlesex County 2000 build, where "approx." has to agree as well.

Two smaller choices about towns fixed most of the duplicates. In New
England the town is the county subdivision, so Woodbury Center collapses
into Woodbury and West Mystic into Groton. "Houston division" is a census
county division, not a town, so it is shown as state and ZIP. Suggestions
that have no round-trippable address, either without a number or outside
any town, settle the stop as a point.

![Directions on the national disc, centred on Clinton: Connecticut first, then New York streets that hold 199](assets/2026-11-24-atlas-street-autocomplete/national-dir.png)

![The same list in the Skia renderer](assets/2026-11-24-atlas-street-autocomplete/skia-dir.png)

## Numbers

These were measured on the national 1992 disc in Chrome's worker, with
the national map drawn, typing four addresses one character at a time:

- Keystroke to answer: p50 21 ms, p95 129 ms, max 275 ms. The slow
  answers arrived while a neighbouring state's index was still being
  built.
- Cold index builds happen during warm-up: 0.4 s for DC or CT, 2.0 s for
  California.
- The route worker grew from 297 MB to 350 MB over a session that visited
  four regions.

## What I'd tell the next person

- **Measure the expensive half before you design.** The core list made
  this look like a binary search. The postings decided the design.
- **A fixture covering one state hides every national bug.** Every bug
  above needed 51 states, or a map centred somewhere else.
- **Defaults are behaviour.** Pre-selecting the first suggestion looked
  harmless, and it changed what Enter does on text the feature wasn't
  even for.
- **Test that a suggestion round-trips.** If a picked row is looked up
  again later, check that the lookup finds the same thing.

## Addendum: the index moves to disk

The first version kept every street index it built in memory. Seven states
cost about 26 MB, and a session that crossed the country only grew. The
owner asked for what a 1990s geocoder would have done: a sorted, blocked
file per state, with a small directory in memory and the blocks read only
when a prefix lands in them. So the index became **ATS1**, documented in
`apps/atlas/tiger/street-index.ts`:

- a 40-byte header;
- a JSON dictionary;
- a directory holding each 4 KB block's first street;
- the blocks themselves.

The route worker writes one file per state to the browser's private file
system, under a name tied to the installed disc's version and digest, so
an updated disc never reads a stale index. The header is written last and
checked against the file's length, so a file cut short is never opened. A
later session opens the file in about 50 ms instead of rebuilding for a
second or more.

Moving the index wasn't the hard part. Two things the change exposed were:

- **Thrashing core lists.** To free memory, the shards' 73,000-string core
  lists were dropped after each build. The rest-of-country search still
  needed those lists, so it rebuilt them on every keystroke, and the
  median answer went from 20 ms to 90 ms. The fix was to search the
  compressed bytes directly without making strings, cache each match list,
  and narrow a cached shorter prefix as the user keeps typing.
- **Re-asks blocking keystrokes.** An answer that stops at its time limit
  asks again. Asking immediately put that request in front of the next
  keystroke's own request in the worker's single queue. Re-asks now wait
  for a 150 ms pause in typing.

With both fixed, the first answer per keystroke on the national disc is
about 20 ms p50 and 130 ms p95, measured both warm (files already kept)
and cold. The route worker grew from 297 MB to 316 MB over four regions,
then to 323 MB after 22 states. The in-memory version reached 350 MB
after four regions.
