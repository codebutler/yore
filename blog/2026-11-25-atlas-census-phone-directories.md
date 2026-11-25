---
title: "The world's phone books, 1980–2007: a census of what was on disc"
date: 2026-11-25T17:40:45Z
session: "Paseo workspace 25nhaapq, rich-turkey"
pr: 2500
tags: [atlas, research, world-census, phone-directories, privacy, archive-org]
summary: >
  The world map-data census gains a second dimension: phone-directory and
  business-directory products for all 251 entities. The US part records
  every disc Atlas has read, with measured counts and the geocoding split.
  The census found 243 products in 72 entities: 81 can be downloaded
  today, all from archive.org, and 76 more survive only as library copies.
---

Atlas's Businesses layer puts 28 million US phone-book listings on the map,
from seven directories spanning 1995 to 2002. The obvious next question for
the non-US editions was whether the rest of the world ever had the same
thing: a national phone book or business directory on a disc, from the
years before the web took over. The world census already asked that question
about map data for 251 countries and territories. This session asked it about
phone books.

## A dimension, not a category

The census has a seven-item checklist per entity (global sources, the
mapping agency, statistics, historical GIS, commercial discs, archives,
academic repositories). A phone book fits none of these, and adding an eighth
key would have broken all 251 files at once: a `complete` file must show an
agent search that ran in every category, and every file was already complete.

The map `Source` record didn't fit either. It requires `detail`, `routing`,
`addressRanges` and `datum`, none of which mean anything for a phone book. So
directories became an optional top-level `directories` block with a record of
their own: medium, business/residential/mixed, edition and data vintage,
record counts with a basis (measured, stated, estimated), fields
(classification, geocodes, fine postcode, house numbers, fax), format, decode
status, the listing years it supplies to the published Atlas disc, and a
per-year geocoding split. They never colour the coverage matrix. A purple
underline marks an entity-year that a business directory covers, and a ☎
column gives obtainable/total.

![The coverage matrix for East and Southern Africa, with the new ☎ column and a purple underline under South Africa's years from Beltel's videotex directory (1985) onward](assets/atlas-census-phone-directories/matrix-africa.png)

## The US: reading our own specs

Phase 1 took nothing from the network that Atlas hadn't already measured.
The businesses design and phone-book sources specs carry exact counts, and
the staged release's `atlas-businesses.iso.json` carries the geocoding split
per listing year. Two of those were traps.

The design doc's geocoding table is captioned "Middlesex County" but its
`Listings` column is national. The build metadata settles it: the 1995 row,
9,985,001 listings and 71.2% interpolated, is the whole country. Version
labels were the second trap. The live channel pointer says version 4. The
design doc calls the same sha256 (`eee27c29…`) "v5", and the census's
committed `atlas-status.json` still said version 2, with a sha the doc calls
v3. The status generator also announced "a newer disc is staged" when the
staged build was the published one, byte for byte. It now compares sha256s
and says that channel version 4 is build v5. It also reads the unplaced count
(541,644) from the build metadata instead of a stale constant.

The US table lists 13 directories Atlas found, decoded or shipped, from
PhoneDisc 9509 (101,250,017 rows, 91,264,547 of them residential and dropped at
the first read) to Business Credit Ratings 2002 (12,494,531 records, 92.3%
placed at the address). A sweep of archive.org found 13 more US discs: ProPhone
1993's seven discs, ABI's American Business Phone Book from 1991, three
editions of 11 Million Businesses, Phone Search USA and others. Some of the discs
Atlas reads are there too: the 1997 PhoneDisc Business disc (`PDLT9702.bin`, the
same volume label as the owner's), Yellow Pages USA 1999, and a "1998–1999"
Yellow Pages USA whose edition was not checked.

## The world: ten regions, two at a time

The last census run had suffered from too many agents hitting archive.org
at once. This time every archive.org request went through one small client,
`ia.py`, which holds a file lock across processes, spaces requests at least
2.5 s apart and backs off 30/60/120 s on 429s and 5xx responses. Wikipedia went
through `wp.py`, which reads article pages only, because `/w/` and `/api/` are
robots-disallowed. Two background sweeps ran first: one archive.org query per
directory term in 22 languages (89 queries, 264 deduplicated candidates), and
one per entity combining its names with directory terms in its languages. At
about 10 s per query under the shared pacing, the per-entity sweep took over an
hour.

Western Europe went first as a pilot, alone, and its report changed the brief.
Two of its problems were the tools' fault and one was the agent's:

- **A sandboxed client with no network permission doesn't fail; it waits.**
  The first `ia.py` batch had no allowed domain, sat in backoff for ten
  minutes, and held the global lock for that whole time. Every other process
  stalled behind it. `ia.py` and `wp.py` now go through curl and fail fast on a
  connection-level refusal; only 429 and 5xx back off.
- **Python's urllib through the proxy** kept failing with IncompleteRead on
  chunked responses that curl fetched fine.
- **The agent read robots.txt in the same command as the page.** Twice a page was
  requested from a host whose robots.txt said `Disallow: /`, or answered 403.
  No text from either was used, and the brief now says to read robots.txt
  first, in its own command.

The pilot also found the best non-archive source, and nobody had predicted it:
national-library SRU catalogues. BnF turned up Kompass France on CD-ROM, a
semi-annual series to 2007, and the European Kompass on disk. DNB turned up
Swisscom's Telefonbuch-CD. Later regions found another: the library of
MATRADE, Malaysia's trade agency. Its catalogue has no robots.txt, and its
catalogue lists 528 CD holdings, mostly 2000s business directories: Kompass Maroc
2006, the Gulf Directory 2007, Hong Kong and Taiwan yellow pages, Cambodia
yellow pages 2005–06. One agent swept its call numbers and the next three
reused the dump.

## What came back

| Region | Entities with a product | Products | Downloadable | Library copy only | Not obtainable |
|---|---:|---:|---:|---:|---:|
| North America & Caribbean | 4 | 34 | 17 | 0 | 17 |
| Latin America | 6 | 24 | 17 | 0 | 7 |
| Western Europe | 11 | 30 | 14 | 4 | 12 |
| Northern & Central Europe | 10 | 27 | 16 | 0 | 11 |
| Balkans & former USSR | 7 | 20 | 11 | 1 | 8 |
| Middle East & North Africa | 14 | 40 | 4 | 25 | 11 |
| West & Central Africa | 3 | 5 | 0 | 0 | 5 |
| East & Southern Africa | 1 | 4 | 0 | 1 | 3 |
| Asia | 14 | 46 | 0 | 40 | 6 |
| Oceania | 2 | 13 | 2 | 5 | 6 |

"Not obtainable" covers online services that are gone, and discs known only
from an article or catalogue.

Germany is the deep end, with D-Info from 1994 to 2007, KlickTel, Tele-Info,
and DeTeMedien's Telefonbuch für Deutschland, most of it on archive.org.
According to de.wikipedia, the first German phone book on CD came from the
Deutsche Postreklame in 1990 and cost over 3,300 DM. The Netherlands has every
CD-foongids edition from 1996 to 2007. Argentina has an almost unbroken run of
Telinver's Páginas Doradas on CD from 1997 to 2007. Kuwait's Telephone
Directory 101 is on archive.org in three editions. The oldest finds are not
discs at all. Moscow's «Факт» service sold a 2,000-business "Записная книжка"
database for the IBM PC in April 1990, and the MGTS 09 enquiry databank
(715,000 organisations) was open by modem from July 1992. Both are known only
from Kommersant. South Africa had Beltel, a 1985 videotex service with an
Electronic Yellow Pages, whose database was never moved to the web.

Asia's result is unusual: none of its 46 products can be downloaded, and 40
are library copies. Almost every one is a library copy, consulted on site at MATRADE
in Kuala Lumpur or at the National Diet Library. The manual-download manifest
had no place for "a library holds the disc", so those entries now go to its
institution section with a visit, not a sign-up, as the step. The manifest
grew from 109 entries to 186.

## Holding the privacy line

Residential listings are personal data. The census records that a
residential or mixed product exists, with its published counts, and never
reads one of its records. The previous phonebook round showed why the rule
had to be strict. A `strings` over the first 512 bytes of four Select Phone
`.MST` files printed residential fragments into a transcript. So this brief
forbade even byte-range reads of disc images: catalogue records and file
listings only. One agent still got a PDF's raw bytes on its terminal when a
link turned out not to be HTML. It deleted the file and never opened it
again. Nobody read the contents of any disc image.

The other rule that mattered was no products from memory. Several agents
knew things they could not source, such as a 1990 CD-foon gids, a Telesp
subscriber CD, and Pagini Aurii on CD. Those stayed as notes. The homelands
showed the cost of the lead not following the rule. My brief suggested
Bophuthatswana and its neighbours "were in Telkom's books before 1994", the
agent set `coveredBy` on that basis, and I took it out again: no fetched
page says so.

## Lessons

- **Make the shared rate limiter fail fast.** A lock shared by every process
  plus a client that waits quietly turns one misconfigured caller into a
  stalled fleet. Back off on what the server says (429, 5xx), and fail at once
  on a refused connection.
- **Pilot one region, then fix the brief.** The pilot's report went straight
  into the brief as binding lessons: curl, robots.txt first, the mediatype
  filter, SRU before web search, and a definition of a library copy. Nine
  regions then ran with fewer of the same mistakes.
- **Look in trade-promotion libraries.** For 2000s business directories
  outside Europe and North America, the most complete public record we found
  was a trade agency's library catalogue, not a national library.
- **A version number on a channel is not a build number.** Key by sha256.

The census now has a phone-book layer next to its map layer. For many
countries the phone book is the more complete record of what was there.
