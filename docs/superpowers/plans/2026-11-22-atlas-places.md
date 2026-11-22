# Atlas: Places (project 4) Implementation Plan

**Goal:** Ship place cards, Find's Places group and Along-route filter, the
Points of interest layers and the ribbon's elevation profile, all from one
new overlay disc, `atlas-places`.

**Spec:** `docs/superpowers/specs/2026-11-11-atlas-directions-design.md`
(Places project) and the rulings in
`docs/superpowers/specs/2026-11-22-atlas-places-design.md`.

**Architecture:** A build tool (`scripts/atlas/build-places-disc.mjs`) reads
a local source mirror (GNIS 2021, the 2010 gazetteer, NRHP pages, ETOPO1)
and writes `places/features.json.gz` and `places/elevation.bin` into an ISO.
In the app, `places-source.ts` opens the disc as an overlay and owns
`places-worker.ts`, which answers searches, along-route filters, the nearest
feature, POIs for the view and elevation samples. The pure halves live in
`apps/atlas/places/` and are bun-tested.

## Global constraints

- No logins; plain GETs; generic User-Agent; robots.txt respected (checked
  2026-11-22: ngdc `/mgg/global/relief` allowed, Crawl-delay 60 — one
  request; census and S3 allow; mapservices.nps.gov has none).
- The registry row stays unpublished (`bytes: 0`, zero sha256).
- Heavy work in workers. Colours are theme tokens. Nothing under `sdk/`
  learns about Atlas.
- Debug flag `localStorage["yore.atlas.placesDebug"]="1"` → `[atlas-places]`
  lines for every worker request (kind, ms, counts) and respawns.
- Targeted tests; lint, format and typecheck before each task's last
  commit; files staged by path; trailer
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Tasks

1. **Sources and fetcher** — `scripts/atlas/places/sources.ts` (ids, URLs,
   byte counts where fixed), `fetch.mjs` (sequential, HTML refused, sha256
   manifest; NRHP paged by `resultOffset` until a short page, the count
   checked against `returnCountOnly`).
2. **Build modules** — `gnis.ts` (2021 rows → kept features, the
   campground/rest-area name rule), `population.ts` (the gazetteer join),
   `nrhp.ts` (pages → sites), `etopo.ts` (a streamed window of the ETOPO1
   grid → 1° cells), `write.ts` (columns, `ATE1`). Known-answer tests.
3. **The disc** — `build-places-disc.mjs` (`--mirror`, `--states`, `--out`),
   report JSON beside the ISO, determinism test, CT fixture
   `test-fixtures/atlas-places-ct.iso`.
4. **App format and model** — `apps/atlas/places/format.ts` (decode both
   files), `apps/atlas/places/model.ts` (search with categories, along-route,
   nearest, POIs in a box, profile with labelled gaps and summits).
5. **Worker and source** — `places-worker.ts`, `places-source.ts`, registry
   row, `LAYER_SOURCES` row, `openOverlaySource` for format `places`,
   Atlas manifest `packages` optional entry.
6. **Points of interest** — `LayerValues` gains five switches; the Layers
   panel a Points of interest group; the engine a `pois` step and labels.
7. **Find** — the Places group and the Along route `Select`.
8. **Place card** — a card widget over the map replacing the callout's
   text; Omnia's `openUrl` (`omnia:article?title=…`).
9. **Elevation profile** — ribbon items `pass`/`summit`, the profile column
   in `ribbon-worker.ts`, sampled in the places worker.
10. **Workflow, Help, verification** — `atlas-places-disc.yml` (heavy, own
    concurrency, publish input), `ci-workflows.md` audit, `help.md`,
    agent-browser on DOM and Skia against origin/main, blog post, PR,
    publish after merge.
