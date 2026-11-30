# Atlas: Businesses — "what was here" — design

Status: rulings for a business-listings layer on Atlas's year maps, built on
the Places work (PR #2468). The owner's rulings for this project are binding
and are restated first; the rest were made during the build, each with its
reason. Numbers marked *measured* come from the build of 2026-11-22.

## What ships

1. **A per-year business layer.** On a year's map, each business listed in
   that year's phone directory is a small square coloured by its category,
   named when the map is a few blocks wide.
2. **Time.** Moving the year (the timeline, Play) shows each business only
   in the years it was listed: it appears, disappears, and sometimes comes
   back.
3. **Find's Businesses group**: by name, by SIC heading, or a whole category
   ("restaurants", "gas stations").
4. **The card** (Go To, What's Here?): name, Yellow Pages heading, address,
   phone, the years listed, how it was placed, and Listed Since (2000).

All four come from one new overlay disc, **`atlas-businesses`**
("Businesses", Layers' Overlays).

## Owner rulings (binding)

- Business listings only. Every residential row is dropped at the first
  read and never written to disk, a log, a fixture, a commit or a disc.
- Businesses at home addresses are kept.
- Licences do not matter; no logins.
- Publishing Atlas discs is authorized.
- Geocoding: against the nearest TIGER street year, then the other
  neighbour (1995 → 1992, 1999; 1996 → 1999, 1992; 1997, 1998 and 1999 → 1999,
  2000); a tie goes to the earlier year; 2000 keeps Select Phone's own
  coordinates and precision. Each point records its source year and
  precision (interpolated, street midpoint, ZIP+4, ZIP centroid); unmatched rows
  are counted.

## Rulings

1. **One reader per format is the only way in.** `scripts/atlas/businesses/
   read.ts` reads the business/residential flag before anything else; a
   residential row increments a counter and nothing of it is read further.
   A row it cannot classify (column count, quoting, a flag that is neither
   B nor R, a bad state or ZIP) is counted as malformed and never echoed.
   Only business rows become `Listing`s, and only `Listing`s are spilled to
   the local work directory. The formats, verified on the NAS files:

   | Year | File(s) | Format | Rows | Business | Residential (dropped) | Malformed |
   |---|---|---|---:|---:|---:|---:|
   | 1995 | PhoneDisc 9509: MIDWEST, MIDW2, CENTRAL, NORTHEAS, SOUTHEAS, WEST `.CSV` | quoted CSV, 9 columns | 101,250,017 | 9,985,001 | 91,264,547 | 469 |
   | 1996 | Pro CD Business Phone 2nd ed. `.txt` | quoted CSV, 16 columns, no SIC | 15,118,768 | 15,117,574 | 0 | 1,194 |
   | 1997 | PhoneDisc 9702 Businesses `.txt` | tab-separated, 8 columns | 10,793,113 | 10,793,113 | 0 | 0 |
   | 1998 | PhoneDisc 9801 NE, MW, MA `_B.txt` | tab-separated, 8 columns | 5,177,648 | 5,172,625 | 0 | 5,023 |
   | 2000 | Select Phone 2000 Businesses `.txt` | quoted CSV, 27 columns, header row | 11,308,698 | 11,308,696 | 0 | 2 |
   | 1998 | Yellow Pages USA 1998 (`AY32738B`) disc | ABI engine pages, `abi.ts` | 10,566,913 | 10,566,912 | 0 | 1 |
   | 1999 | Yellow Pages USA 1999 (`YPPAN98`) disc | ABI engine pages, `abi.ts` | 10,699,624 | 10,699,622 | 0 | 2 |

   The two ABI discs are read straight off their images; how, and the
   evidence the reader is right, is
   `2026-11-22-atlas-phonebook-sources.md`. AY32738B supplies 1998 only in
   the states the PhoneDisc 1998 export does not cover (one 1998 source per
   state).

   *Measured.* `MIDWEST.CSV` is not a duplicate of `MIDW2.CSV`: it is the
   first part of the same region (names "0…" to "A…", then binary noise),
   and MIDW2 continues from "AB…". `PDMW9801_B.txt` repeats the phone after
   the state behind control bytes (`IL\x03\x0c309-…`): a field is cut at its
   first control byte. The raw `Sources/` files are streamed (about 60 MB/s
   off the share); nothing is copied whole.

2. **Coverage is part of the data.** 1998's export covers only the
   PhoneDisc NE, MW and MA regions (22 states and DC); the SE, WR and CN
   discs were never exported, and Yellow Pages USA 1998 fills the rest. A year covers a state when it lists at least a
   quarter of that state's busiest year (the NE export has one stray
   Alabama row, which must not make 1998 cover Alabama). The disc's meta carries, per state, the years
   whose directories cover it, and the layer never reads a missing year as a
   closure (ruling 7).

3. **One disc for every year.** A business listed in several years is one
   entry with a year mask, so the combined disc is far smaller than five
   per-year discs. *Measured* on Connecticut: combined tiles 8.2 MB, per-year
   discs 3.6–4.5 MB each and 19.8 MB together (2.4×). Every read is a range
   of the tile file, so one disc loads as fast as one year's would.

4. **Geocoding through Find's own code.** Each listing is parsed with
   `parseAddress` (a unit — `# 1406`, `STE 200` — removed first) and looked up
   in the state's ATA3 shard (`lookup`, cached per core and indexed by ZIP,
   place and county subdivision), matched with `matchEntries` and placed
   with `interpolate`, exactly as Find places a typed address. The ladder,
   per listing:
   - **interpolated**: a range of the street in the listing's ZIP holds the
     number (else a range in its town), on the nearest disc, then the other;
   - **street**: the street exists in that ZIP (else town) but no range holds
     the number, or there is no number ("HWY 111"): the middle of the chain
     whose range is nearest the number, nearest disc first;
   - **zip**: the ZIP's centroid on the nearest disc (else the other): the
     mean of the home-tile centres of every range filed under that ZIP in
     the state's shard (a whole-shard scan, `AddressShard.scan`);
   - else **unmatched**: counted, not placed.
   A street name is never matched elsewhere in the state. A PO box or rural
   route has no street: it goes straight to its ZIP's centroid.
   The discs are the published street discs (sha256 checked against each
   `latest.json`; the NAS copies of 1992 and 2000 differ from the published
   ones and were not used).

5. **Select Phone's precision codes, measured.** On CT, NY, CA and TX: code
   0 has one coordinate per ZIP (99.8% of ZIPs) — a ZIP centroid; codes 1
   and 2 have one per ZIP+4 (99.9%, 99.8%) but many per ZIP — a ZIP+4 block
   face; code 3 varies inside a ZIP+4 (only 79.7% of ZIP+4s have one) — an
   address point. They are stored raw and labelled interpolated (3), street
   (1, 2) and zip (0); the card says "Placed by Select Phone 2000, at the
   address / at its ZIP+4 block / at the ZIP code's centre".

6. **Joining a business's years.** Years are read newest first, so an entry
   shows its newest name, address and phone (mixed case from 1996 and 2000
   where it has them). A listing joins an entry with the same name and
   address line in the same ZIP; or the same phone at the same house number
   and ZIP when the names share a telling word ("Horton R H International",
   "R H HORTON INTL"); or the same address line when the names share two
   telling words and half the shorter name's. A new business at an old one's
   phone and address ("Abdows Big Boy", then "Bickford's") stays a separate
   entry. An entry takes a SIC from any year that has one (the 1996 disc has
   none). Its point is Select Phone 2000's own when it was listed in 2000
   (the owner's ruling), else the most precise among its listings, a tie to
   the newer.

7. **Which year a map shows.** A map of year Y shows, in each state, the
   newest listing year at or before Y whose directories cover that state, if
   it is at most three years older; so 2001 shows 2000, 2005 shows 2002
   (Business Credit Ratings, the third round of
   `2026-11-22-atlas-phonebook-sources.md`), and 2006 shows nothing. Before 1995
   and on a modern map (Built-in, Detailed) the layer is empty; the Layers
   switch says why. The card lists a business's years and names the years
   with no directory for its state ("1998 has no listings for CA"), so a gap
   is never read as a closure.

8. **One businesses worker.** `businesses-worker.ts` (owned by
   `businesses-source.ts`) reads the tile directory, inflates tiles on
   demand into an LRU (bounded by rows), and answers the map's marks, Find
   and cards. The page never parses a listing. Marks are asked for once the
   view is at most 0.16° wide (about zoom 13), for the screen grown by half
   a screen and snapped to 0.02°, and at most 4,000 per view: past that
   (a downtown) they are thinned evenly over a 64 × 64 grid of the box, so
   the screen keeps its texture, and listed nearest the centre first for the
   label placer. Debug: `localStorage["yore.atlas.businessesDebug"]="1"` →
   `[atlas-businesses]`.

9. **Find searches near the map.** With tens of millions of names there is
   no national name index: Find searches the tiles around the map's centre,
   widening the box until it has a page of hits, has looked at 250,000
   listings or is 1.6° wide, and lists the nearest first. A query that is a
   category's plural ("restaurants", "gas stations", "churches") lists the
   category; any other matches name words by prefix, or the SIC heading.
   With **Along route**, the worker reads tiles that can intersect the 1, 5,
   10 or 25 mile corridor. It projects matching listings onto the route
   using the same geometry as Places, sorts by mile from the start, and
   reports that mile and the offset. The same listing-year rules apply
   in both modes.

   **Compare/Changes decision (#2548).** Keep Changes focused on road and
   route changes. Its geometry matcher can tell when a road's alignment
   changed. A business listing can drop out because directories have
   different coverage or because its name, category, or geocode changed.
   Calling those events openings or closures would overstate the evidence,
   and even a list of directory differences across a route would bury road
   changes in dense areas. The year map, Find, and the card already let a
   reader inspect which listings each directory recorded. A future
   directory comparison would need to explain coverage and qualify the
   differences as listings gained or lost.

10. **Categories from SIC.** Fourteen map categories, each a range of
    four-digit 1987 SIC codes (restaurants and bars 5812–5813, groceries
    5411–5499, auto and gas 5511–5599 and 7500–7549, lodging 70, health 80,
    shops 52–59, …), checked in order. Headings: the six-digit Yellow Pages
    heading from the June 1997 ABI printouts in `Exports/YP9706` (3,245
    codes), else the four-digit title from the 1987 SIC manual (1,005
    codes), both committed as `scripts/atlas/businesses/data/
    sic-headings.json` and carried in the disc's meta.

11. **Printed maps carry no businesses** (as with points of interest).

12. **No Wren change.** Scripts' `Atlas.find` does not list businesses this
    round.

13. **The build runs locally.** The source exists only on the owner's NAS,
    so there is no CI workflow. Four resumable passes (ingest per year;
    geocode per year and state, each its own process; join per state;
    tile), documented in
    `scripts/atlas/build-businesses-disc.ts`. The registry row is a channel
    row (`bytes: 0`, zero sha256) until the first publish.

## Disc format (`atlas-businesses`, meta.format `"businesses"`)

```
/meta.json               gzip { format: "businesses", businesses: { tiles, states,
                         coverage, headings6, headings4, count } }
/businesses/tiles.bin    "ATB1"
```

`tiles.bin`, little-endian: `"ATB1"`, u32 version 1, u32 tile count, u32
directory bytes; per tile u8 level, i32 tx, i32 ty, u32 count, u32 block
length (blocks follow the directory in order); each block is the tile's
columns as UTF-8 JSON, deflate-raw. A level-L tile is 0.2°/2^L on a side,
split in four while it holds more than 3,000 entries (to level 6). Columns:
`lon`/`lat` (delta-coded 1e-5°), `name`, `street`, `cities` + `city`,
`zip`, `phone` (10 digits), `sic` (6 digits), `years` (bit i = 1995, 1996,
1997, 1998, 1999, 2000), `prec` (0 interpolated, 1 street, 2 zip), `src` (1992,
1999, 2000 street disc, or Select Phone), `spc` (Select Phone's raw code),
`st` (index into meta.states), `since`.

## Measured: geocoding

Middlesex County, CT (15 towns), every listing, discs as ruled:

| Year | Listings | Interpolated | Street | ZIP+4 | ZIP | Unmatched |
|---|---:|---:|---:|---:|---:|---:|
| 1995 | 9,985,001 | 71.2% | 6.9% | 1.1% | 20.1% | 0.6% |
| 1996 | 15,117,574 | 63.5% | 6.4% | 0.1% | 25.8% | 4.2% |
| 1997 | 10,793,113 | 78.1% | 7.1% | 0.9% | 13.4% | 0.6% |
| 1998 | 10,636,551 | 77.2% | 6.9% | 0.5% | 14.8% | 0.6% |
| 1999 | 10,699,622 | 79.9% | 7.2% | 0.5% | 11.8% | 0.5% |
| 2000 | 11,308,696 | 87.0% | 3.6% | 0.2% | 9.3% | 0.0% |
| 2002 | 12,494,531 | 92.3% | 1.7% | 0.0% | 6.1% | 0.0% |

The disc with ZIP+4 placement (v5, 2026-11-25): 28,182,155 entries,
761,004,032 bytes (726 MiB), 27 bytes an entry, sha256
`eee27c29ff82b8585f72912bd65ff6b79d22673c3f0849744c44afad062bdc68`. Before it, the disc with 2002 at the Credit Ratings
disc's own points (v4, 2026-11-25): 28,158,271 entries (11,999,166 listed in 2002), 760,283,136
bytes (725 MiB), 27 bytes an entry, sha256
`c196f9dc86ee71a76156d26375641dff8f166aaa1c446cd120bb3838a70536b9`. Before
it, the disc with Business Credit Ratings 2002 placed on TIGER (v3, 2026-11-24):
28,141,426 entries (11,982,321 listed in 2002), 760,086,528 bytes (725 MiB),
27 bytes an entry, sha256
`23a6804745c231f59ccf6a95e1b91ba35df1a125a737edbfb3f350ad2004576b`; every
state's coverage is all seven years. Before it, the disc with Yellow
Pages USA 1998 and 1999 (v2, 2026-11-22) had 23,761,061 entries,
653,328,384 bytes (623 MiB), 27.5 bytes an entry, sha256
`611af811b0fe4245afed692eb8104e5440dc095fe14a15764f4b81a19f8268d1`; every
state's coverage was all six years. (The first build, without them:
22,928,846 entries, 628,359,168 bytes.) 1998 is PhoneDisc's text export in
its 23 and ABI's elsewhere. 1996 places worst: Pro CD's addresses are the least standard of the
five (and it lists the most rows).

## Testing

- Readers, the spill format, joining, Select Phone's codes, the geocoder's
  ladder (on the committed CT 1992 street ISO), the tile format, the meta
  check, the year rule, categories, search, nearest and cards are
  bun-tested.
- `test-fixtures/atlas-businesses-ct.iso` is **synthetic**: invented
  businesses (555 phones) on 120 real Middlesex streets of the CT 1992
  street disc, built through the real pipeline by
  `scripts/atlas/businesses/fixture.ts`, deterministic (two builds, one
  sha256).
- The layer, Find, the card and Time are checked in agent-browser on the
  DOM and Skia renderers.
