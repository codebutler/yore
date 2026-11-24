# Atlas: street-address autocomplete

Find and the Directions stop fields suggest streets while an address is
typed: "199 cow" offers "199 Cow Hill Rd · Clinton, CT 06413". Approved by
the owner on 2026-11-24.

## What was there

- `candidates()` (search-index.ts) suggests towns, highways, places and
  businesses in each stop field; Find lists the same groups.
- Addresses were looked up only when committed: `RouteClient.address` runs
  `searchAddress` in the route worker, and a query without a town or ZIP
  answers "Add a town or ZIP code".
- Each street-format disc has one ATA3 address shard per state
  (tiger/address3.ts). The shard keeps every street core, sorted, in its
  dictionary section; the postings (ranges, town, ZIP) are in ~8 KB
  deflated blocks.

## Measured before choosing

National 1992 disc (`atlas-builds/street/atlas-1992.iso`, Bun on an M1 Pro):

- All 51 shards: 94 MB, 831,733 cores. Opening them all (directory and
  dictionaries) takes 319 ms.
- A prefix over the sorted core lists costs nothing. "MA" matches 20,561
  cores nationally and "COW" 342.
- The postings are what cost. California has 1.94 M ranges, and one pass
  over its shard takes 313 ms. A national pass takes 5.3 s and yields
  2.8 M (street, town) pairs.

Reading postings per keystroke for a short prefix in a big state ("199 ma"
centred on Los Angeles) is thousands of block reads. A national index up
front would sit on the worker's single serial request chain for over five
seconds. Neither works.

## Design

1. **Street index per state, built lazily in the worker.**
   `buildStateStreets` (address-suggest.ts) makes one pass over a shard
   through a new numeric walker, `AddressShard.walk` (address3.ts). The
   walker shares one parser with `lookup`/`scan` (`walkBlock`), reads the
   blocks in one slice and inflates them in batches. The index has one row
   per (core, variant, town), in core order, with the first ZIP, the
   centre of the chains' home tiles and the lowest and highest house
   number, all in typed arrays. The disc format is unchanged.
2. **Which states.** In order: the typed state (or the ZIP's state), then
   the states around the map's centre (the nearest state, plus any with a
   town within 60 km, at most 3). These are indexed. A typed town's states
   are read without an index (named from its third letter, nearest first,
   at most 3). When fewer streets than the limit hold the number, the rest
   of the country is read the same way: matching cores looked up directly,
   nearest state first, at most 12 lookups. It uses only shards already
   open, plus one newly opened shard per answer, within 60 ms.
3. **Warm-up.** Every suggest request, including one that is too short to
   answer, starts building the centre states' indexes and opens the next 8
   states' shards, without waiting. The number and the first letters are
   typed while that runs.
4. **Ranking.** First, streets whose ranges hold the typed number (the
   range-and-parity rule of `matchEntries`). Then streets in the typed
   town, state or ZIP. Then indexed states before the rest. Then distance
   from the map's centre. Streets that cannot hold the number are kept but
   dimmed, and listed last without the number.
5. **Exact pass.** The best 16 are settled with one `lookup` per core. A
   typed number is placed on the first range that holds it, in a side
   whose place or county subdivision is the town. This is the same choice
   `searchAddress` makes, so a picked suggestion is the address a stop row
   finds again on its next re-resolve. A street without a number is placed
   at the middle of its middle chain.
6. **Towns.** A row's town is the place's name, else the county
   subdivision's. In New England it is the other way round: Woodbury, not
   Woodbury Center, and Groton, not West Mystic. Statistical county
   subdivisions are not towns: names ending in division, precinct,
   district or unorg. A street's stretch outside any town is dropped when
   the same numbered address and ZIP is listed in a town.
7. **Protocol.** `RouteClient.suggest(edition, query, center, lane)` sends a
   `suggest` message in its own lanes (`suggest:<lane>`), so typing never
   supersedes a row's committed address lookup. The worker's `drain`
   answers older queued requests in a lane Superseded. The page shows an
   answer only when its query is the field's current text
   (panels/street-suggestions.ts).
8. **UI.** In Find, suggestions join the Addresses group after the exact
   hits. The group comes first for an address-shaped query and last
   otherwise, and replaces the "Add a town" row. In Directions they are
   rows in the typing list: first for an address-shaped text, after the
   places otherwise, 8 in all. A numbered pick calls `stops.choose` with
   the address-lookup label ("199 Cow Hill Rd, Clinton, CT"). A pick
   without a number, or a dimmed one, settles the row on a point of the
   street.
9. **Editions without addresses** (built-in, Detailed, NHPN years) answer
   `none` on the page, without asking the worker. The 1980 DIME disc uses
   the same path; its towns are the metropolitan areas.

## Tests

- `apps/atlas/address-suggest.test.ts`: the parse and the street readings
  (partial type, directional, ordinal, route aliases).
- `scripts/atlas/tiger/address-suggest.test.ts` on the CT 1992 street ISO
  checks:
  - a typed town ranks first, including a partly typed town;
  - the map's centre orders the rest;
  - house-number fit and dimming;
  - one row per street and town;
  - nothing is suggested from too little text;
  - every numbered suggestion round-trips through `searchAddress`;
  - each state is indexed once;
  - the rest of the country is bounded.
- `apps/atlas/route-client.test.ts`: lanes, Superseded, a late stale answer
  dropped, the address lookup unaffected, and no request on an edition
  without street files.

## Results (national 1992 disc, Chrome worker, `yore.atlas.addressDebug`)

Four queries were typed one character at a time in Find, each after Find
had gone to a point near its target: "199 cow hill rd, clinton" (CT),
"199 main st" (LA), "400 westheimer" (Houston) and "1600 pennsylvania ave"
(DC). The final code was measured with the national map drawn. An earlier
run on a quieter machine gave about half these figures.

- Per answered keystroke, from the keystroke to the answer on the page
  (`round trip`): p50 20.6 ms, p95 129 ms, max 275 ms over 61 answers.
- The worker's own time for the same answers: p50 20.0 ms, p95 128 ms, max
  274 ms. The slow answers arrive while a neighbouring state's index is
  still being built in the background. An answer with `more` set (it
  stopped at its bounds) is asked again; each re-ask costs about 60 to
  110 ms.
- Cold index builds, run during warm-up while the number is typed:
  - DC 0.4 s
  - CT 0.4 s
  - MD 0.6 s
  - VA 0.7 s
  - NY 0.8 s
  - TX 1.4 s
  - CA 2.0 s

  On a quieter run CA took 0.7 s.
- Memory:
  - Index typed arrays: CA 8.8 MB, TX 5.8 MB, NY 4.2 MB, CT 1.6 MB.
  - Route worker heap (`measureUserAgentSpecificMemory`): 297 MB with the
    national disc open before typing, 350 MB after the four queries, or
    +53 MB. That covers 7 indexes (26 MB), the opened shards' core lists
    and the lookup caches.
  - Nothing is evicted until the edition is released. Opening every shard
    adds the 831,733 core strings; that was not measured.
- Warm-up starts on any keystroke in Find or a stop field on a TIGER
  edition, including a town search. Each time the map centre's region
  changes, it builds that region's indexes and opens 8 more shards.

## Gaps

- The 1980 DIME disc is unverified: none was available locally.
- Under agent-browser, a mouse pick in a stop field's dropdown fails on
  main too. Picks were verified with the arrow keys and Enter.
