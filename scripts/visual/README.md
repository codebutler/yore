# Visual regression — screenshot every window, diff before/after

> **Legacy capture driver:** `shoot-windows.mjs` currently drives Playwright directly. Do not add new capture flows to it or use it for agent-driven migration verification. Repository policy uses `agent-browser` as the sole browser driver; migrate this capture layer to agent-browser before extending it. The PNG diff and report utilities remain browser-independent and usable.

For #950 shell migration checks, run two loopback `dev-server.py` instances from fresh `origin/main` and the branch, then use the pinned agent-browser harness:

```sh
bun run visual:shell:compare -- \
  --before-url http://127.0.0.1:8101/ \
  --after-url http://127.0.0.1:8100/ \
  --out /tmp/pc-shell-compare

# Compare every app-registry entry (74 windows + 17 full-screen visuals).
bun run visual:shell:compare -- \
  --before-url http://127.0.0.1:8101/ \
  --after-url http://127.0.0.1:8100/ \
  --out /tmp/pc-shell-apps --apps all --scenes apps
```

This captures matching cold taskbar, Start menu/submenu, hover, rich context-menu, Butler, and toolbar scenes. It also compares a geometry/style manifest, avoiding false conclusions from selector-crop differences. Use `bun run visual:shell:capture -- --url <url> --out <tmp-dir> --session <name>` for one side only.

To compare the bounded secondary/system inventory (each scene reloads the page,
collects page errors, performs a real pointer/keyboard interaction, and checks
that Escape/cleanup removes the window), use `--scenes secondary`:

```sh
bun run visual:shell:compare -- \
  --before-url http://127.0.0.1:8101/ \
  --after-url http://127.0.0.1:8100/ \
  --out /tmp/pc-secondary-compare --scenes secondary
```

The inventory covers Properties, Run (including suggestions), file picker,
alert/confirm/prompt, Mail compose, and Calendar’s event editor. `--scenes all`
includes these secondary scenes after the shell scenes; `--scenes apps` remains
the registry-app matrix.

For fast app-specific migration checks, append `--apps amp,sheet --scenes apps`.
To exercise the complete page registry, use `--apps all --scenes apps`; the
capture inventories every registered app (currently 91) and records a
pass/fail disposition for every id in `manifest.json`. Windowed `kind:'app'`
entries retain visible-window marking and target crops. `kind:'game'`,
`kind:'wallpaper'`, and `kind:'saver'` entries use the registry's visual launch
semantics, wait for an active visual, and capture the whole desktop before
stopping it. Every app reloads into isolated UI state.

Catches per-app styling regressions (e.g. from the shadow-DOM isolation
work) by launching **every** window — app windows *and* secondary/system
windows — screenshotting each, and diffing two git revs pixel-by-pixel.

## Run

```sh
scripts/visual/run.sh                 # before=26e5fc5 (pre-isolation), after=HEAD
scripts/visual/run.sh 26e5fc5 31d1282 # isolation-only (no main-merge noise)
open  scripts/visual/shots/diff/report.html

# Include a matching whole-desktop capture beside each selected target. This
# catches taskbar, desktop-switcher, stacking, and cross-surface placement
# regressions that an element crop cannot contain.
bun scripts/visual/shoot-windows.mjs --url http://localhost:8000 \
  --out /tmp/pc-desktop --only butler,sys-taskbar,sys-start-menu --desktop 1

# Exercise shell variants with the same scripted state on both revisions.
# Use a freshly fetched origin/main checkout/server for the before side; a
# stale local main is not a valid UI baseline.
bun scripts/visual/shoot-windows.mjs --url http://localhost:8000 \
  --out /tmp/pc-mobile --only sys-taskbar-cold,sys-start-menu,sys-start-menu-submenu \
  --desktop 1 --width 390 --height 844 --mobile 1 --color-scheme dark
bun scripts/visual/shoot-windows.mjs --url http://localhost:8000 \
  --out /tmp/pc-left --only sys-taskbar,sys-start-menu \
  --desktop 1 --edge left --accent blue

scripts/visual/baseline.sh [REF] [OUTDIR]  # one-rev COMMITTED gallery (no diff):
# shoots REF (default HEAD) into .screenshots/baselines/<sha8>/ with an
# index.md + per-shot sidecars — the pre-migration "spec" for epic #420 ports.
```

The legacy gallery's first run does `bun install` here plus its historical Playwright browser install. The #950 shell harness uses the repository-pinned `agent-browser` package and does not call Playwright.
The report is sorted by severity: **size** (window dims changed) → **diff**
(% pixels changed, with a red-highlight image) → **added/removed**.
`bun inline-report.mjs ./shots 0.3` makes a single self-contained HTML
(base64 images, meaningful diffs only) you can share without the `shots/` tree.

## What it captures

- **Phase 1** — selected registry apps via `openApp(id)`. Use
  `--apps all --scenes apps` to inventory all 91 entries: windowed apps are
  target-cropped, while games, wallpapers, and savers are whole-desktop scenes.
- **Phase 2** — a bounded secondary/system catalog driven with **mock data**:
  Mail compose, Calendar editor, Properties, Run (and suggestions), file picker,
  alert/confirm/prompt dialogs, plus the shell-only Quick Look and context-menu
  scenes above. Every secondary scene is isolated by reload, records page errors,
  exercises pointer/keyboard focus, and verifies lifecycle cleanup.
- **Optional desktop view** — `--desktop 1` writes `<name>__desktop.png` after
  the target crop, using the same state and viewport. Use it for shell changes;
  target crops alone cannot catch taskbar alignment or floater anchoring.

The retired Playwright gallery's `SCENES` list is retained as a historical
scene inventory only. Add agent-browser secondary coverage to the
`secondaryScenes` list in `capture-shell.mjs`; each entry supplies its opener,
target marker, interaction checks, and cleanup policy.

## How it boots cleanly

- Skips the first-run **Log On** panel via `?user=<name>` (see
  `shell/boot-session.ts`); falls back to seeding `identity.setScreenName()` +
  reload on revs predating that param. Also passes `?welcome=0&saver=0` so
  Tip of the Day / the welcome sticky / the screensaver don't cover shots.
  Playwright's `navigator.webdriver` already skips Startup and idle-fire;
  `?saver=0` is the hard block on Lock/Preview too, and both params cover
  headed runs where webdriver may be absent. Phase 1 still
  `openApp('tips')` / `openApp('stickies')` when shooting those apps
  themselves.
- **Freezes** animations/transitions, including inside each window's shadow
  root, for stable shots — never by stripping `.fade-in` (a yore-window rests at
  `opacity: 0`; without the class pair it never paints).
- **Asserts the target paints** (computed opacity 1, real box) before every
  shot, and **flags near-uniform captures** as `suspect` in the manifest — an
  unpainted/covered target screenshots bare wallpaper on BOTH revs and the
  diff reads a vacuous "0 pixels changed". Eyeball anything flagged.
- Waits for `document.fonts.ready` (a late VT323 load reflows text mid-run).
- Chromium launches with `--no-sandbox` (sandboxed container).

## Caveat — non-determinism

A pixel diff can't tell a style regression from changing content. Random card
deals (Hearts/Solitaire), the live clock, mid-game state, and audio
visualizers differ every run → **false** diffs. Treat the % as a screen and
eyeball the before/after in the report. The trustworthy signals are **size
changes** and static-UI apps.

## Pieces

- `shoot-windows.mjs` — Playwright capture (`--url`, `--out`, `--only`, `--skip`,
  `--desktop`, `--width`, `--height`, `--mobile`, `--edge`, `--color-scheme`,
  `--accent`).
- `capture-shell.mjs` — deterministic agent-browser shell capture plus geometry/style manifest.
- `compare-shell.mjs` — paired agent-browser capture and manifest/PNG comparison.
  Pass `--apps all --scenes apps` to compare the complete registry matrix;
  status/kind disposition changes are reported alongside geometry changes.
  Butler's package-dependent body pixels are marked `pixelCompare:false` while
  its semantic frame/chevron geometry and styles remain manifest-checked.
- `png-diff.mjs` — pixelmatch diff → diff images + `report.html`.
- `inline-report.mjs` — self-contained shareable report.
- `run.sh` — worktree per rev → `dev-server.py` → shoot → diff.

`node_modules/` and `shots/` are gitignored.
