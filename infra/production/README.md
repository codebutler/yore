# Production hosting

On each push to main, `deploy-cloudflare.yml` runs `infra/production/prepare.py` to stage tracked web-runtime and public site/blog files and uploads them as a version of the `yore-computer` Worker. Matching files use Workers Static Assets (capped at 20,000 files per Worker version on Workers Free; `prepare.py` fails fast if staging would exceed that limit). Files above the 25 MiB limit go into `pc-previews` under `production/blobs/<sha256>`. The Worker version contains the matching path-to-hash map. Uploading blobs first keeps the previous version usable during deployment. Retain blobs referenced by versions you may roll back to. Previews continue to resolve `base/` and `pr-*/` independently.

## What `prepare.py` stages

`prepare.py` stages only files needed by the browser runtime, public site pages, and published blog posts:

- **Included**: `index.html`, `boot.js`, `sw.js`, `emoji.html`, `research/emoji.html`, `tracker-check.html`, `README.md`, `apps/`, `blog/`, `data/` (excluding offline Omnia source texts under `data/omnia/`), `documents/`, `fonts/` (including `fonts/Yoremoji.ttf`), `img/` (including `img/icons/yore/yoremoji/emoji-map.json` and Dotto/Pixelarticons/HackerNoon/Noun Project SVGs, excluding individual Yoremoji source SVGs), `music/`, `roms/`, `sdk/`, `shell/` (web `yoreos` root), `soundfonts/`, `vendor/` runtime bundles and license files, `web/`, Help's `docs/wren/` and `DEV_DOCS` pages, and the specific legacy `.screenshots/` and `docs/` files linked from `blog/*.md`.
- **Excluded**: dev/CI tooling (`scripts/`), test fixtures (`test-fixtures/`), unit test and fixture files (`*.test.*`, `*.spec.*`, `*_test.*`, `*.fixture.*`, `__tests__/`, `fixtures/`), retired PR screenshots (`.screenshots/` except the 6 images linked from blog posts), offline research trees (`research/world-census/`, `research/macintalk/`, `research/smb-specs/`), internal specs/plans/gecko reports under `docs/`, compiled macOS/iOS desktop roots (`shell/platforms/macos-app/`, `shell/platforms/ios-app/`, `sdk/platform/native/yore-native/`), the offline Wren bindings generator (`sdk/wren/gen/`), individual Yoremoji source SVGs under `img/icons/yore/yoremoji/*.svg` (compiled into `fonts/Yoremoji.ttf` while keeping `img/icons/yore/yoremoji/emoji-map.json`), and build-only vendor sources/scripts/patches/type declarations (`*.sh`, `*.patch`, `*.c`/`*.h` except `vendor/wren-docs/src/wren_core.c`, `*.d.ts`/`*.d.mts`, `build.json`, `entry.mjs`, `SOURCE.md`, `README.md`, `vendor/patches/`, `vendor/wren-testie/`, etc.).

`infra/production/prepare.test.js` runs in `bun run test` to verify the staged count stays below the 20,000-file Cloudflare cap and that runtime, Help, Credits, and blog references remain intact.

The workflow reuses the preview deployment secrets and initially serves only the workers.dev hostname printed by Wrangler. It can run on the existing Workers plan. Static asset requests are free. Large file reads, missing paths, and the separate package service can incur Worker request charges, and R2 charges separately for its operations and storage.

## Cutover

1. Check the workers.dev deployment on a cold browser and reload. Verify service worker control, cross-origin isolation, and the desktop. Check a byte range on the classic Mac disk image. Check the upgrade path in a browser with an existing desktop when switching the apex.
2. Activate the yore.computer zone in the Worker account. Before changing registrar nameservers, compare all DNS records with the current provider, including mail and verification records, and coordinate DNSSEC if enabled. Save the previous Pages records for fallback.
3. Set the GitHub Actions repository variable YORE_CLOUDFLARE_DOMAIN to yore.computer and dispatch Deploy Yore to Cloudflare on main. The Cloudflare deployment token needs permission to attach the custom domain in this zone. Resolve conflicting apex records during cutover. Verify the HTTPS apex and its existing browser data.
4. Set YORE_DISABLE_GITHUB_PAGES to true after verification to retire publishing to gh-pages.

For an application rollback, roll back the yore-computer deployment in Cloudflare Workers. For a hosting rollback, clear both repository variables, dispatch the GitHub Pages deployment, remove the Worker custom domain and restore the saved GitHub Pages DNS records.
