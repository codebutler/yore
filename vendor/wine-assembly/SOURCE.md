# wine-assembly — x86 PE interpreter in WebAssembly

Runs unmodified Windows 98 (Win32 PE) executables in the browser: an x86
interpreter + Win32 API layer hand-written in WebAssembly Text (WAT), with a
JS host that renders GDI to a canvas and services filesystem / registry /
audio / threading imports.

- Upstream: https://github.com/vgrichina/wine-assembly (MIT)
- Live demo (the artifact source): https://wine-assembly.berrry.app/
- Vendored version: upstream `SOURCE_VERSION = '101'` (see `host.js`),
  fetched 2026-07-14 by `fetch.sh`.

## Layout

- `host.js` — the `WineAssembly` class (global, classic script): compile/boot,
  `loadExe` / `loadDlls` / `loadFiles`, the sliced `run()` loop.
- `lib/*.js` — classic scripts the host depends on (renderer, host imports,
  DLL loader, virtual FS, registry storage, thread manager, WAT compiler,
  icon/DIB/HLP parsers, vendored webaudio-tinysynth).
- `src/*.wat` + `src/api_table.json` — the interpreter source. There is NO
  prebuilt `.wasm`: `lib/compile-wat.js` (a pure-JS WAT→wasm compiler)
  compiles `src/*.wat` at runtime (pc runs it in a Worker — see
  `js/apps/wine/wat-worker.js`). `WAT_FILES` in `compile-wat.js` is the
  authoritative file list.

Upstream's `index.html` page shell (desktop icons, debug toolbar, its own
input wiring) and `lib/recorder.js` (debug session recorder) are NOT vendored
— pc's `js/apps/wine/` owns the window, canvas input, and lifecycle.

## Refresh

Run `bash fetch.sh` (re-downloads every file above from the live demo site).
Then re-check: `host.js`'s `SOURCE_VERSION`, the `WAT_FILES` list in
`lib/compile-wat.js` (fetch.sh reads the live list — a new `.wat` file is
picked up automatically), and the integration points pc relies on
(documented in `js/apps/wine/wine-window.ts`): `WineAssembly.getWasmModule`
(overridden), `apiTable` preload, `loadExe`'s fetch (bytes variant
reimplemented app-side), `_extraArgs` / `set_winver` hooks.

Do not hand-edit files here — re-run `fetch.sh`.
