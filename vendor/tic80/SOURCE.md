# TIC-80 — vendored source

- Upstream: https://github.com/nesbox/TIC-80 (MIT — see LICENSE)
- Release: v1.1.2837 (official prebuilt browser build, tic80-v1.1-html.zip)
- Artifact URL: https://github.com/nesbox/TIC-80/releases/download/v1.1.2837/tic80-v1.1-html.zip
- Artifact sha256: 66094695859c252a0d8f178afb99336c270d174c483eefbf19ff3c455bfe5750
- Vendored: 2026-06-12 by vendor/tic80/build.sh (re-run to refresh)

tic80.js is classic-script Emscripten glue, tic80.wasm the runtime
(single-threaded — no pthreads/SharedArrayBuffer, COOP/COEP-safe).
Loaded by js/apps/tic80/engine.js via a <script> tag. Never
hand-edit either artifact; bump TIC_VERSION + hash and re-run.

## Bundled cartridges (carts/)

Community games from tic80.com, bundled only when the game's
source repo carries an explicit open-source license:

| Cart | License | Source | Download (pinned by content hash) |
| --- | --- | --- | --- |
| 8_bit_panda.tic | Apache-2.0 | https://github.com/btco/panda | https://tic80.com/cart/b88b74e7a6f923251de764d89d6f3507/8_bit_panda.tic |
| wolf_80.tic | MIT | https://github.com/wojciech-graj/Wolf-80 | https://tic80.com/cart/39bed0f878c8e12546524ea175d67b56/wolf_80.tic |
| grow_quickly.tic | MIT | https://github.com/cxong/GrowQuickly | https://tic80.com/cart/c0d516a377ccdb26ac4b787832da57cb/grow_quickly.tic |
| nibiruman.tic | MIT | https://github.com/tasogare66/nibiruman | https://github.com/tasogare66/nibiruman/raw/dc7ecaa9eaa7c33758d431ce4a4fcada5f238147/tictron.tic |

## Worker ES modules

The worker hosts import the generated ES modules. After the engine's normal
build or refresh, run:

```sh
bun scripts/vendor-engine-modules.mjs tic80
```

The build-time adapter and its loading contract are documented in
[docs/engine-modules.md](../../docs/engine-modules.md). Keep the original
classic artifacts as reproducible inputs; do not edit generated modules.
