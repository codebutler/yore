# Atlas: Businesses ("what was here") Implementation Plan

**Goal:** Put the 1995–2000 phone directories' business listings on Atlas's
year maps: a per-year layer, Find by name and category, a card, and
businesses that appear and disappear as the year moves.

**Spec:** `docs/superpowers/specs/2026-11-22-atlas-businesses-design.md`.
Stacked on the Places work (PR #2468, branch `atlas-places`).

**Architecture:** A four-pass local build (`scripts/atlas/businesses/
ingest.ts` → `geo.ts` → `state.ts` → `scripts/atlas/build-businesses-disc.ts`) reads the
NAS dumps through per-format readers that drop residential rows at the first
read, geocodes each state's listings on the published TIGER street discs
through Find's own address code, joins each business's years into one
entry, and tiles every entry into one ISO. In the app,
`businesses-source.ts` opens the disc as an overlay and owns
`businesses-worker.ts`, which answers the view's marks, Find and cards; the
pure halves live in `apps/atlas/businesses/` and are bun-tested.

## Global constraints

- Residential rows never leave `read.ts` (counted only). Samples are
  filtered to `B` before anyone looks at them.
- Big files are streamed off the share; only business-only spills and the
  three published street discs (sha256-checked) sit on local disk, and the
  work directory is removed at the end.
- Heavy work in workers; theme-token colours; nothing under `sdk/` learns
  about Atlas (the one shared change is `AddressShard.scan`, a whole-shard
  pass on the address format Atlas owns).
- Targeted tests, lint, format and typecheck; files staged by path; trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Tasks

1. **Verify the dumps** — formats, column counts, the B/R flag, row counts
   from a full streamed pass (spec ruling 1's table); MIDWEST vs MIDW2;
   1998's missing regions; Select Phone's precision codes (ruling 5).
2. **Readers and spill** — `read.ts` (four formats, control-byte cut,
   counts), `spill.ts` (gzip TSV per year and state), `ingest.ts`. Tests on
   synthetic rows.
3. **Geocoder** — `geocode.ts`: the disc read lazily off its ISO, the
   ladder (interpolated / street / ZIP centroid / unmatched) over two discs,
   per-core indexes by ZIP and town, assembled-tile cache, ZIP centroids by
   `AddressShard.scan`. `years.ts` (disc order). Tests on the CT 1992 street
   ISO.
4. **Measure Middlesex first** — `measure.ts`: hit rate by precision per
   year, and the distance to Select Phone's own points (spec, "Measured").
5. **Per-state join** — `state.ts`: newest-first entries, the three join
   keys and the telling-word rule, per-year counts. Tests.
6. **The disc** — `apps/atlas/businesses/format.ts` (years, coverage rule,
   categories, ATB1), `build-businesses-disc.ts`, `measure-layout.ts` (one
   disc vs one per year), the synthetic fixture (`fixture.ts`,
   `test-fixtures/atlas-businesses-ct.iso`).
7. **App** — `model.ts`, `businesses-worker.ts`, `businesses-source.ts`,
   `marks.ts`; registry row, `LAYER_SOURCES`, `openOverlaySource`, manifest;
   the `biz` map step; Layers' Businesses switch; Find's Businesses group;
   the card. Tests.
8. **National build** — every state, the disc, its report; numbers below.
9. **Verify** — agent-browser on DOM and Skia (layer, Find, card, two years
   at one view); all four gates; help; blog post; PR; publish after merge.

## Results

National build, 2026-11-22 (M1 Pro, a shared host at load ~20–30): ingest
about 3 minutes per year in parallel; geocoding 227 (year, state) processes,
8 at a time, about 27 minutes; joins 6 at a time, about 20 minutes; the disc
3 minutes.

| Year | Business listings | Interpolated | Street | ZIP | Unmatched |
|---|---:|---:|---:|---:|---:|
| 1995 | 9,985,001 | 71.2% | 6.9% | 21.2% | 0.6% (62,720) |
| 1996 | 15,117,574 | 63.5% | 6.4% | 26.0% | 4.2% (628,607) |
| 1997 | 10,793,113 | 78.1% | 7.1% | 14.2% | 0.6% (69,350) |
| 1998 | 5,172,625 | 77.2% | 7.3% | 14.8% | 0.7% (38,461) |
| 2000 (Select Phone's own) | 11,308,696 | 87.0% (code 3) | 3.6% (1, 2) | 9.5% (0) | 58 |

Entries after joining years: 22,928,846 placed (540,278 entries with no
placeable listing are counted and left off). Per year on the disc: 1995
9.54 M, 1996 11.94 M, 1997 10.31 M, 1998 4.94 M, 2000 10.45 M.

Disc: `atlas-businesses.iso`, 628,359,168 bytes (600 MiB), sha256
`101ed46b2131acef2162f75b30bdfd41da90670d7394d49488370cdbecc5698b`, 31,307
tiles, 27.4 bytes per entry. One disc against five: on New York the combined
tiles are 38.1 MB and five per-year discs would be 96.2 MB (2.5×); on
Connecticut 8.2 MB against 19.8 MB (2.4×).

In the browser (DOM, headless Chromium, the national disc, midtown
Manhattan, 1997): a name search ("pizza", 435 matches) answers in 150 ms,
a category ("restaurants", 6,824) in 57 ms, What's Here?'s card in 6 ms.
