# Gecko engine modules

- Maintained embedding source: https://github.com/codebutler/firefox-wasm
- Wrapper commit: `a92d38272f8fa15700c388c94f2420bf66e835ef`
- Module support: https://github.com/codebutler/firefox-wasm/pull/31
- Prebuilt engine release: `surf-gecko-candidate-dd9faf4`
- Release wrapper/engine source identity: `dd9faf40ca228b2c8bb13cc8a9250cf881e51283`
  / `f08e4aa189eb02015568aea1085dab77a187c330`
- Compiler: Emscripten 6.0.1, optimized release build.
- Archive SHA-256: `bfb5e0407dd7f83dc4bc40180399c15694a4858e545f10b17f8df63b80888b24`
- License: Mozilla Public License 2.0 (`LICENSE`). The wrapper bundle also
  includes zstddec (MIT/BSD-3-Clause) and wisp-js (AGPL-3.0); their full
  licenses are in `LICENSE.zstddec` and `LICENSE.wisp-js`.

Run `bun vendor/gecko/build.mjs` to reproduce these files. It checks out the
pinned maintained source, verifies the release archive, recovers its linked
engine JS and compressed data, and runs the fork's module converter. Bun
installs the wrapper's pinned workspace dependencies before bundling. The
matching WASM and data are copied without modification; `manifest.json`
records artifact hashes. Optional arguments are an existing wrapper checkout
and a cached release archive.

`gecko.mjs` statically includes the wrapper and factory. `gecko-engine.mjs`
exports the same factory for pthread bootstraps, with an explicit
`startPthread()` function. Engine data stays in `gecko.data.zst` rather than a
base64 JavaScript literal. `gecko.wasm.zst` and the data load only when Gecko
starts. They are local vendored assets, paired with their glue; the desktop
no longer evaluates code from an installed disc.

The generic changes belong in the maintained fork. Do not patch these
artifacts or change its original upstream repositories. See
[engine module loading](../../docs/engine-modules.md).
