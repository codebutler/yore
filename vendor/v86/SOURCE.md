# v86 (vendored)

x86 PC emulator in WebAssembly/JavaScript. Used by the Machines app
(`js/apps/machines/`) to run OS images in the browser.

- Upstream: https://github.com/copy/v86
- Artifacts: prebuilt from the `latest` GitHub release (engine) + `master` branch `bios/` (BIOS blobs); fetched 2026-06-21
- License: BSD-2-Clause (`LICENSE` — see upstream)

## What's vendored

- `libv86.js` — the v86 JavaScript engine (prebuilt from the `latest` GitHub release:
  `https://github.com/copy/v86/releases/download/latest/libv86.js`)
- `v86.wasm` — the v86 WebAssembly binary (same release:
  `https://github.com/copy/v86/releases/download/latest/v86.wasm`)
- `bios/seabios.bin` — SeaBIOS x86 BIOS blob (from `master` branch:
  `https://raw.githubusercontent.com/copy/v86/master/bios/seabios.bin`)
- `bios/vgabios.bin` — VGA BIOS blob (from `master` branch:
  `https://raw.githubusercontent.com/copy/v86/master/bios/vgabios.bin`)

These are **prebuilt artifacts** — do not hand-edit them. To update, re-download
from the URLs above.

OS images are NOT vendored — they are fetched at boot from the v86 author's
image repo (`copy/images`) via `raw.githubusercontent.com`, which sends
`access-control-allow-origin: *` + `cross-origin-resource-policy: cross-origin`
(COEP-safe). This is the documented remote-content exception, modeled on
`js/apps/wasm4/`.

## Refresh

```bash
curl -L -o vendor/v86/libv86.js  https://github.com/copy/v86/releases/download/latest/libv86.js
curl -L -o vendor/v86/v86.wasm   https://github.com/copy/v86/releases/download/latest/v86.wasm
curl -L -o vendor/v86/bios/seabios.bin https://raw.githubusercontent.com/copy/v86/master/bios/seabios.bin
curl -L -o vendor/v86/bios/vgabios.bin https://raw.githubusercontent.com/copy/v86/master/bios/vgabios.bin
```
