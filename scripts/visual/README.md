# Visual regression — screenshot every window, diff before/after

Catches per-app styling regressions (e.g. from the shadow-DOM isolation
work) by launching every windowed app, screenshotting each `cb-window`, and
diffing two git revs pixel-by-pixel.

## Run

```sh
scripts/visual/run.sh                 # before=26e5fc5 (pre-isolation), after=HEAD
scripts/visual/run.sh 26e5fc5 31d1282 # isolation-only (no main-merge noise)
```

First run does `bun install` here + `bunx playwright install chromium`.
Open the result:

```sh
open scripts/visual/shots/diff/report.html
```

The report lists every window sorted by severity: **size** (window dimensions
changed) → **diff** (% of pixels changed, with a red-highlight diff image) →
**added/removed** → unchanged. before/after thumbnails sit side by side.

## Pieces

- `shoot-windows.mjs` — Playwright: boots the desktop, `openApp(id)` for every
  `kind:'app'`/`'game'` in the registry, screenshots each window to `--out`.
  Run standalone against any server: `bun shoot-windows.mjs --url http://localhost:8000 --out ./shots/x`
  (flags: `--only calc,sheet`, `--skip doom`).
- `png-diff.mjs` — pixelmatch diff of two shot dirs → diff images + `report.html`.
- `run.sh` — orchestrates: worktree per rev → `dev-server.py` → shoot → diff.

`node_modules/` and `shots/` are gitignored.
