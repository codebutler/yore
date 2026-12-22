---
paths:
  - "vendor/**"
  - "fonts/**"
  - "css/fonts.css"
---

# Vendoring — how third-party code gets into the repo

(The always-on principle — zero runtime CDN/remote fetches, vendor everything — lives in CLAUDE.md § Vendored third-party code. This file is the mechanics.)

**Ghostty is an explicit exception to the npm bundle workflow below.** Build
`vendor/ghostty/` from the true `ghostty-org/ghostty` engine through the pinned
`codebutler/ghostty` and `codebutler/ghostty-web` source forks. Do not install or
bump the `ghostty-web` npm package, restore `vendor/ghostty/build.json`, copy an
npm WASM/bundle, or apply npm dist patches. `vendor/ghostty/build.sh` is its build
entry point; `vendor/build.sh` deliberately skips it. The complete engine-first
update procedure is in [vendor/ghostty/README.md](../../vendor/ghostty/README.md).

- **Vendor by kind:**
  - **npm ES module** → bun-bundle it (`entry.mjs` + `build.json`, below) → import `vendor/<name>/<name>.mjs`.
  - **UMD/global script** → copy the build to `vendor/<name>/` and load it with the runtime-bundle seam (`vendor/tonejs-midi/`), or a worklet/Emscripten asset loaded by URL (`vendor/js-synthesizer/`). A global from an `index.html` `<script>` exists only in the browser (the native desktop has no page), so prefer bundling the package as an ES module whenever it can be bundled — `vendor/matter/` moved to a bundle for this.
  - **Web fonts** → mirror the woff2 + `@font-face` into `fonts/` + `css/fonts.css` (relative `src:` URLs); link `css/fonts.css`. Never `@import`/`<link>` Google Fonts.
  - **wasm + sidecar assets** (model/data files fetched at runtime, e.g. MediaPipe) → copy the whole asset set into `vendor/<name>/` and point the library's `locateFile`/base URL at it (`vendor/mediapipe-selfie/`).
  - Always add a `SOURCE.md` (provenance + refresh steps) + the upstream `LICENSE`.
  - **Guard:** `grep -rnE "https?://[^\"')[:space:]]*(unpkg|jsdelivr|esm\.(run|sh)|cdnjs|googleapis|gstatic|cdn\.)" --include=*.js --include=*.html --include=*.css js index.html css` must come back empty (excludes `vendor/`, `node_modules/`). Run it after any dependency change.
- `vendor/<name>/` holds checked-in third-party artifacts. Each has a `SOURCE.md` documenting provenance. **Don't hand-edit files under `vendor/<name>/` — re-run the build.** Hand-edits are silently clobbered on the next re-vendor.
- **Two build patterns:**
  - **Bun-orchestrated bundles** (`tanstack-table/`, `trystero/`, `web-llm/`) — each ships an `entry.mjs` (re-export surface) + `build.json` (`{ packages, expects, tsNoCheck? }`); shared deps live in `vendor/package.json`. Running `vendor/build.sh` does one `bun install` and then `bun build` per subvendor, producing a self-contained `<name>.mjs` plus regenerated `SOURCE.md`/`LICENSE`. Add a new bundled subvendor by creating those two files + adding the npm dep to `vendor/package.json`. App code imports the bundled `<name>.mjs`, never the unbundled tree (which doesn't exist anymore).
  - **Self-contained Emscripten WASM builds** (`doom/build.sh`, `wren/build.sh`). Don't fit the bundler model; the orchestrator skips anything without a `build.json`. The committed `.wasm` (and DOOM's `.mjs`) artifacts run as-is — you only need the toolchain to *rebuild*. **Rebuilding needs Emscripten (`emcc` on PATH, or `$EMSDK` set so the script can source `emsdk_env.sh`), which is NOT installed in the default dev container / cloud sessions.** Install it first, then build, e.g.: `git clone https://github.com/emscripten-core/emsdk && cd emsdk && ./emsdk install latest && ./emsdk activate latest` then `EMSDK=$PWD bash ../pc/vendor/wren/build.sh` (the script auto-sources `$EMSDK/emsdk_env.sh`). The emsdk install is large and won't persist across containers — reinstall per session. The editable source is the C shim (`wren/wren_host.c` — the foreign-function bridge to `sdk/wren/index.ts`; `doom/` similarly): edit it, then rebuild; **never hand-edit `wren.wasm`** (Wren has no JS glue: `sdk/wren/wasm.ts` loads it). (`img/clipart/` is a hand-curated SVG bundle for the Write picker — lives under `img/` alongside `img/icons/`, not in `vendor/`.)
  - **linux-wasm kernel/userspace** (`vendor/linux-wasm/` — the Linux app's `vmlinux.wasm` + `initramfs.cpio.gz` + the in-guest Nix/clang toolchain; full spec in its `SOURCE.md`, status in `docs/linux.md`). Artifacts run as-is; **they are built by the separate [`yorenix`](https://github.com/codebutler/yorenix) repo** (Nix derivations — no in-tree build harness anymore) and copied here. To regenerate one, build the matching `nix build .#…` target there and re-vendor (see `SOURCE.md`). Verify guest changes with the nix-wasm repo's `runtime/node/smoke.mjs` (boots ONCE, asserts mount+read+write+ls — the cheap default loop) and `bun test` in `runtime/` for unit-level 9P/exec coverage.
- **Behavioral patches to upstream packages**: use `bun patch <pkg>` **only when
  the published package ships readable (unminified) source**. Open a working
  copy, edit, then `bun patch --commit <pkg>` to write `patches/<pkg>+<ver>.patch`
  and add `patchedDependencies` to `vendor/package.json`. Patches auto-apply on
  every `bun install` so `vendor/build.sh` picks them up on the next run.
  **Do NOT** bun-patch or hand-edit a **minified** `dist/` blob — the diff is
  unreviewable and silently bitrots on the next upstream bump. If the package
  only publishes minified output, use the source-rebuild path below (clone the
  tagged upstream, patch the TypeScript/JS source, rebuild, vendor the artifact)
  instead. **Do NOT** post-process the bundled `.mjs` with `sed` either — that
  loses on re-vendor.

## Vendor heavy engines, don't disc-package them "for size"

**Committing a large engine wasm (or any lazily-loaded asset) does NOT bloat the base page load — it only grows the repo/clone.** Every vendored engine (`doom`, `scummvm`, `qemu`, …) is fetched by URL on *first use* of its app/profile, never at boot. So "this engine is too big for the base load" is almost always a false premise: the base load doesn't change whether the engine is committed under `vendor/` or fetched from an on-demand disc package. The real cost of committing is git history / clone size, which is cheap and fine for tens of MB — this is not 1999.

So **default to vendoring engines under `vendor/`**, exactly like DOOM/ScummVM/x86_64-QEMU. Reach for the disc-package system (`.claude/rules/disc-packages.md`) only when there's a *genuine* reason the bytes can't live in the repo — e.g. multi-GB content (Omnia's corpus, the Linux guest image), content that's legally/practically un-committable, or an upstream-hosted file set (Butler's LLM models). "It's ~10–50 MB and only some users need it" is NOT such a reason: vendor it. (Worked example: #640 originally shipped the aarch64/riscv64 QEMU engines as channel disc packages "too heavy for base load"; they load lazily by URL either way, so the discs + build script + publish workflow + install-wizard flow were pure overhead and got reverted to plain `vendor/qemu/` files — see `vendor/qemu/SOURCE.md`.)

## A vendored build must not name the machine that built it

`__FILE__`, debug info, a bundler's `__dirname` and its module comments all
bake absolute paths into the output, and the packaged desktops ship them.
`scripts/native/bun-single-file/acceptance.sh` fails on any (#2883).

- **Emscripten:** `export EM_COMPILER_WRAPPER=…/vendor/prefix-map-clang.sh` and
  `PREFIX_MAPS="<dir>=<name> …"` (the script's comment). `EMCC_CFLAGS` is not
  enough: Emscripten drops it for its own libraries and ports. Use a cache that
  was built through the wrapper.
- **Other clang builds:** `-ffile-prefix-map=<dir>=<name>`.
- **Bundles:** `vendor/build.sh` defines `__dirname`/`__filename`; run any other
  bundler from inside the source tree, with relative entry paths.

To change only the paths, rebuild at the same commit with the same toolchain
version, then compare against the committed file section by section: imports,
exports and function count must match. An import that appears or disappears
means the old build had something its script does not say (Executor's SDL was
patched only in the cache it was built from).

## Exception: deps we fork ourselves → fix it in THE FORK

Some vendored deps have an Eric-owned fork upstream of pc. For those, a generic
fix goes **into the fork**, not into pc's `patches/`:

- **`vendor/berrry-wine/`** → https://github.com/codebutler/berrry-wine.
  `fetch.sh` clones it. Push generic emulator fixes straight to the fork's
  `main` (no PRs on the fork); keep a pc patch only for integration a standalone
  build couldn't want. **Never contact the original upstream repo or author**;
  the one exception, read-only downloads from the berrry.wine asset host for
  the Wine catalog, is in `.claude/rules/wine.md`. Fork-first ordering: land the fix in the fork, *then* re-vendor —
  the reverse strands generic work in pc. Full rule: `.claude/rules/wine.md`.
- **`vendor/executor/`** → https://github.com/codebutler/executor.
  `build.sh` clones it. Generic Toolbox / emulator / wasm-submodule fixes go
  **into the fork** (PR on the fork, then bump `EXECUTOR_REF` + rebuild wasm).
  pc's `vendor/executor/patches/` stays empty — even wasm submodule glue lives
  in the fork (`patches/wasm/` + `scripts/apply-wasm-patches.sh`). **No
  app-specific hacks.** Full rule: `.claude/rules/executor.md`.
- **`vendor/tcpip/`** → https://github.com/codebutler/tcpip.js.
  Generic lwIP/shim/binding fixes go into the fork. `build-js.sh` and
  `build-wasm.sh` pin the same exact fork commit; pc keeps no local tcpip.js
  patch stack and never post-processes its generated bundle. The original
  project is read-only provenance and must never be contacted.
- **`vendor/ghostty/`** → https://github.com/codebutler/ghostty (native engine)
  and https://github.com/codebutler/ghostty-web (generic browser bridge).
  First compare the engine against `ghostty-org/ghostty` main; bridge releases
  do not establish engine freshness. Publish source commits to the codebutler
  forks, update the bridge's engine submodule, then update all three pins in
  pc's `vendor/ghostty/build.sh` and rebuild. Keep generic API/rendering fixes in
  the forks; pc owns export selection, bundle flags, and desktop integration.
  `SOURCE.md` is generated; edit its template in `build.sh`. The maintained
  `README.md` documents updating, toolchain changes, and validation.
- **`vendor/linux-wasm/`** → built by the `nix-wasm` repo (see its `SOURCE.md`).
- **`vendor/qemu/`** → https://github.com/codebutler/qemu-wasm (forked from
  `ktock/qemu-wasm`). Generic wasm32 TCG / JIT / engine fixes go into the fork
  first, then bump `QEMU_COMMIT` in `vendor/qemu/build-engine.sh` and rebuild
  all three targets (`x86_64`, `aarch64`, `riscv64`). Keep pc-specific display,
  audio, chardev, net, and vsock integration patches (`wasm-display.patch`,
  `wasm-audio.patch`) under `vendor/qemu/`. Never contact upstream repos or
  authors.
- **`vendor/aftertalk/`** → Eric's AfterTalk repo (`codebutler/ClassicShare`,
  private until it is renamed `codebutler/AfterTalk` and published, so the
  build is local-only for now). `build.sh` pins `AFTERTALK_REPO` +
  `AFTERTALK_REF` and runs the repo's own `Embed/build.sh` (swift.org Swift
  6.4.2 + its wasm SDK, `wasm-opt -Oz`, the two-station proof); it copies one
  artifact, `aftertalk.wasm`, a WASI reactor with no JavaScript glue
  (`sdk/system/appletalk/internal/wasm.ts` loads it). Engine fixes go to that
  repo first, then bump the ref and rebuild; no `patches/`. Full rule:
  `.claude/rules/appletalk.md`.

## Upstream bug in a vendored dependency → FIX IT IN OUR REPO (don't file/track upstream)

When a vendored third-party package has a bug, the default is to **fix it in our
tree**, not to open an upstream ticket and wait (Eric's standing call). Vendor a
corrected build; don't leave a "workaround + upstream tracker" as the end state.

- **Text/JS fix on readable published source → `bun patch`** (the mechanism
  above). First choice only when you can read and review the patched file.
- **Text/JS fix but the package only ships minified dist → source-rebuild,
  not `bun patch`.** Clone the tagged upstream, patch the TypeScript/JS
  source, rebuild, commit the rebuilt artifact (plus the readable `.patch`
  and a `build-*.sh`). `vendor/build.sh` must apply the rebuilt source before
  bundling so a plain re-vendor doesn't silently drop the fix. If an Eric-owned
  fork exists, use the fork path above instead of creating this patch stack.
- **The bug is in compiled wasm (or any binary the package ships) → `bun patch`
  CANNOT do it.** bun's patch format does not encode binary files — a committed
  binary patch silently reinstalls the *pristine* file (verified against
  `tcpip.wasm`: even a `git diff --binary`-format patch extracts byte-identical
  to upstream). And there's usually no JS lever (the binding just calls the wasm
  export; the buggy C internals — e.g. an lwIP `sys_untimeout` — aren't reachable
  from JS). So:
  - **Rebuild the wasm from source with the fix and commit it as the vendored
    artifact**, following the `vendor/doom` / `vendor/wren` self-built-wasm
    pattern: committed `.wasm`, a `build-*.sh` that clones the pinned upstream +
    applies our source patch(es), the patch files under the subvendor dir, and a
    `*-PATCH.md` documenting root cause + rebuild + why-not-bun-patch. The build
    toolchain (wasi-sdk / emscripten) is NOT in the default container — install
    per session (`apt-get install clang lld llvm wasi-libc libclang-rt-18-dev-wasm32`
    for wasm32-wasi; emsdk for emscripten).
  - **Stop `vendor/build.sh` from clobbering it.** If the subvendor's `build.json`
    `copy`s the artifact out of `node_modules`, REMOVE that copy entry (the
    pristine file would overwrite your fix on the next re-vendor) and leave a
    `$comment` pointing at the `*-PATCH.md`. On a version bump the `.mjs`
    regenerates but the wasm does not — the PATCH.md must say "re-run build-*.sh".
  - Prove the fix with the package's real regression test against the rebuilt
    artifact, not just a unit stub. If an Eric-owned fork exists, source and pin
    the fix there instead of keeping a local patch stack.
- Trystero (`@trystero-p2p/nostr` — nostr-relay signaling only) is vendored at `vendor/trystero/trystero.mjs` and imported **statically** by `sdk/system/yorenet.ts`. Do not reintroduce CDN imports (`esm.sh`, `jsdelivr`) for it — that path was deliberately removed. The torrent-tracker strategy was dropped in the bun migration; if you need to re-add it, add `@trystero-p2p/torrent` to `vendor/package.json`, extend `trystero/entry.mjs`, and use `bun patch` for any tracker allow/denylist edits.
