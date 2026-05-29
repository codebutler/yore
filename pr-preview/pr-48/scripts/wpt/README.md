# scripts/wpt — CSS paint conformance via WPT

Verify pc-ui-canvas's paint pipeline against the W3C web-platform-tests
CSS corpus. The whole loop runs in `bun test` (no browser, no
Playwright at test time) — CanvasKit's CPU surface renders our box
tree, the test pixel-diffs the result against a committed PNG baseline
that was captured offline from Chromium.

## Layout

```
scripts/wpt/
  html-to-box.js          pure: WPT HTML → pc-ui box tree (div-only subset)
  html-to-box.test.js     unit tests for the adapter
  render-headless.js      bun: box tree → RGBA pixels via canvaskit-wasm
  run.test.js             synthetic equivalence smoke tests
  cases.js                shared case list + paths
  capture-baselines.mjs   developer-run: Playwright captures baseline PNGs
  setup-corpus.sh         partial-clones the WPT submodule (CI runs this)
  wpt.test.js             baseline-diff tests
  baselines/              committed PNG baselines
  wpt-corpus/             submodule — sparse to css/css-backgrounds
```

## What's in scope

Per the architecture discussion: `<div>` only, no block flow / inline
content / tables. The adapter handles:

- `<div>` boxes with class/id/inline-style attrs
- `<style>` blocks with tag/id/class/compound selectors (CSS specificity correct)
- Layout properties: `width`, `height`, `padding`, `gap`, `display: flex|grid`, `flex-direction`, `grid-template-{columns,rows}`, `grid-column`, `grid-row`, `align-*`, `justify-content`, `flex-{grow,shrink,basis}`
- Paint properties: `background-color`, `border` (shorthand), `color`, font properties
- `:hover` / `:active` / `.is-active` resolved generically at paint time

Out of scope (auto-skipped by the adapter):

- `position` / `top`/`right`/`bottom`/`left`
- `margin` (block-flow margins not implemented)
- `float`, `clear`, `transform`
- `<table>`, `<p>` (instructions are stripped silently), `<span>`, `<img>`, `<canvas>`, replaced elements other than icons we already support
- Selector combinators (descendant, child, sibling) and pseudo-classes
  beyond the three we resolve at paint time

When a case uses an unsupported feature, `buildBoxTree` returns a
`skipReason` and `wpt.test.js` throws a loud error — capturing a
baseline for a case our pipeline can't render is wasted bytes.

## First-time setup

```bash
# Once per clone:
scripts/wpt/setup-corpus.sh   # partial-clones WPT (~7 MB) into wpt-corpus/
```

## Day-to-day

```bash
bun test scripts/wpt           # run the WPT suite (and the synthetic tests)
```

## Adding a case

1. Find a WPT reference file in `wpt-corpus/css/css-backgrounds/` that
   our adapter handles cleanly (`html-to-box.js`'s skip list is the
   authoritative check).
2. Append the path to `CASES` in `cases.js`.
3. `bun scripts/wpt/capture-baselines.mjs` — uses Playwright in your
   local environment to render the case in Chromium and save the PNG.
4. `bun test scripts/wpt/wpt.test.js` — should now pass.
5. Commit the new case entry + the new baseline PNG.

## How CI runs this

`actions/checkout@v4` skips submodules by default; the `test` job
calls `scripts/wpt/setup-corpus.sh` which does a partial clone of the
WPT slice we test against. Then `bun test` reads HTML from the submodule
and PNGs from `baselines/`. Playwright is NEVER invoked in CI — it's
only used offline to refresh baselines.
