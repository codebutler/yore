---
title: "What was here: 52 million phone-book listings on Atlas's year maps"
date: 2026-11-22T17:21:35Z
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: 2472
tags: [atlas, businesses, geocoding, tiger, phone-directories, workers, privacy]
summary: >
  Five phone directories on CD-ROM from 1995 to 2000, 143.6 million rows,
  nearly two in three of them people. Atlas keeps only the businesses, puts
  each one on the TIGER street map of the nearest year with the same
  address code Find uses, and joins a business's years into one entry. The
  result is a Businesses disc: on a 1997 map, Main Street has its 1997
  shops, and moving the year makes them open and close.
---

Somewhere on the owner's NAS sits a stack of phone directories from the
years when a phone book came on a CD-ROM: PhoneDisc in September 1995,
1997 and January 1998, Pro CD's Business Phone in 1996, Select Phone in
2000. Someone exported them to text in 2009 and they have been sitting
there since: 143.6 million rows.

The idea for Atlas was simple. Atlas already draws a year's roads from
that year's TIGER files. What if, on the 1997 map, Main Street also had
1997's businesses on it, and moving the timeline made them open and close?

It works. The Businesses disc holds **22,928,846 businesses** from five
directories in 600 MiB, each placed on a street map and stamped with the
years it was listed. On a year's map they are small coloured squares that
come and go as the year moves; Find lists them by name or kind; a card says
what each one was, where, its phone number, its years, and how sure the map
is about the spot. Getting there took one hard rule, five file formats, a
geocoder borrowed from Find, and a national run that was far too slow
three times over.

## Rule one, before anything else

Most of those rows are people. In the 1995 PhoneDisc files, **91,264,547 of
101,250,017 rows are residential**: names, home addresses and phone numbers,
64% of everything on the share. The owner settled that before any code was
written, and allowed no exceptions: the households never leave the first
function that reads them, and nothing of them reaches the work directory,
the logs, the tests, the repository or the disc.

That ruling shaped the code more than anything else. There is exactly one
door into the build, `read.ts`, with one reader per format, and each reader
looks at the business/residential flag *first*. A residential row bumps a
counter and the function returns; none of its other fields is even
split out. A row the reader cannot classify — wrong column count, broken
quoting, a flag that is neither `B` nor `R` — is counted as malformed and
dropped the same way, and never echoed in an error. Only business rows ever
become a `Listing`, and only a `Listing` can be written to the local spill.

It also changed how I looked at the data. The first peek at the 1996 file
printed its first five rows before checking the flag; they happened to be
businesses (the file is business-only), but it was the wrong habit, and the
review called it out. After that every sample went through the reader, or a
filter on the flag, before anything was printed. The dumps are sorted by
name, too, so the head of a file is all "#1 Barber Shop" and "007
Grocery": the head of `CENTRAL.CSV` is 20,099 businesses to 3 households,
when the whole file is ten households to one business. A head sample would
have told a very wrong story about the mix.

## Five formats, and a few surprises

The survey of the share had listed the formats from samples. Streaming every
file once (about 60 MB/s off the SMB share; nothing copied whole) confirmed
them and turned up three things the samples could not:

- **`MIDWEST.CSV` is not a duplicate.** There are five 1995 regional ISOs but
  six CSVs, and a 4 MB `MIDWEST.CSV` beside a 1.9 GB `MIDW2.CSV` looked like
  an aborted export. It is the first slice of the same region: names from
  "1" to "A", then a few hundred bytes of binary noise, while `MIDW2.CSV`
  starts at "ABES". Both are read; the noise is three malformed rows.
- **The 1998 Midwest file has control bytes inside its fields.** Every row
  of `PDMW9801_B.txt` read as malformed at first — 1,732,344 of them. The
  state field is `IL\x03\x0c309-799-9810\x03\x02`: the phone again, behind
  control bytes. A field is now cut at its first control byte; 1,727,321 of
  those rows are businesses.
- **1998 covers only part of the country.** Only the Northeast, Middle
  Atlantic and Midwest discs were ever exported. That matters later.

The totals, business rows only: 9,985,001 (1995), 15,117,574 (1996),
10,793,113 (1997), 5,172,625 (1998) and 11,308,696 (2000): 52.4 million.

## Geocoding with Find's own code

Only Select Phone 2000 came with coordinates. Everything older is an address
— `426 Lincoln Ave, Bedford, IN 47421` — and has to be placed on a map.
Atlas already does exactly that: type an address into Find and it parses it,
looks the street up in the state's address shard on the TIGER street disc,
matches the number against each range, and interpolates along the chain. So
the build uses that same path — `parseAddress`, the shard's `lookup`,
`matchEntries`, `interpolate` — against the published street discs: 1995 on
1992's then 1999's, 1996 on 1999's then 1992's, 1997 and 1998 on 1999's then
2000's.

When no range holds the number, the listing goes to the middle of its
street in that ZIP or town; failing that, to the ZIP's centroid, the mean of
every range filed under it on the same disc. Every point records which disc
placed it and how. A street name is never matched elsewhere in the state:
"Main St" in the wrong town is worse than a ZIP centroid.

Measured first on one county, as the plan required. Middlesex County,
Connecticut, every listing:

| Year | Listings | By address | Street's middle | ZIP centre |
|---|---:|---:|---:|---:|
| 1995 | 6,534 | 72.1% | 10.2% | 17.7% |
| 1996 | 8,876 | 66.8% | 10.7% | 22.4% |
| 1997 | 6,630 | 79.9% | 7.6% | 12.5% |
| 1998 | 6,684 | 80.1% | 7.5% | 12.4% |

Most of the ZIP-centre share is listings with no street at all (637 of the
1,156 in 1995) or abbreviations no street map spells ("5107 W CHGO AVE").
For a check on accuracy, the geocoder also placed the 2000 listings and was
compared with Select Phone's own address-level points: a median of 138 m
apart when ours interpolated.

The NAS also had local copies of the 1992 and 2000 street discs. Their byte
counts matched the published discs exactly; their sha256s did not. The build
uses the published ones, downloaded and checked against each `latest.json`.

Across the country the pattern held, a little worse:

| Year | Listings | By address | Street's middle | ZIP centre | Unplaced |
|---|---:|---:|---:|---:|---:|
| 1995 | 9,985,001 | 71.2% | 6.9% | 21.2% | 0.6% |
| 1996 | 15,117,574 | 63.5% | 6.4% | 26.0% | 4.2% |
| 1997 | 10,793,113 | 78.1% | 7.1% | 14.2% | 0.6% |
| 1998 | 5,172,625 | 77.2% | 7.3% | 14.8% | 0.7% |

The 1996 directory is the outlier at every step: a different publisher, the
least standard addresses, the most rows.

## Making it fast enough

The first national run was a mistake I should have seen coming. Connecticut
had taken 108 seconds; the country is about seventy Connecticuts, so call it
two CPU-hours across five processes. Forty minutes in, not one big state had
finished, and New York had been stuck in its 1998 listings for half an hour.

Three things, found one at a time with a CPU profile:

1. **ZIP centroids looked up every street core.** Computing a state's ZIP
   centres walked every core and called `lookup` on each, and a lookup
   inflates and decodes its whole 8 KB block to find one core. A block holds
   dozens of cores, so the whole shard was decoded dozens of times. The
   address shard gained a `scan` that visits each block once.
2. **Assembling a street tile walked every chain in it.** Half the profile
   was `take` in the street tile reader: each geocode asked for its chain's
   tile, and assembling a tile iterates every chain whose box reaches it. A
   small cache of assembled tiles, keyed by tile and holding each chain's
   line by TLID, took Rhode Island from 32 s to 12 s.
3. **A big state's process was slow for everything.** Even after both fixes,
   California ran at 2.5 ms per listing where the same code, profiled alone
   on a slice of California, took 0.47 ms. The process held every year's
   entries, a join index of millions of string keys and an address memo at
   once, on a host with a load average near 30. Geocoding moved into its own
   process per (year, state), writing one line per listing; the join became
   a separate pass that never opens a disc. California 1996, 1.88 million
   listings, then took under ten minutes.

## One business, five years

A business in five directories should be one dot that is there in five
years, not five dots. Joining them is fuzzier than it sounds: the 1995 disc
truncates names to 30 capitals ("1 2 12 CHILD RESALE CLTHNG SHP"), the 1996
one is a different publisher with mixed case and no SIC codes, phone
numbers change with area-code splits.

The rule that held up on Connecticut: same name and address line in the same
ZIP; or same phone at the same house number when the names share a telling
word ("Horton R H International" and "R H HORTON INTL"); or the same address
when they share two telling words and half the shorter name's. What it must
*not* join is the new business that took over an old one's storefront and
phone: "Abdows Big Boy Of Avon" in 1996 and "Bickford's Family Restaurant"
in 1997 share both, and are two businesses. Those are exactly the changes
the layer exists to show.

## One disc, and absence that is not closure

Five per-year discs or one? On New York the five would be 96.2 MB of tiles
together; one disc with each business stored once and a year mask is 38.1
MB (Connecticut: 19.8 MB against 8.2). Every read is a byte range of one tile file, so one disc loads as
fast as one year would.

The 1998 gap needed a rule. A business listed in 1997 and 2000 but not 1998
has not closed for a year if 1998's directories never covered its state. So
the disc carries, per state, which years cover it; a map of year Y shows, in
each state, the newest covering year at or before Y, up to three years old.
1999 shows 1998 in Connecticut and 1997 in California. And the card names
the gap: "1998 has no listings for CA".

Main Street, Middletown, Connecticut, on the 1995 map and then the 2000
map, same view:

![Middletown's Main Street on the 1995 map: small coloured squares for each business, named, along Main Street](assets/2026-11-22-atlas-what-was-here/dom-1995.jpg)

![The same view on the 2000 map: some names are the same, many have changed](assets/2026-11-22-atlas-what-was-here/dom-2000.jpg)

The card, from Find (here on the Skia renderer, What's Here? on a 1997
listing):

![A business card over the 1997 map: name, heading, address, phone, the years listed and how it was placed](assets/2026-11-22-atlas-what-was-here/skia-1997.jpg)

Midtown Manhattan has more businesses than a screen can show. Past 4,000,
the worker thins them evenly over a 64-by-64 grid of the view; the first try
kept the 4,000 nearest the middle, which drew one dense blob in an empty
screen:

![Midtown Manhattan in 1997, businesses thinned evenly across the view with names near the middle](assets/2026-11-22-atlas-what-was-here/manhattan-1997.jpg)

## In the app

All of it lives in one module worker, `businesses-worker.ts`: it reads the
tile directory, inflates tiles on demand into an LRU bounded by rows, and
answers the map's marks, Find and the card. The page never parses a listing.
Find searches near the map's centre, widening its box until it has a page of
hits; there is no national name index of 25 million businesses, and "pizza
near here" is the question anyway. The first category list included
"pizza", so typing it listed all 148 restaurants downtown; category words are
plurals now ("restaurants", "gas stations"), and "pizza" searches names.

## What I would tell the next person

- **Put the privacy rule in the code's shape, not just its comments.** One
  reader per format, flag first, nothing returned for a residential row:
  then every later stage can only ever see businesses.
- **Measure the hit rate on one county before the country.** It caught the
  shape of the misses (blank streets, abbreviations) while the run took
  seconds.
- **Check a cache's identity, not its size.** The local street discs had the
  right byte counts and the wrong contents.
- **When a big input is slower per item than a small one, it is not the
  algorithm's constant.** Profile the slice alone; if it is fast there, the
  process is the problem, and splitting it is cheaper than tuning it.
