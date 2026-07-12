# CI workflows — pin Node 22 for any ambient-node step

## The trap (issue #297 fallout)

`bunx wrangler deploy` / `bunx wrangler r2 object put` started failing on `main`
with:

```
Wrangler requires at least Node.js v22.0.0. You are using v20.20.2.
##[error]Process completed with exit code 1.
```

Nothing in the repo changed — the `namespace-profile-default` runner's **ambient
`node` is v20.20.2**, and a wrangler release bumped its floor to **Node ≥22**. Any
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
          bun-version: 1.3.11
```

Put `setup-node` right after `checkout`, before `setup-bun`. Pin the **major**
(`"22"`) — the failure was a major-version floor, and a major pin won't silently
jump to 24 and re-break, while still taking 22.x security patches. Bump the major
deliberately when a tool requires it.

## Every workflow runs on `namespace-profile-default`

pc has no GitHub-hosted runners — `runs-on: ubuntu-latest` does NOT resolve and
the job **fails at startup** (~4s, no steps run, logs 404). Every pc workflow
sets `runs-on: namespace-profile-default` (the Namespace runner profile; it's
also where the v20.20.2 ambient node above comes from). A new workflow MUST use
it too. (Cost of learning this the slow way: the first `sync-linux-engine.yml`
dispatch died at startup on `ubuntu-latest`.)

## When you do NOT need it

- **JS `uses:` actions** (e.g. `JamesIves/github-pages-deploy-action`,
  `rossjrw/pr-preview-action`) run on GitHub's **actions** Node runtime, which is
  already forced to a current version (node24) independent of the ambient PATH
  node. No pin needed.
- **Pure bun** steps (`bun run …`, `bun test`) use the `setup-bun` toolchain, not
  ambient node. (But `bun run <script>` where the *package.json script* calls
  `node` — e.g. `check:help-index` → `node scripts/build-help-index.mjs` — DOES
  hit ambient node, so that workflow still needs the pin.)
- **Go/native CLIs** like `rclone` (preview-base-sync, pr-preview) — not node.

## Current state (audit, 2026-06-26)

Pinned to Node 22 (have ambient-node `run:` steps):
- `ci.yml` — `check:help-index` runs `node scripts/build-help-index.mjs`
- `e2e.yml` — runs `node scripts/e2e/*.mjs` (Playwright system e2e: disc
  install, Atlas streaming edition, Machines guest-services)
- `deploy-preview-worker.yml` — `bunx wrangler deploy`
- `omnia-disc.yml` — `bunx wrangler r2 object put` + several `node -e` steps
- `atlas-data-disc.yml` — `bunx wrangler r2 object put` + a `node -e` pointer step
- `atlas-terrain-disc.yml` — `bunx wrangler r2 object put` + a `node -e` pointer step
  (builds tippecanoe from source — not in apt; worldwide NE-10m terrain disc)
- `atlas-hydro-disc.yml` — `node -e` pointer step (uploads via rclone, not wrangler —
  national NHD can exceed the 300 MiB single-file cap; builds tippecanoe from source)
- `atlas-vintage-disc.yml` — `node -e` pointer step (per-year matrix). Uploads via
  rclone now, NOT wrangler — the national disc is multi-GB and `wrangler r2 object
  put` caps single files at 300 MiB; rclone's S3 multipart carries any size (same
  R2 secrets as preview-base-sync). The Node pin remains for the `node -e` step.

No pin needed (no ambient-node step):
- `deploy.yml` (JS action), `pr-preview.yml` (rclone + JS action),
  `preview-base-sync.yml` (rclone), `busybox-rebuild.yml` (no node),
  `sync-linux-engine.yml` (git/grep + `peter-evans/create-pull-request` JS action).

## apt-package availability — don't assume; the runner is Ubuntu 22.04 (jammy)

The `namespace-profile-default` runner is **Ubuntu 22.04 (jammy)**. Before adding
a tool to an `apt-get install` line, confirm jammy actually ships it — a newer
local Ubuntu having the package proves nothing. **`tippecanoe` is NOT in apt at
all** (no official deb/PPA; Mapbox/Felt ship it source-only), so `apt-get install
tippecanoe` fails with `E: Unable to locate package tippecanoe`. `atlas-vintage-disc.yml`
builds it from source instead (`git clone felt/tippecanoe && make && make install`,
deps `build-essential libsqlite3-dev zlib1g-dev`). Apt-shipped tools used elsewhere
(`gdal-bin`, `xorriso`, `unzip`) are fine on jammy.

**When you add a new workflow or a new `run: node …` / `bunx wrangler …` step,
add the `setup-node@v4` pin and update this audit list.**
