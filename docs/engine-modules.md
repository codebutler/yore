# Engine module loading

Worker hosts import their engine factories as ES modules. A factory defines
the runtime at import time and starts it only after the host has installed
its canvas, filesystem, audio, and network capabilities. Hosts do not fetch
JavaScript source, evaluate it, or use `importScripts` in module workers.

`scripts/vendor-engine-modules.mjs` reproduces module entrypoints from the
checked-in, pinned classic distributions. Each engine's build script runs it
after its existing glue patches; run `bun scripts/vendor-engine-modules.mjs`
to regenerate all adapters without recompiling unchanged WASM. ScummVM and
ClassiCube builds also request Emscripten ES6 output directly. The adapter
accepts both their existing classic artifacts and rebuilt ES6 artifacts.

Browser-targeted glue uses lexical environment bindings so Bun's Node-shaped
`process` does not select a different filesystem implementation. v86's
factory accepts XMLHttpRequest explicitly: its asset-loader choice must run
after the worker host can provide that capability. ClassiCube's legacy
interop IDB constants have explicit declarations for strict module execution.

EmulatorJS cores are unpacked at vendoring time with `7z`. The five legacy
cores live under `vendor/emulatorjs/cores/`, with module factories, matching
WASM, metadata, and licenses. Retro imports a fixed factory map and fetches
only binary data; no archive can supply executable source at runtime.

Gecko's generic module support is maintained in
[codebutler/firefox-wasm](https://github.com/codebutler/firefox-wasm/pull/31).
`vendor/gecko/build.mjs` pins the wrapper commit and a checksum-verified
engine release, recovers its original link inputs, runs the maintained
module converter, and bundles the wrapper. The site ships the module glue. Surf installs the
matching compressed WASM and engine data on first use through the Gecko
Engine package. The registry pins the disc alongside the glue. Older desktop
versions continue to use their original Gecko release channel.
Pthread startup begins the factory and replays early messages to its
synchronously installed handler, preserving the classic bootstrap's ordering.

CanvasKit exports an importable initializer as well. Painter worker programs
receive their runtime through a neutral service contract; the platform worker
entrypoint binds the renderer implementation before importing the program.
This keeps rendering vendors outside the semantic GUI import graph.

The one classic-worker exception is `sdk/platform/vendors/doom-pthread.ts`:
DOOM's existing generated pthread runtime still expects a classic worker in
browsers. The service worker strips its TypeScript types; it contains no
runtime module imports or exports. Its owning host imports `doom.mjs`; native
pthreads retain the engine's worker_threads bootstrap. No module-worker host evaluates glue.

The engine module regression runs in a Bun worker with the Function
constructor disabled, imports every factory, draws real CanvasKit pixels,
and initializes the v86 WASM runtime. Browser verification can run the same
`engine-modules.worker.fixture.ts` through `createModuleWorker`.
