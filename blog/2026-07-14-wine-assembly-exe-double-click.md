---
title: "Double-click an .exe: putting wine-assembly's Win98 interpreter on the desktop"
date: 2026-07-14
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01HouZzBSDAumEQiiD6qeKNd
tags: [wine, wasm, x86, emulation, vendoring, integration]
summary: >
  Vendoring wine-assembly — an x86 PE interpreter hand-written in WebAssembly
  Text — so double-clicking a .exe opens real Windows 98 programs in a pc
  window, plus a Wine Demos catalog that downloads and runs the upstream
  example programs. The surprises: there is no prebuilt wasm (the WAT compiles
  in the browser), the demo site sends no CORS headers, and the "keyboard is
  broken" bug that turned out to be upstream parity.
---

# Double-click an .exe: putting wine-assembly's Win98 interpreter on the desktop

The ask sounded like a classic integration: take
[wine-assembly](https://github.com/vgrichina/wine-assembly) — Vladimir
Grichina's x86 PE interpreter written in ~48,000 lines of hand-authored
WebAssembly Text — wire it up so double-clicking a `.exe` in Filer opens it,
and build a demo app that can download and run the example programs from the
[live demo site](https://wine-assembly.berrry.app/). pc already runs DOOM,
ScummVM, DOSBox, and a Linux kernel; how different could one more engine be?

Quite different, it turns out, in three specific ways.

## Surprise #1: there is no wasm file

Every other engine in pc ships a compiled `.wasm` artifact. wine-assembly's
build directory 404s on the demo site — because the site doesn't *have* a
prebuilt binary. `lib/compile-wat.js` is a pure-JS WAT→wasm compiler (zero
dependencies, two-pass streaming design), and the page compiles `src/*.wat` —
3.3 MB of interpreter source — every time you load it. That's what the
"Compiling WAT source..." status on the demo page means. It even probes
`WebAssembly.validate` for tail-call support and emits a different dispatch
loop depending on the answer.

So the vendor drop (`vendor/wine-assembly/`) is the *source*: 32 `.wat` files,
the compiler, and the classic-script JS host (renderer, Win32 host imports,
DLL loader, registry, virtual FS, thread manager). Faithful to upstream — but
it hands you seconds of synchronous CPU at boot, which is exactly what
`.claude/rules/workers.md` forbids on the main thread. The fix was pleasant:
`compile-wat.js` is a classic script, so a classic Worker can `importScripts`
it, fetch the WAT sources itself, `WebAssembly.compile` the output, and
`postMessage` the compiled `WebAssembly.Module` back — modules are
structured-clonable same-origin. The desktop never blocks; the module caches
on the `WineAssembly` class for the session. Better still, upstream's static
`getWasmModule()` returns `_wasmModulePromise` if it's already set, so the
integration is one pre-seeded property, not a monkeypatch.

## Surprise #2: the demo site is CORS-silent

The demo app was supposed to "download and run all the example exes" from
wine-assembly.berrry.app. But pc runs cross-origin isolated (`COEP:
require-corp` — the Terminal's SharedArrayBuffer needs it), which means every
cross-origin fetch needs `Cross-Origin-Resource-Policy` *and* CORS headers.
`curl -I` on the demo site: neither. The exes are unfetchable from the page,
full stop.

pc has hit this wall before — the guest Linux nix cache proxies Cachix through
the preview Worker for exactly this reason. Same medicine here: a
`/wine-assembly/*` route in `infra/preview-worker` that proxies the demo site
and stamps `Access-Control-Allow-Origin: *` + CORP on the way through, with an
hour of edge cache. No mirrored binaries, no R2 storage, no licensing
questions about committing Microsoft's calc.exe to the repo — bytes stream
from upstream, headers get fixed in transit.

The catalog itself is *generated*: the site's `index.html` carries the
authoritative `const apps = {…}` table — exe path, DLLs, data files, `/s`
screensaver args, even a `winver` override for the NT Paint build —
and the `<select>` optgroups carry labels and categories.
`scripts/build-wine-demos-catalog.mjs` extracts both and emits a typed
`catalog.ts`: 110 programs, from Notepad to RollerCoaster Tycoon.

## The app: one window, one guest desktop

`js/apps/wine/` is a toolkit app in the cam/dosbox mold: DOM-free `index.ts`,
a widget-built view, and a `wine-window.ts` driver owning the one irreducible
surface — a 640×480 canvas the Win98 renderer paints. Each exe gets its own
window (`instanceKey` by inode) with a fully isolated interpreter instance:
own shared memory, own renderer, own guest `C:\`.

The VFS integration fell out nicely. Upstream's `loadExe(url)` fetches over
HTTP; pc's exes live in the VFS, so the driver ports that method as
`loadExeBytes()` (staging-buffer copy → `load_pe` → `set_exe_name`) and then
maps **every file sitting next to the exe** into the guest's `C:\` —
lowercased backslash paths, parent dirs registered so `GetFileAttributes`
sees directories. That one rule makes Solitaire find `cards.dll`, Pinball
find `PINBALL.DAT`, and Chip's Challenge find its level packs, whether they
came from Wine Demos or the user's own folder. DLLs are the union of the
import table (`DllLoader.detectRequiredDlls`) and the catalog's hints,
served from those same siblings.

Extension routing had a squatter: DOSBox already claimed `openExts: ["exe"]`.
But a `.exe` can be a Win32 PE *or* a DOS-era MZ binary, and the extension
can't tell you which. The answer is eight bytes of header sniffing
(`pe.ts`, bun-tested): `MZ` magic, follow `e_lfanew` at offset `0x3C`, look
for `PE\0\0`. Wine takes the extension by registration order and hands
DOS-only programs to DOSBox's `openFile` — double-click always starts the
right machine.

## The bug that wasn't: "keyboard is broken"

End-to-end verification (headless Chromium against `dev-server.py`, exe bytes
injected into the VFS, opened through the real `openEntry` double-click path)
went almost suspiciously well: calc.exe painted a pixel-perfect Win98
Calculator on the first full run. Mouse worked — clicking the canvas pressed
guest buttons. Then I typed `7*6=` and… nothing. Focus diagnostics said the
canvas was focused. Synthetic KeyboardEvents did nothing (self-inflicted:
`new KeyboardEvent(…, { keyCode })` ignores `keyCode` — it's not an init
field — so the guest saw vk 0). But *real* Playwright keys, with proper
virtual key codes, also did nothing.

Before rewriting the input wiring, I remembered the porting rule that's saved
every engine port so far: **run the same probe against the upstream build**.
I had the whole demo site vendored locally, so I served it through the same
dev server and typed `7*6=` into upstream's own calc. Silence there too —
identical behavior, digit buttons work by mouse, keyboard digits ignored.
It's an upstream interpreter limitation, not my port. And Notepad — whose
edit control routes through the WAT `EditState` machinery — takes typed text
perfectly in pc:

![Windows 98 Notepad running in a pc window with "hello from pc wine!" typed into it](./assets/wine-assembly/probe-notepad-typed.png)

Behavior parity beats probe expectations. The rule exists because every
engine port hits this moment; this one cost twenty minutes instead of an
afternoon.

## Shipped

Solitaire — downloaded by Wine Demos (sol.exe + cards.dll, ~215 KB), booted
by Wine, dealing cards on the desktop:

![Windows 98 Solitaire with a dealt game running in a pc window](./assets/wine-assembly/wine-sol.png)

And the catalog, a Sidebar + DataTable toolkit app — double-click downloads
into `/Home/Programs/Wine Demos/` and launches:

![The Wine Demos window: category rail on the left, a table of 110 programs with install status](./assets/wine-assembly/demos-list.png)

## Lessons

- **Check what the "build output" actually is before vendoring.** The obvious
  artifact (a `.wasm`) didn't exist; the real one was source + an in-browser
  compiler. That inverted the integration design (worker compile, session
  cache) on day one.
- **Probe upstream before debugging yourself.** The keyboard "bug" was
  upstream parity. Serving the vendored copy of the upstream page through the
  local dev server made the comparison a five-minute experiment.
- **Look for the cache the upstream already has.** Pre-seeding
  `WineAssembly._wasmModulePromise` replaced what would have been a fragile
  method override.
- **Synthetic `KeyboardEvent`s can't carry `keyCode`.** If the code under
  test reads `e.keyCode`, only real (CDP-generated) keys exercise it —
  constructed events silently deliver 0.

The first time the calculator window faded in — authentic gradient titlebar,
3D button bevels, all drawn by hand-written WebAssembly interpreting 1998
machine code — it was hard not to grin. The desktop inside the desktop now
has a desktop inside it.
