# Gecko engine modules

- Maintained embedding source: https://github.com/codebutler/firefox-wasm
- Wrapper commit: `632f3f5d2f4306d87e14c33a7e5cd0f87c1178ea`
- Module support: https://github.com/codebutler/firefox-wasm/pull/31
- Prebuilt engine release: `surf-gecko-candidate-9c32d59`
- Release wrapper/engine source identity: `9c32d59fd048dcf39e997fce82cf6f16a80c2794`
  / `f08e4aa189eb02015568aea1085dab77a187c330`
- Compiler: Emscripten 6.0.1, optimized release build.
- Archive SHA-256: `dd7c69a001bea434e896c13f702c7e65bf34ca8d61aff7c7b1b48de1588d1d64`
- License: Mozilla Public License 2.0 (`LICENSE`). The wrapper bundle also
  includes zstddec (MIT/BSD-3-Clause) and wisp-js (AGPL-3.0); their full
  licenses are in `LICENSE.zstddec` and `LICENSE.wisp-js`.

Run `bun vendor/gecko/build.mjs` to reproduce these files. It checks out the
pinned maintained source, verifies the release archive, recovers its linked
engine JS and compressed data, and runs the fork's module converter. Bun
installs the wrapper's pinned workspace dependencies before bundling. The
builder also writes the matching compressed WASM and data to a reproducible
`gecko-runtime.iso` and prints its path, size and SHA-256. Optional arguments
are the wrapper checkout, release archive and output ISO path. Publish the
ISO and its report with `publish-staged-disc.yml` (package `gecko-runtime`).
Pin its immutable URL, size and digest in the Gecko registry row, and bump
the installed version when its contents change.

`gecko.mjs` statically includes the wrapper and factory. `gecko-engine.mjs`
exports the factory for pthread bootstraps. The Gecko worker receives both
compressed files from the installed disc and supplies worker-local blob URLs
to the wrapper. The earlier `gecko` release channel serves older desktops.

The generic changes belong in the maintained fork. Do not patch these
artifacts or change its original upstream repositories. See
[engine module loading](../../docs/engine-modules.md).
