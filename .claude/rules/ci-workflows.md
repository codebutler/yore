# CI workflows — pin Node 22 for any ambient-node step

## The trap (issue #297 fallout)

`bunx wrangler deploy` / `bunx wrangler r2 object put` started failing on `main`
with:

```
Wrangler requires at least Node.js v22.0.0. You are using v20.20.2.
##[error]Process completed with exit code 1.
```

Nothing in the repo changed — the Namespace runners' **ambient `node` is
v20.20.2** (true of every profile), and a wrangler release bumped its floor to
**Node ≥22**. Any
workflow that shells out to `node` / `npx` / `bunx <node-tool>` inherits that v20
and breaks the moment the tool needs something newer. It bit the Worker deploy
*and* the Omnia disc upload (the latter only *after* a ~20 min ingest — an
expensive way to find out).

## The rule

**Any workflow with a `run:` step that invokes the runner's ambient Node — `node …`,
`npx …`, or `bunx <a-node-CLI>` (notably `wrangler`) — MUST pin Node first:**

```yaml
    steps:
      - uses: actions/checkout@v4.2.2
      - uses: actions/setup-node@v4
        with:
          node-version: "22" # LTS; satisfies wrangler's >=22 floor
      - uses: oven-sh/setup-bun@v2 # if also using bun
        with:
          bun-version: 1.4.5
```

Put `setup-node` right after `checkout`, before `setup-bun`. Pin the **major**
(`"22"`) — the failure was a major-version floor, and a major pin won't silently
jump to 24 and re-break, while still taking 22.x security patches. Bump the major
deliberately when a tool requires it.

## Every workflow runs on a `namespace-profile-*` runner (t-shirt sized)

pc has no GitHub-hosted runners — `runs-on: ubuntu-latest` does NOT resolve and
the job **fails at startup** (~4s, no steps run, logs 404). Every pc workflow
MUST target a Namespace profile (also where the v20.20.2 ambient node above
comes from). (Cost of learning this the slow way: the first
`sync-linux-engine.yml` dispatch died at startup on `ubuntu-latest`.)

**Namespace concurrency is PER-PROFILE**, and the per-profile cap is not easily
raised — so a single shared profile serializes everything through one small
pool. That is exactly what stuck PRs in the queue for HOURS: CI, e2e, preview
deploys, and 40-minute disc builds all contended for the one `default` pool, so
a long build or a burst of previews starved trivial PR gates (13–30s of real
work sat QUEUED 14+ min). The fix is **more pools, one per workload size** — a
t-shirt menu of profiles so different work lands in different pools and the
long-hold heavy jobs can never block the PR path:

| Profile | Shape (vCPU/GB) | Used by |
|---|---|---|
| `namespace-profile-xxs` | 1 / 2  | no current CI job |
| `namespace-profile-xs` | 2 / 4  | e2e `changes` gate; rebuild-catalogs.yml |
| `namespace-profile-sm` | 4 / 8  | previews/deploys only (pr-preview, deploy, deploy-preview-worker, preview-base-sync, sync-linux-engine) |
| `namespace-profile-md` | 8 / 16 | e2e.yml's atlas + guest-services (Playwright / v86 emulator) |
| `namespace-profile-lg` | 16 / 32 | disc builds (omnia, atlas-*) + busybox-rebuild (CPU-heavy compiles) |

(`namespace-profile-xl` — 32 / 64 — exists as headroom for a future very heavy
build; nothing routes to it yet.)

**The lima pool has two kinds of runner (2026-11-18).** The `gha` VM
(8 CPUs, 14 GiB) runs `/usr/local/bin/gha-scheduler`, configured in
`/etc/gha-runners/env`: at most `MAX_RUNNERS=2` **general** runners and, in a
separate pool, at most `MAX_HEAVY=1` **heavy** runner. A job whose `runs-on`
includes `heavy` gets only a heavy runner, so a multi-hour disc build or
crawl never holds a slot the PR checks need. (A general job may still take an
idle heavy runner.) Before this, `MAX_RUNNERS=1` let one Omnia rebuild queue
every PR's checks for hours. **Any job that can run longer than ~15 minutes
goes on `[self-hosted, linux, ARM64, lima, heavy]`**: today the disc
workflows (`omnia-disc`, `atlas-*-disc`, `gecko-disc`,
`machines-tools-discs`, `mirror-winxp-disc`, `publish-staged-disc`) and
`busybox-rebuild`. Each
runner container keeps `RUNNER_MEMORY=4500m`, so three at once fit in the
VM. (The heavy runner's container has 8 GB since 2026-11-20, as stated
when the Atlas shapefile workflow was written; check
`/etc/gha-runners/env` in the VM for the current value.) The scheduler's source of record is that file in the VM (a copy sits
at `/opt/gha-runners/build/gha-scheduler.py`); it is not in this repo.

**Correction (measured 2026-09-24, #1098):** `ci.yml`'s check job now runs
on the self-hosted lima pool (`runs-on: [self-hosted, linux, ARM64,
lima]`), not Namespace. The `xs` in `check (checks, xs)` is only a name.
They share the lima VM's CPUs with the e2e emulator jobs, so a unit test's
wall time there can be several times its time on an idle 2-CPU box. Size
test timeouts for that (see the Wren tests' comments). `bun run test`
(`scripts/test.mjs`) uses two file workers to match the 2-vCPU runner and a
15-second default test timeout; explicit per-test limits still apply. It
reruns, once and serially, the files of tests that
failed ONLY by Bun's `^ this test timed out after Nms.`, and annotates each
retry; an assertion failure is never retried, however slow.

The `checks` jobs across PRs and `main` use a job-level concurrency group
with `queue: max`. This runs one at a time on the shared Lima host without
canceling other PRs waiting for a check. Format runs first in the same job,
sharing checkout and dependency install with the other gates. Workflow-level
per-PR concurrency continues to cancel superseded commits.

**Queue depth on a shared profile matters more than any individual job's
runtime.** `lint`/`typecheck`/`test` used to be three separate matrix jobs all
targeting `xs`; each finishes in under a minute of real work, but every
concurrently-running PR contributes 3 more queued runner *requests* to that
one pool. Under a burst of parallel pushes this measured as 5-6+ minute queue
waits for jobs that ran in 20-40s once they got a runner — the bottleneck was
request count against the pool's concurrency cap, not job cost. Fixed by
merging them into ONE `checks` job. Lint/typecheck/test still run if another
gate fails, while a *cancelled* run (e.g. superseded by a
rapid second push) tears down instead of burning more runner time. Using
`always()` would keep running through a cancellation, which is exactly the
concurrent-push case this change targets — same total
`xs` work, one queued request instead of three. Prefer this shape for any new xs/xxs-pool
gate: minimize the *number* of jobs hitting a shared pool per push, not just
their individual size. The GitHub check name changed from three contexts
(`check (lint, xs)` / `check (typecheck, sm)` / `check (test, sm)`) to one
(`check (checks, xs)`) — the Default Rules ruleset's required-checks list had
to be updated by hand to match (this is a real gotcha: renaming/merging a
required check silently parks every open PR on "expected — waiting" until the
ruleset is edited in lockstep — there is no tool-based way to update it from
here, it's a manual GitHub Settings → Rules edit).

ci.yml sizes each job by its `runs-on: namespace-profile-<size>`. Rules of
thumb for a NEW workflow: pick the SMALLEST profile that fits (most jobs are
`xs`/`sm`); put anything CPU-heavy or long-running (>~5 min) on `md`/`lg` so it
stays off the PR-path pools; never route a heavy/long job to `xs`/`sm` (it
would hold a PR-path slot for minutes); and don't split cheap, fast gates into
separate jobs on a shared pool just for parallelism — each extra job is an
extra queue ticket other PRs' pushes have to wait behind. The profiles are
defined on the Namespace side (Profiles page); the label must match a profile
name exactly, or jobs queue forever waiting for a runner that never
provisions.

## When you do NOT need it

- **JS `uses:` actions** (e.g. `JamesIves/github-pages-deploy-action`,
  `rossjrw/pr-preview-action`) run on GitHub's **actions** Node runtime, which is
  already forced to a current version (node24) independent of the ambient PATH
  node. No pin needed.
- **Pure bun** steps (`bun run …`, `bun test`) use the `setup-bun` toolchain, not
  ambient node. (But `bun run <script>` where the *package.json script* calls
  `node` DOES hit ambient node, so that workflow still needs the pin.)
- **Go/native CLIs** like `rclone` (preview-base-sync, pr-preview) — not node.

## Current state (audit, 2026-06-26)

Pinned to Node 22:
- `e2e.yml` — runs `node scripts/e2e/*.mjs` (Playwright system e2e: disc
  install, Atlas streaming edition, Machines guest-services). Push to `main`
  + `workflow_dispatch` (every scenario); the catalog commit is skipped at
  job level (see "Catalog rebuild")
- `deploy-preview-worker.yml` — `bunx wrangler deploy`
- `gecko-disc.yml`, `gecko-promote.yml` — provenance validation, candidate packaging, and serialized promotion/rollback
- `omnia-disc.yml` — `bunx wrangler r2 object put` + several `node -e` steps
- `atlas-data-disc.yml` — `bunx wrangler r2 object put` + a `node -e` pointer step.
  Manual only (`workflow_dispatch`, no `push:`), like `atlas-vintage-disc.yml`:
  a publish changes every user's install and needs Eric's go-ahead at the time
- `atlas-terrain-disc.yml` — `bunx wrangler r2 object put` + a `node -e` pointer step
  (builds tippecanoe from source — not in apt; worldwide NE-10m terrain disc)
- `atlas-nhpn-disc.yml` — `node -e` report, oracle-switch and pointer steps
  (the NHPN gap years 1995, 1997, 1998, 2004; uploads via rclone; heavy pool,
  its own concurrency group `atlas-nhpn-disc` with `cancel-in-progress:
  false`, so it queues behind a vintage build and never cancels one). Manual
  only, `publish` default false; each member is fetched by its pinned HTTP
  range and sha256 (scripts/atlas/nhpn/sources.ts)
- `atlas-hydro-disc.yml` — `node -e` pointer step (uploads via rclone, not wrangler —
  national NHD can exceed the 300 MiB single-file cap; builds tippecanoe from source)
- `atlas-history-disc.yml` — `node -e` report + pointer steps (fetches the
  history disc's 12 sources with `scripts/atlas/history/fetch.mjs`, builds it
  with `build-history-disc.mjs --mirror`, uploads via rclone with
  `--no-check-dest`). Manual only (`workflow_dispatch`, input `publish`
  default `false`), on the heavy pool, concurrency group
  `atlas-history-disc` (not shared with `atlas-vintage-disc`)
- `publish-staged-disc.yml` — `node -e` verify + pointer steps, and
  `node scripts/publish-staged.mjs` in manifest mode (publishes a disc built
  outside CI from a `disc-<pkg>` prerelease: `<pkg>.iso` + `<pkg>.iso.json`,
  or any files listed in `<pkg>.publish.json`, checked by length and sha256;
  rclone to R2, the pointer last). Manual only, on the heavy pool (a 2 GB
  package runs past 15 minutes)
- `linux-debian-mirror.yml` — Node 22 before Bun setup. Manual only, on the
  heavy pool, with its own `linux-debian-mirror` concurrency group and
  `cancel-in-progress: false`. Verifies the selected unkernel release by
  kernel ABI, byte size and SHA-256, then reports image and metadata sizes.
  Only `publish=true` installs rclone and uploads to R2.
- `atlas-places-disc.yml` — `node -e` report + pointer steps (fetches GNIS
  2021, the 2010 gazetteer, ETOPO1 and the National Register's pages with
  `scripts/atlas/places/fetch.mjs`, builds with `build-places-disc.mjs
  --mirror`, uploads via rclone with `--no-check-dest`). Manual only
  (`workflow_dispatch`, input `publish` default `false`), on the heavy pool,
  concurrency group `atlas-places-disc`
- `machines-tools-discs.yml` — `node -e` version-resolve + pointer steps (mirrors
  virtio-win + spice-guest-tools into R2; uploads via rclone, not wrangler)
- `atlas-vintage-disc.yml` — `node -e` pointer step (per-year matrix built
  from `inputs.year`, so unselected years never take a runner; a job-level
  `if:` cannot read `matrix`, and a workflow that tries fails to load). Uploads via rclone, not wrangler: the national disc is multi-GB and
  `wrangler r2 object put` caps single files at 300 MiB; rclone's S3 multipart
  carries any size (same R2 S3 keys as preview-base-sync). The Node pin remains for
  the `node -e` step.
  Manual only (`workflow_dispatch`): a merge to `main` never republishes it.
  Input `year` is one of the record years 1992, 1999, 2000, 2002, 2003,
  2005, 2006, the shapefile years 2007–2025, or `all` (all 26, one at a time:
  `max-parallel: 1`), and optional `years` (a JSON array of years such as
  `["1992","1999"]`) overrides `year` when non-empty. Runs on
  `[self-hosted, linux, ARM64, lima, heavy]`.
  A step after
  `bun install` runs `scripts/atlas/tiger/vintage-params.ts` (tested), which
  writes the year's effective `source`, `ATLAS_POOL`, and `ATLAS_NET` to
  `$GITHUB_OUTPUT`:
  2025, which UChicago lacks, reads Census whatever `source` says with
  `ATLAS_NET=1` (as does any explicit `source=census` run), and
  shapefile years run at `ATLAS_POOL` 4 (record years keep the build's 6).
  The build step and the oracle step read those outputs, so year logic
  stays out of the YAML. Input `source` (default
  `uchicago`, or `census`) is passed to the build as `--source`: the UChicago
  R2 copy of the Census archive is read first; a state listing or file it
  fails after its retries comes from Census (a file then from the Wayback
  Machine), and after 3 such failures in a row the rest of the run reads
  Census (`<iso>.json`'s `sources` counts each file). 1999–2005 memory
  in the 4,500 MiB container is unmeasured, and so is every shapefile year
  but 2010 (3,942 MiB `anon` at pool 6); the heavy runner now has 8 GB.
  The digest step also runs after a failed build that left its
  `<iso>.json`, so a disc over the CD (the build removes the ISO and exits
  1) is reported with its sizes.
  Inputs `states` (default `"all,60,66,69,72,78"` — all 50 states, DC, and the
  five inhabited territories) and `publish` (default `false`): when the build
  includes all five territories (`60,66,69,72,78`), a `Verify US territories`
  step runs `scripts/atlas/verify-territories.ts` before the Census oracle and
  upload. Without `publish`, the channel-version, rclone-install, oracle and
  R2-upload steps are skipped and the run only builds, reports, and verifies. With
  `publish` and the resolved source `uchicago`, a step before any upload runs
  `tiger/build-oracle.mjs` over the build's `<iso>.sources.json`: a sample of
  its UChicago archives (Middlesex CT first, the rest spread across states)
  is compared with Census by sha256 (a shapefile zip whose whole sha256
  differs, by its data members: Census re-packaged 2024's zips), and a
  disagreement or no sample checked fails the job. `inputs.*` and
  `matrix.year` reach `run:` lines only through `env:`. No GDAL.
  Every disc is the compact `street` layout (streets.bin, graph.bin v3,
  lines.bin, v3 address; aimed at a 650 MiB CD per year), with no
  tippecanoe; the legacy `pmtiles` layout and its `format` input were
  retired in the compact-disc spec's Phase 5.
  A shapefile year's survey (`survey-shp.ts`) and DP ladder run in the
  local driver (`shp-national.mjs`), which reads a source mirror; this job
  has none and builds at the row's `dpMeters`.

No pin needed (no ambient-node step):
- `linux-desktop.yml` (bun + Docker: builds and runs the Linux desktop with no
  screen, `scripts/native/linux/check-desktop.sh`). Manual only, on the heavy
  pool. It needs Docker on the runner, which nothing here but
  `linux-packages.yml` does; it has not run in CI yet.
- `linux-packages.yml` (bun + Docker: builds the Linux desktop's pacman
  packages). Manual only, on the heavy pool. With `publish` (default false,
  `main` only) the build starts from nothing (a volume and images of its own,
  hours), and two more jobs follow, each with an environment of its own:
  `sign` has only the signing key and runs only `sign-repository.sh`, with no
  network; `upload` has only the keys of the bucket `yore-pacman`. Actions are
  pinned by commit, images by digest, rclone by version and sha256: keep it so
  here, and never pipe a download into a shell. It has not run yet, and its
  first publish needs the owner's go-ahead (docs/linux-desktop.md § Updates).
- `ci.yml` (one bun-only `checks` job: format+lint+typecheck+test;
  `pull_request_target`, push to `main`/`wrench-integration`,
  `workflow_dispatch`; the catalog commit is skipped at job level),
  `rebuild-catalogs.yml` (bun builders), `regenerate-wren-bindings.yml`
  (bun + the repo's native oxfmt), `deploy.yml` (JS action),
  `pr-preview.yml` (rclone + JS action), `preview-base-sync.yml` (rclone),
  `busybox-rebuild.yml` (no node), `sync-linux-engine.yml` (git/grep +
  `peter-evans/create-pull-request` JS action).

## PR queue cleanup and changed-file test selection

`ci.yml` also listens for `pull_request_target: closed`. That event shares the
PR's workflow concurrency group and cancels its queued/running checks; the
`checks` job skips the close event before acquiring a runner or entering
`ci-checks-lima`. Merges still get the normal push-to-main check. Do not give
close events a separate concurrency group or move cancellation into a job
behind the same queue it is supposed to clear.

On open PRs, `ci.yml` fetches the PR's changed file list (including
`previous_filename` on renames) from the GitHub Pull Request Files API using
the read-only `pull-requests` permission before `bun install` and writes it to
`$RUNNER_TEMP/pr-changed-files.json`, passed to `bun run test` via
`CI_CHANGED_FILES_PATH`. `scripts/test-selection.mjs` scopes PR unit tests to
the subset of the suite transitively affected by the changed files:

- **Reverse dependency graph**: scans JS/TS static and dynamic imports (via
  `Bun.Transpiler.scanImports`), `new URL(..., import.meta.url)` worker/asset
  edges, explicit file-I/O/spawn literal references in tests and scripts, the
  imports inside a program a test runs with `bun --eval`, and
  `scripts/test-preload.js` host-to-seam bindings.
- **Repo-walking contract rules & non-JS fallbacks**: maps directory-scanning
  tests (`apps/toolbar-rule.test.ts`, `apps/wap-apps.test.ts`,
  `sdk/gui/focus-ring-rule.test.ts`, `sdk/gui/setter-readers.test.ts`,
  `sdk/wren/corpus.test.ts`, `sdk/wren/gen/{no-hidden,not-generated}.test.ts`,
  `apps/help/*-examples.test.ts`, `scripts/toolkit-migration-contract.test.js`,
  `scripts/lint-config.test.mjs`, `scripts/e2e/check-guest-filter.test.js`,
  native Rust/Objective-C subtrees, etc.) and falls back to the owning subtree
  for deleted files or unreferenced non-JS assets.
- **Fail-open full suite**: local runs, branch pushes (`main`,
  `wrench-integration`), manual dispatches, API failures, truncated diffs
  (`>= 3000` files), global config/runner changes (`package.json`, `bun.lock`,
  `bunfig.toml`, `tsconfig*.json`, `jsconfig.json`, `patches/**`,
  `.github/workflows/ci.yml`, `scripts/test*.mjs`, `scripts/test-preload.js`),
  and broad changes hitting `>= 75%` of the suite all run the full 4-shard
  suite. Format, lint, and full typecheck still run unconditionally on every PR.
- **Dynamic sharding**: `scripts/test-sharded.mjs` skips `bun test` when zero
  unit tests are affected (e.g. docs/blog-only PRs) and scales shard count
  (`1..4`, ~250 files per shard) for scoped PR runs so small PRs pay one Bun
  process startup instead of four.

The full typecheck includes `tsconfig.system.json`, which covers the vnet
source set with identical compiler options. `tsconfig.vnet.json` stays useful
for focused local runs but is not a second invocation in the full gate.

## Catalog rebuild (blog feed + help index)

`rebuild-catalogs.yml` runs on `push` to `main` and `wrench-integration`
(plus manual dispatch). One job per branch, concurrency group
`rebuild-catalogs-<branch>` with `cancel-in-progress: true` — a burst of
merges cancels the in-flight rebuild and starts over from the branch's
latest commit. It regenerates `blog/feed.xml` (on `main` only) and
`apps/help/sdk-index.json` (Help's API Reference catalog: every public module in TypeScript and Wren,
built by `scripts/help-reference.ts` from the TypeScript source and the Wren
bindings IR — compact JSON, ignored by oxfmt) and pushes a `chore:` commit to
the same branch if either file changed. No-op if they are already current (so
a bot commit does not loop). `wrench-integration` is covered because the
reference documents the Wren bindings, which change there first; the Default
Rules ruleset only protects the default branch, so the deploy key's push to
`wrench-integration` needs no bypass. Both branches commit `sdk-index.json`,
so a main → wrench-integration sync can conflict on it: take either side —
the job regenerates it after the merge is pushed. The feed stays `main`-only
so it never conflicts.

The catalog-only follow-up push is skipped in `ci.yml` and `e2e.yml` by a
JOB-level `if:` on the push payload, not a trigger-level filter:

```yaml
if: >-
  github.event_name != 'push' ||
  github.event.head_commit.message != 'chore: regenerate blog feed and help index'
```

(`ci.yml`'s `checks` job; `e2e.yml`'s `changes` job, whose dependents are
skipped with it.) The message is matched exactly, the string
`rebuild-catalogs.yml` commits with on both branches; change one, change all
three. The bot's push is only ever that one commit (it resets to the branch
before committing, and stages only the catalogs), so any push whose head is
a human commit — source and catalogs together included — still runs. The
run is recorded as "skipped", where the old `push.paths-ignore` left no run
at all and put GitHub's diff evaluation in the trigger path. That skipped
run would cancel the in-flight run of the merge it follows (both workflows
use `cancel-in-progress` per branch), so each workflow's `concurrency.group`
gives a catalog push a group of its own (`ci-catalog-<run_id>`,
`e2e-catalog-<run_id>`). Keep that when touching the concurrency block.
PR checks still run through `pull_request_target`; production deployment
still publishes the regenerated catalogs. Do NOT put `[skip ci]` on the bot
commit: it also skips `deploy.yml`, which must publish them.
`regenerate-wren-bindings.yml` still skips the catalog push with a
`push.paths-ignore` of its own (and an `if:` on its own bot message).

**Re-running main after GitHub drops a push event.** An outage can deliver a
merge with no CI or E2E run at all. Both workflows take `workflow_dispatch`:

```sh
gh workflow run ci.yml --ref main
gh workflow run e2e.yml --ref main
```

A dispatch runs the workflow file and code at that ref (`github.sha` is its
head, which `ci.yml`'s checkout falls back to when there is no
`pull_request`), with the same read-only token and no secrets, and joins the
branch's concurrency group. In `e2e.yml` a dispatch has no push range for
`dorny/paths-filter` (`base: github.ref` would compare the ref with itself),
so the `changes` job skips the filter and reports every output `'true'`: a
dispatch runs every scenario.

PRs must **not** commit those files, and PR CI must **not** fail when they
are stale. The old `check:blog-feed` / `check:help-index` matrix gates are
gone. Local `bun run build:blog-feed` / `bun run build:help-index` still
exist for inspection; do not `git add` the output on a feature branch.

The job also runs `bun run report:wrench-coverage`
(`scripts/report-wrench-app-coverage.mjs`) with `continue-on-error: true`, so
the Wrench coverage-track numbers (docs/wrench/app-coverage.json) show up in
CI output on every push without ever gating the job — it writes nothing to
disk and commits nothing.

This job pushes directly to main (and wrench-integration). For main, the
Default Rules ruleset therefore has to:

1. **Not** require `check (check:blog-feed, xs)` or `check (check:help-index, xs)`
   — those jobs no longer exist, and leaving them required parks every PR on
   "expected — waiting."
2. List **deploy keys** as a bypass (`always`). Required status checks
   attach to a SHA; a commit created in this job has none yet, so without a
   bypass GitHub rejects the push (GH013). The natural bypass actor would be
   the GitHub Actions app, but the ruleset bypass picker never offers it on
   this user-owned repo (searching `github-actions` finds nothing — a known
   gap on personal accounts), so the workflow instead pushes **over SSH as a
   write-access deploy key**: `actions/checkout`'s `ssh-key:` input is fed
   the `CATALOG_DEPLOY_KEY` Actions secret (private half), whose public half
   is registered under Settings → Deploy keys with write access. The
   workflow's own `GITHUB_TOKEN` stays `contents: read`. If the push starts
   failing GH013 again, check all three pieces: the ruleset's deploy-keys
   bypass, the deploy key, and the secret. The workflow never runs on
   `pull_request` / `pull_request_target` — it only ever executes
   already-merged main.

## Wren bindings regeneration

`regenerate-wren-bindings.yml` is the same shape as the catalog rebuild, for
the committed Wren bindings (`sdk/wren/generated/`, `docs/wren/SIGNATURES.md`):
on `push` to `main` **and** `wrench-integration` (plus manual dispatch), one
job per branch (concurrency group `regenerate-wren-bindings-<branch>`,
`cancel-in-progress: true`), `bun run build:wren-bindings`, and a
`chore: regenerate wren bindings` commit pushed back to that branch only when
the output changed. Unlike the catalogs, PRs DO commit the generated tree and
`bun run typecheck` fails when it is stale; this job only repairs the case of
two PRs that each regenerated correctly and then merged. It pushes with the
same `CATALOG_DEPLOY_KEY` deploy key, so the ruleset protecting each branch
it pushes to needs the deploy-keys bypass (the Default Rules ruleset has it
for `main`; add it to any ruleset covering `wrench-integration`).

## apt-package availability — don't assume; the runner is Ubuntu 22.04 (jammy)

The Namespace runners are **Ubuntu 22.04 (jammy)** (every profile). Before adding
a tool to an `apt-get install` line, confirm jammy actually ships it — a newer
local Ubuntu having the package proves nothing. **`tippecanoe` is NOT in apt at
all** (no official deb/PPA; Mapbox/Felt ship it source-only), so `apt-get install
tippecanoe` fails with `E: Unable to locate package tippecanoe`. `atlas-terrain-disc.yml`
and `atlas-hydro-disc.yml` build it from source instead, at the `scripts/atlas/tippecanoe.ref`
pin (`git clone felt/tippecanoe && make && make install`,
deps `build-essential libsqlite3-dev zlib1g-dev`). Apt-shipped tools used elsewhere
(`gdal-bin`, `xorriso`, `unzip`) are fine on jammy.

**The e2e runners are ARM64 Ubuntu 24.04 (noble)** — `runs-on: [self-hosted,
linux, ARM64, lima]`, and the job log's apt sources read `ports.ubuntu.com …
noble`. That is NOT the jammy image described above for the Namespace profiles;
read the apt lines in a job's own log before assuming a release. So
an x86-only package fails at `apt-get` before any scenario runs. `gcc-multilib`
(`gcc -m32`) has no arm64 candidate; building the i686 guest clients there
needs the cross toolchain: `gcc-i686-linux-gnu libc6-dev-i386-cross`, invoked as
`i686-linux-gnu-gcc`. `e2e.yml` picks by `uname -m`. Test an ARM step before
pushing with `docker run --platform linux/arm64 ubuntu:24.04` (match the release
the job log shows) — that reproduces the runner's apt view.

`ci.yml` runs on `pull_request_target`, so a PR executes the default branch's
workflow file with the PR head's scripts. That is why every `bun test` in
`ci.yml` goes through a package script (`bun run test`, `bun run test:renderer`,
both `scripts/test.mjs`): the PR controls the script, not the step. Anything a
PR must control goes in a checked-out file, not the workflow. The main E2E
workflow now runs only after a push to `main` (or a `workflow_dispatch`, which
runs every scenario); its path filter selects heavy scenarios from the push's
changed files. A change to `e2e.yml` is exercised after it reaches `main`, or
by dispatching it on its branch (`gh workflow run e2e.yml --ref <branch>`)
once `main`'s copy has the dispatch trigger.

**When you add a new workflow or a new `run: node …` / `bunx wrangler …` step,
add the `setup-node@v4` pin and update this audit list.**

## paths-filter `!` negations need `predicate-quantifier: some-with-excludes`

`dorny/paths-filter`'s default predicate is `some`: a file matches a filter if it
matches **any** rule. A rule like `!shell/tray/yorenet.ts` therefore matches
*every file that isn't that path* — blog markdown, CSS, docs, the lot. Combined
with a real glob (`sdk/system/**`), the filter still lights up for unrelated
changes because the negated rule alone is enough.

That bug kept E2E `guest-services` running on essentially every PR after #843
added `!tray` / `!status-window` exclusions (meant to skip YoreNet chrome). Fix
is either:

1. **Prefer explicit positives** when the keep-list is small (what `e2e.yml`'s
   `guest` filter does now: `sdk/system/yorenet.ts` + `sdk/system/yorenet/internal/**` (the fabric moved there in G6b) + `sdk/system/presence/internal/protocol.ts`), or
2. Set `predicate-quantifier: some-with-excludes` on the paths-filter step so
   `!` rules actually exclude.

Never add a `!` pattern to a filter under the default `some` predicate.

## Run an e2e suite in parallel, not as N serial steps

`e2e.yml`'s guest-services job used to run its ~11 emulator scenarios as ~11
serial `run:` steps — 4m11s of wall clock on an 8-vCPU runner where each script
drives one browser (~1 core). They now go through
**`scripts/e2e/run-parallel.mjs`** in a single step (`"label=cmd"` args), which
buffers each job's output, repeats any failure at the end, and retries failures
serially once. Two rules came out of building it:

- **Concurrency: one job per two cores** (the runner's default; override with
  `--jobs`/`E2E_JOBS`). At one-per-core the guests boot ~3x slower and the
  scripts' fixed 30s waits start expiring — a booting emulator is CPU-bound, so
  oversubscription produces timeouts, not merely slower runs. Measured: 4-core
  box, 11 scenarios — 337s serial, 174s at `--jobs 2` (all pass), one hard
  timeout at `--jobs 4`.
- **Keep it in ONE job, not a matrix.** A runner job per scenario would pay the
  `namespace-profile-md` queue wait (40s–3min, measured) eleven times over.
- **Every job is bounded** (`--job-timeout`, default 300s). The scripts await
  page work with no timeout of their own, so one wedged guest used to hold its
  slot until the workflow's 15-minute limit cancelled everything: no retry, no
  summary, and the hung job's buffered output never printed (#1098 lost three
  runs to the wall that way). A job past the bound is killed with its process group and
  reported with what it printed. Don't raise the bound to make a slow job pass.
- **Wait on the guest's own signal, never on a quiet screen or a timer.**
  The runner shares a Mac with every local agent (host load average ~75
  measured during #1132), so any fixed sleep or "screen stopped changing"
  probe eventually loses. A QEMU guest runs qemu-guest-agent: boot is done
  when it answers a resync, and commands go through guest-exec
  (qemu-audio.mjs, qemu-vnet.mjs). A console v86 guest has no agent: use
  `scripts/e2e/lib/guest-console.mjs` — `waitForShell()` retries one
  idempotent command until its result reaches the host over the 9p
  automount, then every other command is typed ONCE and reports completion
  through a file it writes to `/mnt/Home`. Never re-type a non-idempotent
  command on a timer: the extra copies run later (v86-clipboard's
  `GOT:GOT:GOT:GOT:clip-out-…` was exactly that).
- **"Passes alone, fails in parallel" is a race, not load.** Contention only
  widens a window that is already there. keyed-prefix-slaac's `Error: rst` was
  `vnet.enable()`/`disable()` overlapping boot's `restore()`, which left the
  :80 listener on a dead stack (`sdk/system/vnet/internal/enable-reentry.test.ts`). To reproduce
  CI locally, run the suite in `docker run --platform linux/arm64 --cpus=3`
  on the Playwright noble image. A roomy local machine never hits it.
- **The e2e runner shares a host, and each job gets 4500 MiB.** `runs-on:
  [self-hosted, linux, ARM64, lima]` is a Docker container that
  `gha-scheduler` starts per job inside the `gha` lima VM (8 CPUs, 14 GiB)
  on the same 32 GB, 10-core Mac that runs Docker's VM and every local
  agent's test runs. Each container is capped at `RUNNER_MEMORY=4500m` (a
  memcg, no swap), with up to `MAX_RUNNERS=6` of them sharing the VM's CPUs
  (`/etc/gha-runners/env` in the VM; that sizing is Eric's call). When the
  host is busy (load average 30+, swap nearly full, measured during #1119),
  CI's "parallel load" is really host contention. Don't run a local docker
  replica while a CI e2e job is running; it skews both.
- **Budget memory, not just cores.** A job past the container's cap is killed
  by the memcg OOM killer; `sudo dmesg -T` in the VM (`limactl shell gha`)
  names the victim. The GitHub runner gives step processes
  `oom_score_adj=500`, so after a renderer the next victim is often the
  step's own `bash`: exit 137, no retry, no summary (#1098). Four scenarios
  at once needed ~6 GB. run-parallel now reads `memory.max` and starts a job
  only while the running jobs' estimates fit (measured peaks, rounded up, in
  `scripts/e2e/memory-estimates.mjs` by label; 1000 MB when absent). On Linux it samples each job's
  process-tree RSS and prints the peak per job, warning when one outgrows
  its estimate. QEMU scenarios are ~2 GB each, v86 ~0.9, TinyEMU ~0.7.
  Replica: `docker run --memory=4500m --memory-swap=4500m --shm-size=2g`
  on `mcr.microsoft.com/playwright:<version>-noble` (arm64).
- **A destroyed emulator keeps its memory after `destroy()` resolves.** A
  QEMU worker holds its ~1.6 GB for ~2.3 s after `destroy()` resolves and
  the VM's Web Lock is released. That tail is Chromium's worker teardown;
  terminating the pthreads first does not shorten it. A scenario that boots
  a second VM in the same page right away holds both (qemu-vnet's step 5:
  one 2.8 GB renderer). That was the "step 5 loses the whole browser" flake
  in #1119. Give the second VM a fresh page: closing the page ends the
  renderer process and frees the memory at once.

**The boot-window race this exposed** (`scripts/e2e/lib/quiet-desktop.mjs`):
the machines/vnet scripts killed the Tip of the Day + welcome sticky windows
ONCE, after a fixed `waitForTimeout`. The Startup alias opens Tips whenever boot
gets there, so under load it appears AFTER the kill, composites above the app
window, and swallows every click until a 30s locator timeout. First-class fix:
`?welcome=0` / `navigator.webdriver` / `localStorage['yore.welcome.disabled']`
(and the legacy `yore.tips.disabled` several older e2e scripts already set)
skip the Startup folder entirely — see `sdk/system/environment/internal/boot-flags.ts`. The DOM
sweep in `suppressBootWindows(page)` remains as defense in depth. If you still
detach a window, **`w.remove()`**, don't press its close button — closing the
sticky raises an unsaved-changes modal whose backdrop blocks clicks just as well.
