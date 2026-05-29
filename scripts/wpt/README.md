# scripts/wpt — CSS paint conformance via WPT

Verify pc-ui-canvas's paint pipeline against the W3C web-platform-tests
CSS corpus. The whole test loop runs in `bun test` (no browser, no
Playwright at test time) — CanvasKit-wasm's CPU surface renders our
box tree, the test pixel-diffs the result against a committed PNG
baseline that was captured offline from Chromium.

The corpus is a sparse Git submodule of WPT (`wpt-corpus/`), checked
out to just `css/css-backgrounds` (~7 MB instead of the full ~2-3 GB).

## Three buckets

Every WPT file under the slice is tracked in `cases.js` (auto-generated):

- **PASSING** — adapter accepts AND our render is pixel-equal to
  Chromium's. Normal `test()`; build fails if any diverge.
- **KNOWN_FAILURES** — adapter accepts but the pixel-diff vs Chromium
  is non-zero. Tests still run — if a case unexpectedly *passes*,
  the test fails with `now passes — remove from KNOWN_FAILURES`,
  prompting cleanup when a renderer bug gets fixed. The map value
  is the recorded diff magnitude (`12.345% pixel diff, maxΔ=255`).
- **UNSUPPORTED** — adapter rejects with a `skipReason` (uses
  `position`, `margin`, table layout, a selector combinator, etc.).
  Emitted as `test.skip(reason)` so the gap is visible in
  `bun test` output as a yellow line, not silently dropped.

Adding feature support to the renderer typically moves cases out of
`UNSUPPORTED` into `PASSING` (or first `KNOWN_FAILURES`) on the next
discovery run.

## Layout

```
scripts/wpt/
  html-to-box.js          pure: WPT HTML → pc-ui box tree
  html-to-box.test.js     adapter unit tests
  render-headless.js      bun: box tree → RGBA pixels via canvaskit-wasm
  run.test.js             synthetic equivalence smoke tests
  cases.js                AUTO-GENERATED — PASSING / KNOWN_FAILURES / UNSUPPORTED
  cases.discovered.json   AUTO-GENERATED — raw per-case discovery data
  discover-cases.mjs      orchestrator: scan corpus + capture + diff + write cases.js
  capture-baselines.mjs   re-capture baselines for cases already in cases.js
  generate-cases.mjs      regenerate cases.js from discovered.json (no recapture)
  setup-corpus.sh         partial-clones the WPT submodule (CI runs this)
  wpt.test.js             bucket-aware baseline-diff runner
  baselines/              committed PNG baselines (one per case in PASSING + KNOWN_FAILURES)
  wpt-corpus/             submodule — sparse to css/css-backgrounds
```

## What the adapter supports

`<div>` only — `<span>`, `<p>`, `<br>`, `<table>`, replaced elements
beyond icons, and any inline content are out of scope. The adapter
handles:

- `<div>` boxes with `class`/`id`/inline-`style`
- `<style>` blocks with tag/id/class/compound selectors (correct CSS specificity)
- Layout: `width`, `height`, `padding`, `gap`, `display: flex|grid`,
  `flex-direction`, `grid-template-{columns,rows}`, `grid-column`,
  `grid-row`, `align-*`, `justify-content`, `flex-{grow,shrink,basis}`
- Paint: `background-color`, `border` (shorthand), `color`, font properties
- `:hover` / `:active` / `.is-active` resolved generically at paint time

Out of scope = `skipReason`. The biggest current backlog (skip counts
at last discovery): `position` (96), `margin` (73), `bottom` (46),
selector combinators / pseudo-classes (33), foreign tags (33).

## First-time setup

```bash
scripts/wpt/setup-corpus.sh    # partial-clone WPT (~7 MB) into wpt-corpus/
```

## Day-to-day

```bash
bun test scripts/wpt            # PASSING + KNOWN_FAILURES + UNSUPPORTED skip
```

## Refreshing the bucket assignments

After a renderer change (added feature, fixed a paint bug), re-run
discovery to re-bucket every case. Captures Chromium baselines for
adapter-accepting cases via Playwright; takes a few minutes.

```bash
bun scripts/wpt/discover-cases.mjs
```

Output:
- `cases.discovered.json` — raw report (matching / mismatch / skipped / errored)
- `cases.js` — regenerated from the report
- `baselines/` — refreshed PNG per adapter-accepting case

Commit `cases.js`, `cases.discovered.json`, and any new/changed PNGs.

If you only need to regenerate `cases.js` from an existing report
(e.g. you changed the auto-generated file's format), run
`bun scripts/wpt/generate-cases.mjs` — no Playwright invoked.

## How CI runs this

`actions/checkout@v4` skips submodules by default; the `test` job
calls `scripts/wpt/setup-corpus.sh` which does a partial clone of
the WPT slice we test against. Then `bun test` reads HTML from the
submodule and PNGs from `baselines/`. Playwright is **never** invoked
in CI — only used offline to (re-)capture baselines.
