# Disc packages — on-demand heavy content (issue #288)

How an app pulls heavy content (a reference corpus, engine assets, large
data) on demand instead of shipping it in the base load. A package is a
**CD-ROM disc image** (`.iso`): fetched once from a host we control,
verified, persisted locally, and mounted read-only into the VFS. Offline
after install. Read this before adding a package or touching the installer.

## The one seam apps use

```js
import { ensureDisc } from "../../packages/install.js";
const mountPath = await ensureDisc("omnia"); // → "/Discs/Omnia Reference"
const text = await readBlob(`${mountPath}/some/file.txt`); // normal VFS reads
```

`ensureDisc(pkgId)`:
- If the disc is already installed (its `.iso` is in `/Home/Library/Discs/`
  and its recorded `pkgVersion` matches the registry), it mounts and returns
  the `/Discs/<Volume Name>` path — instant, offline, no wizard.
- Otherwise it runs the **Setup wizard** (Welcome → install → Finish): fetch
  → sha256-verify → write the `.iso` under `/Home/Library/Discs/` → mount at
  `/Discs/<Volume Name>`.
- Rejects with `CancelError` if the user cancels.
- Concurrent calls for the same `pkgId` share one in-flight download (module
  `inflight` Map). Concurrent calls for *different* pkgIds share the single
  Setup window — fine in practice, out of the per-pkgId concurrency scope.

Apps never import `iso-mount.js` or the Worker directly. `ensureDisc` is the
seam. After it resolves, read content through the normal `vfs.readBlob` /
`vfs.readURL` — the `.iso` is a real mounted volume, so one HTTP fetch backs
thousands of small-file reads.

## Where things live

- **Catalog:** `js/packages/registry.js` — in-repo, type-checked. One entry
  per package: `{ pkgId, title, isoName, url, bytes, sha256, version, volumeName }`.
- **Orchestrator:** `js/packages/install.js` — `installCore` (pure state
  machine, injected deps, bun-tested) + `ensureDisc` (wires real deps) +
  `downloadStream` + `CancelError`.
- **Verify:** `js/packages/verify.js` — `sha256Hex` / `verifyBytes` (pure).
- **Wizard UI:** `js/apps/installer/` — NSIS-style multi-page Setup window
  (Welcome/Finish banner pages + segmented progress interior page). It is a
  **passive view**: `installCore` drives it via the `installerUI()` controller
  (`begin`/`progress`/`fail`/`confirmUpdate`/`finish`). `begin()` shows
  Welcome and *awaits Next*; `finish()` shows Finish and *awaits Finish* — so
  the install gates on the user's clicks (both are awaited by `installCore`).
- **Stored discs:** `/Home/Library/Discs/<isoName>` — ordinary userFS `file`
  records (`kind:'disc'`, `versioning:false`). `/Home/Library/Discs` is a
  carve-out in `USER_WRITABLE_EXCEPTIONS` (`js/vfs/index.js`) so the user can
  **delete the `.iso` in Filer to uninstall**.
- **Mounts:** `/Discs/<Volume Name>` — via `mountIso(entry, { base: "/Discs" })`
  (`js/vfs/iso-mount.js`). Session-scoped: **no auto-remount on boot** — a disc
  re-mounts only when an app calls `ensureDisc` again (instant, from the stored
  `.iso`). Eject = `ejectIso(path)` (unmount, bytes stay). `ejectBySourceId(id)`
  drops a stale mount before re-installing an updated disc.

## The hard hosting constraint (shapes everything)

The page runs under COEP `require-corp`. To **read** package bytes with a
cross-origin `fetch()` the response needs BOTH:
- `Cross-Origin-Resource-Policy: cross-origin` (loadable under require-corp), and
- `Access-Control-Allow-Origin` (CORS — so `fetch()` can read the body).

CORP alone is **not** enough (a no-cors fetch returns an opaque body). So the
install source must be same-origin or a host we control that sets both. It
**cannot** be GitHub Releases / an arbitrary CDN — same reason CDNs are banned
project-wide.

**Host:** the existing preview Worker over R2. `infra/preview-worker/src/index.js`
serves `GET /packages/<id>/<version>.iso` straight from the `pc-previews`
bucket with CORP + `Access-Control-Allow-Origin: *` + immutable cache. ISOs are
versioned in the path so the immutable cache is safe.

## Adding a new package

1. **Build a deterministic `.iso`.** Write `scripts/build-<pkg>-iso-package.mjs`
   using `buildIso` from `js/vfs/iso-builder.js` (pure; pattern:
   `scripts/build-sample-iso-package.mjs`). Add a determinism test (build twice
   → identical sha256). Run it; it prints the byte length + sha256.
2. **Add the registry entry** in `js/packages/registry.js` with the printed
   `bytes` + `sha256`, a `version` (start at 1), and the host `url`
   (`https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso`).
3. **Upload to R2** — `--remote` is MANDATORY (without it wrangler 4.x writes to
   the local simulator, and the live URL 404s):
   ```sh
   bunx wrangler r2 object put pc-previews/packages/<id>/<version>.iso \
     --file <path-to-iso> --content-type application/x-iso9660-image --remote
   ```
   Verify: `curl -I https://pc-previews.eric-c6b.workers.dev/packages/<id>/<version>.iso`
   → expect `200`, `application/x-iso9660-image`, `access-control-allow-origin: *`,
   `cross-origin-resource-policy: cross-origin`.
4. **Have the app call `ensureDisc("<id>")`** where it needs the content.

**Republishing a rebuilt disc:** bump `version` + `sha256` in the registry,
upload the new versioned object, ship the registry change. Installed clients on
the old version get the "Update Available" prompt on next `ensureDisc`.

## Deploy gotchas (learned the hard way)

- **`wrangler r2 object put` defaults to the LOCAL sim.** Always pass `--remote`.
  Run from the repo root so the relative `--file` path resolves.
- **The Worker must be deployed from a branch that has the `/packages` route.**
  Deploying from `main` (or a stale checkout) ships a Worker without the route,
  and every package URL 404s. Tell-tale: the 404 body is `"Not found\n"` (the
  generic layer-404) instead of `"Not found: packages/<id>/<version>.iso\n"`.
  Deploy with `cd infra/preview-worker && bunx wrangler deploy`.
- The Worker deploy is **separate** from the app deploy — merging to `main`
  publishes the site to gh-pages but does NOT deploy the Worker. The Worker is
  a strict superset of `main`'s (adds the `/packages` route only), so PR
  previews are unaffected while it's ahead.

## Testing

- **`bun test`** — pure leaf logic: registry shape, `verify`, `downloadStream`,
  and the `installCore` state machine with injected fakes (fresh / cache-hit /
  update-keep / update-download / mismatch-cancel). `install.js` must stay
  importable headless — `ensureDisc` dynamic-imports the VFS/iso-mount/registry
  deps so the module loads clean.
- **Playwright** — `scripts/e2e/disc-install.mjs` drives `installCore` against a
  **same-origin fixture** (`test-fixtures/sample-disc.iso`) with real VFS +
  mount + a fake UI: install → read → re-insert (no re-fetch) → eject → uninstall.
  `scripts/e2e/disc-wizard-shot.mjs` walks the real wizard UI and screenshots
  Welcome/progress/Finish.
- **CI never hits the live Worker** (it uses the same-origin/intercepted
  fixture), so green CI does NOT prove the production URL works — that requires
  the manual upload + Worker deploy above, verified with `curl -I`.

## Scope notes

The mechanism ships with a **sample disc** package as the proof. Real
migrations (Omnia's corpus, heavy game/engine wasm) are separate PRs that each
add a build script + registry entry + the `ensureDisc` call. "Setup" appears in
the Start menu (Tools); launched directly (not via `ensureDisc`) it shows a
benign idle state — a systemic "hidden app" menu filter is a possible follow-up.
