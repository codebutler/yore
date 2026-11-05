# EmulatorJS (vendored)

Multi-system libretro frontend compiled to wasm. The Retro app uses its
prebuilt libretro cores and 7z extractor only: each core runs in a worker
session (`sdk/lib/retro.ts`, `sdk/platform/vendors/retro-worker-host.ts`),
which does what EmulatorJS's page would (retroarch.cfg, the save mount, the
ROM, the controls) without its UI.

- Upstream: https://github.com/EmulatorJS/EmulatorJS
- Version: **4.2.3** (tag `v4.2.3`)
- License: GPL-3.0 (`LICENSE`; the wasm cores are the upstream libretro
  cores, each under its own license — see each core's project)

## What's vendored

- `data/loader.js`, `data/emulator.css`, `data/version.json` — straight
  from the release tag.
- `data/src/*.js` — the **unminified** runtime. The player page sets
  `EJS_DEBUG_XX = true` so `loader.js` loads these directly; the
  `emulator.min.js` build artifact (not in the upstream repo) is not
  needed and not vendored.
- `data/compression/` — runtime decompressors (cores ship 7z-packed;
  `extract7z.js` unpacks them in a worker).
- `data/cores/<core>-wasm.data` + `<core>-legacy-wasm.data` — prebuilt
  wasm cores from the EmulatorJS CDN, **pinned to the same version**:
  `https://cdn.emulatorjs.org/4.2.3/data/cores/<name>.data`
  The `-legacy` variants are the no-WebGL2 builds; `emulator.js` picks
  per the core report + GPU support, so both must be present (otherwise
  its built-in CDN failsafe fires — a remote fetch we never want).
  Cores: `fceumm` (NES), `snes9x` (SNES), `gambatte` (GB/GBC),
  `mgba` (GBA), `genesis_plus_gx` (Genesis/Mega Drive, Master System,
  Game Gear).
- `data/cores/reports/<core>.json` — build metadata (same CDN path,
  `cores/reports/`); without it core caching is disabled.

Omitted: `data/localization/` (the player sets `EJS_disableAutoLang =
false` so no localization fetch happens), netplay assets (unused).

## Refresh

1. Pick the new tag, download `https://codeload.github.com/EmulatorJS/EmulatorJS/tar.gz/refs/tags/v<VER>`.
2. Copy `data/{loader.js,emulator.css,version.json}`, `data/src/*.js`,
   and `data/compression/{extract7z.js,extractzip.js,libunrar.js,libunrar.wasm}` over the same paths here.
3. For each core in `data/cores/`: fetch
   `https://cdn.emulatorjs.org/<VER>/data/cores/<core>-wasm.data`,
   `<core>-legacy-wasm.data`, and `reports/<core>.json`.
4. Re-test the Retro app (load one ROM per system) — the loader/core
   ABI must match, so never mix versions.

Do not hand-edit anything under `data/` — re-vendor instead.

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs emulatorjs
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
