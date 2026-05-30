# WPT conformance — next steps

Snapshot at the last discovery run (`bun scripts/wpt/discover-cases.mjs`):

| Bucket            | Total | css-backgrounds | css-flexbox | css-grid |
| ----------------- | ----: | --------------: | ----------: | -------: |
| **PASSING**       |   318 |             208 |          95 |       15 |
| **KNOWN_FAILURES**|   679 |             246 |         385 |       48 |
| **UNSUPPORTED**   | 1,158 |             168 |         938 |       52 |
| **Total**         | 2,155 |             622 |       1,418 |      115 |

The items below are ordered roughly by expected gain per hour of work.
None of them changes the renderer's scope — pc-ui-canvas still paints
flex/grid only.

---

## A. Adapter (UNSUPPORTED → PASSING / KNOWN_FAILURES)

### A1. Accept `display: inline-flex` and `display: inline-grid` (≈ 95 cases)

`inline-flex` IS a flex container; the only thing "inline" buys is how
the box participates in its parent's flow. Our synthetic body viewport
is always flex-column, so the parent flow distinction doesn't matter:
treating `inline-flex` as `flex` (and `inline-grid` as `grid`) is a
no-op visually for our pipeline.

- File: `scripts/wpt/html-to-box.js`, `isFlexOrGrid()`
- Change: accept `outside === "inline"` when `inside.type === "flex"`
  or `"grid"`.
- Frees up `display: inline flex` (75 flexbox + 8 backgrounds + 8 grid),
  `display: inline-flex` (8 flexbox), `display: inline-grid` (2 grid),
  `display: inline grid` (8 flexbox + 2 grid) = roughly **~110 cases**.
- Effort: **15 min**.

### A2. Descendant + child combinators (` ` and `>`) in selectors (≈ 200–400 cases)

The single biggest UNSUPPORTED bucket is "selector combinator or pseudo
not supported" (344 flexbox + 45 backgrounds + 16 grid = **405**). Most
of those are descendant (` `) and child (`>`) combinators — WPT tests
constantly write `.container > .item { ... }`.

- File: `scripts/wpt/html-to-box.js`, `parseLcssSelector()`.
- Change: extend the selector grammar to model a compound *chain*
  (`{combinator: " "|">", left: compound, right: compound}` instead of a
  single compound). Match-time walks parent pointers on the box tree.
  Specificity stays the sum of all compounds in the chain.
- Effort: **half-day**. Specificity already in place, matching is the
  new work — small parent-walk helper on box tree.

### A3. Silently drop pseudo-class branches instead of failing the rule (≈ 50 cases)

Today a rule like `a:hover { color: red; }` makes the WHOLE test skip,
because `parseLcssSelector` returns null and the rule's `selectors`
array ends up empty. The right behavior is: drop the unmatchable
compound, keep the rest. If every compound is unmatchable, just drop
the rule silently — it can't match anything in our static render.

- File: `scripts/wpt/html-to-box.js`, `parseStylesheet()` skip logic.
- Change: don't mark the rule unsupported just because all compounds
  dropped — only mark unsupported if the rule's DECLARATIONS use
  features we don't paint. Otherwise it's a rule that simply never
  matches.
- A2 + A3 together probably reclaim the bulk of the 405-case selector
  bucket.
- Effort: **15 min** on top of A2.

### A4. Replaced elements stay out of scope (~110 cases, won't fix)

`<table>`, `<input>`, `<canvas>`, `<select>`, `<button>`, `<ul>`,
`<iframe>` — these are tag-based skips. Tests using them are exercising
form controls / table layout / replaced content, all outside what
pc-ui-canvas paints. Leave skipped.

### A5. `display: block` and `display: inline` stay out of scope

The user's strict-scope decision: pc-ui-canvas only paints flex and
grid. Tests that explicitly set `display: block` (8 flexbox + 8
backgrounds + 1 grid) or `display: inline` are correctly skipped.

---

## B. Renderer (KNOWN_FAILURES → PASSING)

The 679 mismatches fall into well-known feature gaps. Pick the cluster,
fix in pc-ui-canvas/paint.js or yoga-bind.js, re-run discovery.

### css-backgrounds mismatches (246)

| Cluster | Count | Notes |
|---|---:|---|
| no-detected-blocker | 154 | likely renderer-precision bugs; 22 are <0.1% diff — triage one at a time |
| `border-image` tail-end | 42 | round/space precision, gradient-source edge cases |
| `border-radius` per-corner | 7 | `border-top-left-radius` etc. probably not flowing through paint |
| `background-attachment: fixed/local` | 7 | paint feature gap |
| `text-shadow` | 1 | paint feature, not inline FC — could land |
| `currentcolor` edge | 1 | minor cascade case |

### css-flexbox mismatches (385)

Pct distribution: 20 (<0.1%), 62 (0.1–1%), 207 (1–5%), 68 (5–20%), 28
(>20%). The vast majority are 1–5% — likely small but persistent flex
layout bugs:

- **Intrinsic main-size / cross-size**: many tests check `flex-basis:
  content`, `min-content` / `max-content` resolution. Yoga has these
  natively but our adapter may not be forwarding the keyword forms.
- **Baseline alignment** (`align-items: baseline`): we don't model
  text baselines, so tests that depend on glyph-aware baselines diff.
  Pixel diff bounded to the baseline row.
- **Aspect-ratio handling**: lots of `flex-aspect-ratio-img-*` tests
  fail; check whether the adapter forwards `aspect-ratio` to yoga.
- **Percentage heights inside flex**: 17 `percentage-heights-*` tests
  fail. Probably a containing-block percentage resolution gap.

### css-grid mismatches (48)

- 4 are <0.1% — almost passing, just precision.
- 30 are 1–5% — likely track-size / gap calculation tail-end.
- A known issue: `gridTemplateRows: auto-fill / auto-fit repeat` only
  honors fixed counts (warning fires during discovery). Two diff
  clusters point at this.

---

## C. Tooling

### C1. Per-test render timeout (prevents hang)

`css-grid/grid-container-as-flex-item-003.html` took 186 s of solo CPU
in the discovery run. With 6 workers, that's a 3-min tail where 5
workers sit idle. A `Promise.race` against a 10-s timer that throws
into the errored bucket would cut wall time.

- File: `scripts/wpt/discover-cases.mjs`, `processOne()`.
- Wrap render-and-diff in a timeout; on timeout mark
  `errored.push({stage: "render-timeout"})`.
- Effort: **15 min**.

### C2. Prewarm missing `/support/` assets

Several tests reference cross-corpus assets (e.g. `/css/support/cat.png`
which is under `wpt-corpus/css/support/`, not in our sparse-checkout).
The render logs spam `image load failed:` and the resulting baseline
differs from Chromium (which has its own resource handling).

Two options:
- Add `css/support` to `setup-corpus.sh`'s sparse-checkout set.
- Map `/css/support/...` → `wpt-corpus/css/support/...` in the image
  cache resolver.
- Effort: **15 min** for the sparse-checkout addition.

### C3. Faster baseline rebucketing

`--rebucket` runs serial (single worker) by design because it reads
committed PNGs. After fixing batches of renderer issues, an iteration
takes ~30s for backgrounds alone. Could parallelize the rebucket loop
too without involving Playwright.

- Effort: **10 min**.

---

## D. New corpuses to consider

Currently in scope (3 corpuses, 2,155 fixtures):

- `css/css-backgrounds`
- `css/css-flexbox`
- `css/css-grid`

Candidates that would land in scope:

| Corpus | Why | Concern |
|---|---|---|
| `css/css-position` | We already paint `position: absolute/relative` via yoga | many tests use block/inline flow alongside position |
| `css/css-color` | We render colors, including currentcolor + gradients | most tests use simple block divs to display colors — should work under our default-flex injection |
| `css/css-display` | Tests our exact scope decisions | many will UNSUPPORTED-skip but the ones that pass are high-confidence wins |
| `css/css-sizing` | Intrinsic sizing tests (`min-content`, `max-content`) | overlaps css-flexbox tail-end mismatches |

Out of scope:
- `css/CSS2` — block flow, floats, tables
- `css/css-text` — inline formatting context
- `css/css-text-decor` — text decorations
- `css/css-fonts` — text/typography
- `css/css-shapes` — float shapes
- `css/css-transforms` — transforms

---

## E. Maintenance

- The auto-generated `cases.js` is large (~2,800 lines) and shows up in
  every diff. Consider splitting into one file per corpus.
- `cases.discovered.json` is also large — fine to keep as a single
  artifact since it's the round-trip format for `generate-cases.mjs`.
- `vendor/canvaskit/fonts/Ahem.ttf` is committed. Its provenance is
  WPT's `fonts/Ahem.ttf` — note this in `vendor/canvaskit/SOURCE.md`
  if not already there.

---

## Quick-start ordering

If picking up this work, the first day's tasks are:

1. **A1** — accept `inline-flex`/`inline-grid` (15 min, ~110 cases).
2. **A3** — drop unmatchable pseudo branches silently (15 min).
3. **A2** — descendant + child combinators (half-day, ~300 cases).
4. **C2** — sparse-checkout `css/support` (15 min, removes adapter log
   noise and fixes a few mismatches).
5. **C1** — per-test render timeout (15 min, kills the long tail).

Expected outcome: PASSING moves from 318 → ~600+ once those land.
