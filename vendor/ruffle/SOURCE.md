# Ruffle (vendored)

Flash Player emulator (AVM1 + AVM2), compiled to WebAssembly. The Flash app
plays movies in a worker session (`sdk/lib/flash.ts`): the worker host
(`sdk/platform/vendors/ruffle-worker-host.ts`) loads the vanilla core chunk
(`core.ruffle.99037c3e46986c91597b.js`) and its wasm
(`2ff4ebe4b64161970b9a.wasm`) itself and drives `RuffleInstanceBuilder` /
`RuffleHandle` directly, without `ruffle.js`'s custom element and page UI.
`ruffle.js`, the wasm-extensions chunk and its wasm stay vendored as
published; nothing loads them.

- Upstream: https://github.com/ruffle-rs/ruffle (npm package `@ruffle-rs/ruffle`)
- Version: **0.3.0**
- License: dual MIT / Apache-2.0 (`LICENSE_MIT`, `LICENSE_APACHE`)

## What's vendored

Straight copy of the npm package's published files (no build step —
it ships pre-built):

- `ruffle.js` — the loader. A classic (non-module) script; it registers
  `window.RufflePlayer` (the `PublicAPI`) and the `<ruffle-player>` custom
  element. It locates its own chunks/wasm relative to
  `document.currentScript.src` (`new URL(".", e)`), so loading it via a
  `<script src="…/vendor/ruffle/ruffle.js">` tag is enough — no
  `publicPath` config needed as long as the other vendored files stay
  alongside it in this directory.
- `core.ruffle.<hash>.js` × 2 — lazily-loaded webpack chunks (the actual
  AVM1/AVM2 core glue), fetched by `ruffle.js` on first use.
- `<hash>.wasm` × 2 — the two wasm binaries the core chunks load. Ruffle
  runs the wasm module inside a `Worker` (off the main thread — see
  `.claude/rules/workers.md`), so nothing here touches the desktop's own
  main thread.
- `LICENSE_MIT`, `LICENSE_APACHE`, `package.json` (records the exact
  version).

Omitted: `*.js.map` (source maps — not needed at runtime, cut to save
space) and `README.md`.

## Refresh

1. In a scratch dir: `bun add @ruffle-rs/ruffle@<version>`.
2. Copy `ruffle.js`, both `core.ruffle.*.js` chunks, both `*.wasm`
   binaries, `LICENSE_MIT`, `LICENSE_APACHE`, and `package.json` from
   `node_modules/@ruffle-rs/ruffle/` over the same paths here (filenames
   are content-hashed, so old chunk/wasm files should be deleted first —
   `git rm vendor/ruffle/*.js vendor/ruffle/*.wasm` then re-copy).
3. Re-test the Flash app (load a `.swf`) — the loader and its chunks are
   version-locked to each other, so never mix versions.

Do not hand-edit anything here — re-vendor instead.

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs ruffle
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
