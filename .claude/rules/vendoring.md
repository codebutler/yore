---
paths:
  - "vendor/**"
  - "fonts/**"
  - "css/fonts.css"
---

# Vendoring — how third-party code gets into the repo

(The always-on principle — zero runtime CDN/remote fetches, vendor everything — lives in CLAUDE.md § Vendored third-party code. This file is the mechanics.)

- **Vendor by kind:**
  - **npm ES module** → bun-bundle it (`entry.mjs` + `build.json`, below) → import `vendor/<name>/<name>.mjs`.
  - **UMD/global script** → copy the build to `vendor/<name>/` + `<script src="vendor/<name>/…">` (e.g. `vendor/matter/`, `vendor/tonejs-midi/`), or a worklet/Emscripten asset loaded by URL (`vendor/js-synthesizer/`).
  - **Web fonts** → mirror the woff2 + `@font-face` into `fonts/` + `css/fonts.css` (relative `src:` URLs); link `css/fonts.css`. Never `@import`/`<link>` Google Fonts.
  - **wasm + sidecar assets** (model/data files fetched at runtime, e.g. MediaPipe) → copy the whole asset set into `vendor/<name>/` and point the library's `locateFile`/base URL at it (`vendor/mediapipe-selfie/`).
  - Always add a `SOURCE.md` (provenance + refresh steps) + the upstream `LICENSE`.
  - **Guard:** `grep -rnE "https?://[^\"')[:space:]]*(unpkg|jsdelivr|esm\.(run|sh)|cdnjs|googleapis|gstatic|cdn\.)" --include=*.js --include=*.html --include=*.css js index.html css` must come back empty (excludes `vendor/`, `node_modules/`). Run it after any dependency change.
- `vendor/<name>/` holds checked-in third-party artifacts. Each has a `SOURCE.md` documenting provenance. **Don't hand-edit files under `vendor/<name>/` — re-run the build.** Hand-edits are silently clobbered on the next re-vendor.
- **Two build patterns:**
  - **Bun-orchestrated bundles** (`tanstack-table/`, `trystero/`, `web-llm/`) — each ships an `entry.mjs` (re-export surface) + `build.json` (`{ packages, expects, tsNoCheck? }`); shared deps live in `vendor/package.json`. Running `vendor/build.sh` does one `bun install` and then `bun build` per subvendor, producing a self-contained `<name>.mjs` plus regenerated `SOURCE.md`/`LICENSE`. Add a new bundled subvendor by creating those two files + adding the npm dep to `vendor/package.json`. App code imports the bundled `<name>.mjs`, never the unbundled tree (which doesn't exist anymore).
  - **Self-contained Emscripten WASM builds** (`doom/build.sh`, `wren/build.sh`). Don't fit the bundler model; the orchestrator skips anything without a `build.json`. The committed `.wasm`/`.mjs` artifacts run as-is — you only need the toolchain to *rebuild*. **Rebuilding needs Emscripten (`emcc` on PATH, or `$EMSDK` set so the script can source `emsdk_env.sh`), which is NOT installed in the default dev container / cloud sessions.** Install it first, then build, e.g.: `git clone https://github.com/emscripten-core/emsdk && cd emsdk && ./emsdk install latest && ./emsdk activate latest` then `EMSDK=$PWD bash ../pc/vendor/wren/build.sh` (the script auto-sources `$EMSDK/emsdk_env.sh`). The emsdk install is large and won't persist across containers — reinstall per session. The editable source is the C shim (`wren/wren_host.c` — the foreign-function bridge to `js/wren/index.js`; `doom/` similarly): edit it, then rebuild; **never hand-edit `wren.mjs`/`wren.wasm`**. (`img/clipart/` is a hand-curated SVG bundle for the Write picker — lives under `img/` alongside `img/icons/`, not in `vendor/`.)
  - **linux-wasm kernel/userspace** (`vendor/linux-wasm/` — the Linux app's `vmlinux.wasm` + `initramfs.cpio.gz` + the in-guest Nix/clang toolchain; full spec in its `SOURCE.md`, status in `docs/linux.md`). Artifacts run as-is; **they are built by the separate [`nix-wasm`](https://github.com/codebutler/nix-wasm) repo** (Nix derivations — no in-tree build harness anymore) and copied here. To regenerate one, build the matching `nix build .#…` target there and re-vendor (see `SOURCE.md`). Verify guest changes with `scripts/linux-demo/smoke.mjs` (boots ONCE, asserts mount+read+write+ls — the cheap default loop), `probe.mjs` for interactive bisection, and `DEBUG=1` for browser-console/wasm-trap capture (kernel-mode traps name the faulting function only in the page console).
- **Behavioral patches to upstream packages**: use `bun patch <pkg>` to open a working copy, edit, then `bun patch --commit <pkg>` to write `patches/<pkg>+<ver>.patch` and add `patchedDependencies` to `vendor/package.json`. Patches auto-apply on every `bun install` so `vendor/build.sh` picks them up on the next run. **Do NOT** post-process the bundled `.mjs` with `sed` — that loses on re-vendor.
- Trystero (`@trystero-p2p/nostr` — nostr-relay signaling only) is vendored at `vendor/trystero/trystero.mjs` and imported **statically** by `js/network/index.js`. Do not reintroduce CDN imports (`esm.sh`, `jsdelivr`) for it — that path was deliberately removed. The torrent-tracker strategy was dropped in the bun migration; if you need to re-add it, add `@trystero-p2p/torrent` to `vendor/package.json`, extend `trystero/entry.mjs`, and use `bun patch` for any tracker allow/denylist edits.
