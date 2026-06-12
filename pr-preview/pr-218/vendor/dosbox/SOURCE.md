# js-dos / DOSBox (wasm) — provenance

DOSBox compiled to WebAssembly via [js-dos](https://js-dos.com) 6.22.
Powers the DOSBox app (`js/apps/dosbox/`) — boots to a `C:\>` prompt.

- Upstream: https://github.com/caiiiycuk/js-dos (6.22 branch)
- CDN snapshot: https://js-dos.com/6.22/current/
- Fetched: 2026-06-10
- License: GPL-2.0 (DOSBox core + js-dos wrapper). See `LICENSE`.

## Artifacts

| File             | Source URL                                        | Notes |
|------------------|---------------------------------------------------|-------|
| `js-dos.js`      | `6.22/current/js-dos.js`                           | UMD loader, exposes `window.Dos`. |
| `wdosbox.js`     | `6.22/current/wdosbox.js`                          | Emscripten glue. js-dos derives the wasm URL from this via `.replace(".js", ".wasm.js")`. |
| `wdosbox.wasm.js`| `6.22/current/wdosbox.wasm.js`                     | The raw wasm binary (magic bytes `00 61 73 6d`), kept under the `.wasm.js` name js-dos fetches it by. Despite the extension it is **not** JavaScript — it's loaded via XHR as an ArrayBuffer and handed to `WebAssembly`. |

## Reproduce

```sh
cd vendor/dosbox
curl -sSO https://js-dos.com/6.22/current/js-dos.js
curl -sSO https://js-dos.com/6.22/current/wdosbox.js
curl -sSO https://js-dos.com/6.22/current/wdosbox.wasm.js   # raw wasm; js-dos fetches it under this exact name
curl -sS  https://raw.githubusercontent.com/caiiiycuk/js-dos/6.22/LICENSE -o LICENSE
```

## API used by the app

```js
Dos(canvas, { wdosboxUrl: "vendor/dosbox/wdosbox.js" })
  .ready((fs, main) => main([]));   // default conf does `mount c .` + `c:` → boots to C:\>
```

No CDN/runtime remote fetches: the app loads `js-dos.js` from this directory and
js-dos pulls `wdosbox.js` + `wdosbox.wasm` from here too. Single-threaded build —
no SharedArrayBuffer / cross-origin-isolation dependency.
