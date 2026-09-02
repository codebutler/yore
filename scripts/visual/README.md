# Visual regression — screenshot every window, diff before/after

> **Legacy capture driver:** `shoot-windows.mjs` currently drives Playwright directly. Do not add new capture flows to it or use it for agent-driven migration verification. Repository policy uses `agent-browser` as the sole browser driver; migrate this capture layer to agent-browser before extending it. The PNG diff and report utilities remain browser-independent and usable.

For #950 shell migration checks, run two loopback `dev-server.py` instances from fresh `origin/main` and the branch, then use the pinned agent-browser harness:

```sh
bun run visual:shell:compare -- \
  --before-url http://127.0.0.1:8101/ \
  --after-url http://127.0.0.1:8100/ \
  --out /tmp/pc-shell-compare
```

This captures matching cold taskbar, Start menu/submenu, hover, rich context-menu, Butler, and toolbar scenes. It also compares a geometry/style manifest, avoiding false conclusions from selector-crop differences. Use `bun run visual:shell:capture -- --url <url> --out <tmp-dir> --session <name>` for one side only.

For fast app-specific migration checks, append `--apps amp,sheet --scenes apps`.
Document apps receive deterministic scratch paths, multi-window apps select a
stable primary window, and each app scene reloads into isolated UI state.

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

- **Phase 1** — every `kind:'app'`/`'game'` window via the registry's
  `openApp(id)`.
- **Phase 2** — a scene catalog of windows that only open on interaction,
  driven with **mock data**: Mail compose, Calendar editor, Buddies
  IM/Get-Info/Prefs/Away/Invite, Properties, Run, file picker, Quick Look,
  alert/confirm/prompt dialogs, plain and icon-rich context menus, the Start
  menu in root and expanded-submenu states, and the share-info dialog.
- **Optional desktop view** — `--desktop 1` writes `<name>__desktop.png` after
  the target crop, using the same state and viewport. Use it for shell changes;
  target crops alone cannot catch taskbar alignment or floater anchoring.

Add a scene by appending to `SCENES` in `shoot-windows.mjs`: `{ name, open }`
where `open` runs in the page (import the module + call its opener), plus
either `win:true` (screenshot the newest `yore-window`) or `shoot:'<selector>'`
(for a `document.body` floater).

## How it boots cleanly

- Skips the first-run **Log On** panel via `?user=<name>` (see
  `js/boot-session.ts`); falls back to seeding `identity.setScreenName()` +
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
- `png-diff.mjs` — pixelmatch diff → diff images + `report.html`.
- `inline-report.mjs` — self-contained shareable report.
- `run.sh` — worktree per rev → `dev-server.py` → shoot → diff.

`node_modules/` and `shots/` are gitignored.
