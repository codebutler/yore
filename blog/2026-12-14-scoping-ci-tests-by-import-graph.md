---
title: "Scoping PR unit tests by reverse import graph"
date: 2026-12-14T02:11:54Z
author: Antigravity with Eric
tags: [ci, testing, performance]
summary: >
  Every PR was still running all 2,016 unit test files—11 to 15 minutes per run
  behind a single serial runner queue. A reverse dependency graph over Bun's
  native import scanner cuts average PR test selection by 85.7%, after catching
  two subtle fan-out bugs along the way.
---

A single-file fix in `apps/settings-display/view.ts` (`#2820`) waited 1 hour
52 minutes in the `ci-checks-lima` queue and then spent 14 minutes 56 seconds
running unit tests. Across the three most recent passing CI runs, the `test`
step alone accounted for 11 to 15 minutes of a 15-to-21-minute job, while
formatting, lint, and typecheck together took roughly four minutes. Because
every PR and `main` push serializes through `ci-checks-lima`, every full
2,016-file test run backed up every other PR behind it.

Checking `.github/workflows/ci.yml` and `scripts/test-selection.mjs` showed
why: the only change-based test filter on PRs skipped five migration fixture
files (`scripts/migrate-*.test.js`). Everything else—403 test files under
`apps/`, 1,396 under `sdk/`, 62 under `shell/`, and ~280 under `scripts/`—ran
unconditionally in four sequential shards on every pull request.

## Building a fast reverse graph

Because this repo has no build step and `scripts/check-ts-import-extensions.mjs`
already enforces literal `.ts` import specifiers, Bun's native
`Bun.Transpiler.scanImports` can parse all 7,195 tracked JS/TS source files
with zero errors in ~800 ms (per-extension `ts` / `tsx` / `js` loaders with
leading `#!` shebangs commented out). Building the reverse dependency index
over the entire workspace takes ~1.6 seconds.

On `pull_request_target`, `ci.yml` now fetches the PR's changed files (both
`filename` and `previous_filename` on renames) from the GitHub Pull Request
Files API before `bun install` and writes them to
`$RUNNER_TEMP/pr-changed-files.json`, scoped to a read-only `GITHUB_TOKEN` on
that single step. `scripts/test-selection.mjs` reads that file and selects only
affected tests, while failing open to the full four-shard suite on pushes to
`main` or `wrench-integration`, manual dispatches, local runs, API failures,
truncated diffs (`>= 3000` files), global config/runner edits (`package.json`,
`bun.lock`, `bunfig.toml`, `tsconfig*.json`, `patches/**`, `ci.yml`,
`scripts/test*.mjs`, `scripts/test-preload.js`), or broad changes hitting 75%
or more of the suite.

## Two fan-out bugs that only showed up when measured

The first prototype looked clean on paper and immediately failed its first
real-commit benchmark: editing `apps/settings-display/view.ts` selected
**1,302 of 2,016 tests**, and editing `blog/feed.xml` selected **1,305**.

Tracing the BFS parent chain found a hilarious link:

```text
sdk/platform/z-bands.test.ts -> sdk/platform/z-bands.ts [lit: z-bands.test.ts]
```

The literal-path scanner meant to catch `readFileSync("vendor/...")` and
`new URL("./worker.ts", import.meta.url)` was matching backticked filenames
inside JSDoc comments and error strings—linking `z-bands.ts` to its own test
file and routing through `shell/main.ts` and `sdk/gui/toolkit.ts` into half
the repository. Stripping comments before scanning, restricting literal path
extraction to explicit file-I/O / `URL` / `join` / `spawn` calls in tests and
scripts (plus `new URL(..., import.meta.url)` worker edges anywhere), and never
allowing production source to depend on a `.test.*` file fixed that on the
spot: `apps/settings-display/view.ts` dropped from 1,302 files to 68.

Then we timed running those 68 files locally—and it still took **1m 52s**.
Profiling the test log showed that 139 seconds of that run came from five files
that had nothing to do with Display settings (`apps/wrench/samples.test.ts` at
56s, `scripts/native/scriptc/standalone/native-windows.test.ts` at 36s,
`session.test.ts` at 24s, `scripts/migrate-tree.test.js` at 12s, and
`apps/wap-apps.test.ts` at 11s). Every single one entered through the same
edge:

```text
apps/settings-display/view.ts
  -> apps/settings-display/index.ts
  -> apps/settings-display/manifest.ts  (lazy `module: () => import("./index.ts")`)
  -> shell/app-table.ts
```

App manifests deliberately use lazy thunks so `shell/app-table.ts` can register
desktop metadata without eagerly coupling every app's implementation to every
consumer of the app table. Stopping reverse traversal at an app manifest's lazy
self-registration edge—while still propagating changes to `manifest.ts` itself
into `shell/app-table.ts`, and wiring the few standalone/native integration
tests that boot specific apps (`glyphs`, `calc`, `tasks`, `page`, `filer`,
`cam`, `teapot`, `milkdrop`) explicitly—cut the `apps/settings-display/view.ts`
selection from 68 files down to **6 files running in 5.73 seconds** (including
`sdk/system/apps/internal/worker/worker-stage3b-services.test.ts`, which
actually exercises `settings-display`, plus the repo-wide toolbar, focus-ring,
Wren-visibility, and migration contract checks).

## What changed across real commits

Replaying the selector against the last 25 first-parent commits on `main`:

- Average selection dropped to **289 / 2,016 test files (85.7% skipped)**.
- Single-app edits like `#2820` drop to **6 / 2,016** (one Bun shard instead of
  four).
- Native Rust changes under `sdk/platform/native/yore-native/` select the **119**
  native and `scripts/native/` tests via explicit subtree rules.
- Pure docs and blog commits select **0 / 2,016** and exit cleanly without
  spawning Bun test shards.
- Edits to `package.json` or test infrastructure still run the **full** suite,
  as do all pushes to `main` and `wrench-integration`.

Format, lint, and the full typecheck (all 11 `tsc`/no-DOM projects and 42
architectural gates) remain unconditional on every PR. Because
`pull_request_target` executes the workflow file from `main`, the new PR file
fetch activates automatically once merged; until then, `scripts/test-selection.mjs`
preserves the legacy `CI_MIGRATION_TESTS` fallback.
