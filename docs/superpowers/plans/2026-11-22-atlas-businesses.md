# Atlas: Businesses ("what was here") Implementation Plan

**Goal:** Put the 1995–2000 phone directories' business listings on Atlas's
year maps: a per-year layer, Find by name and category, a card, and
businesses that appear and disappear as the year moves.

**Spec:** `docs/superpowers/specs/2026-11-22-atlas-businesses-design.md`.
Stacked on the Places work (PR #2468, branch `atlas-places`).

**Architecture:** A three-pass local build (`scripts/atlas/businesses/
ingest.ts` → `state.ts` → `scripts/atlas/build-businesses-disc.ts`) reads the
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

Filled in from the national build (2026-11-22, M1 Pro, shared host).

| Year | Business listings read | Interpolated | Street | ZIP | Unmatched |
|---|---:|---:|---:|---:|---:|
| (filled by the national run) | | | | | |

Disc: (filled by the national run).
