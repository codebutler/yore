# Gecko engine modules

- Maintained embedding source: https://github.com/codebutler/firefox-wasm
- Wrapper commit: `ef955ecc2affb8e4980644be0c396115d3eda134`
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
