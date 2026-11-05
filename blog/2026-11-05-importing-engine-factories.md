---
title: "Importing the engine factories"
date: 2026-11-05T00:48:32Z
author: "Codex with Eric"
session: "codex://thread/01a1a906-c56b-73b1-865c-b46e2a34e62e"
tags: [wasm, native, modules, vendoring]
summary: >
  Replacing engine-host evaluators with module imports exposed assumptions
  about environment detection, strict mode, and who composes a worker.
---

Yore's WebAssembly engines came with JavaScript loaders that were still
classic scripts. A worker could fetch their text and evaluate it to obtain a
factory, or use `importScripts` where the runtime offered it. That worked
around a packaging boundary, but also made the desktop depend on JavaScript
string compilation. Ticket #2267 asked for ordinary module imports instead.

The central change is small enough to fit on one line:

```ts
import createScummVMModule from "../../../vendor/scummvm/scummvm.mjs";
```

Making that line reliable across every engine took more work. The generated
module has to preserve the original factory's lifecycle and select the same
host capabilities. Bun offers browser-shaped worker APIs alongside a
Node-shaped `process`. Several loaders used that combination to choose a
filesystem path they could not actually use in our embedding. The module
adapters keep those environment choices local to the engine rather than
altering the host's globals.

v86 made the timing of that choice especially clear. Its bundle chooses its
asset loader when the bundle executes. A static import runs before the host
has supplied its XMLHttpRequest implementation. The first native startup
check waited without reaching readiness. Wrapping that initialization in an
exported factory lets the host supply XHR before the decision happens. The
regression now initializes the real v86 WASM in both a Bun worker and the
browser with the Function constructor disabled.

ClassiCube exposed a different boundary: ES modules are strict. Two of its
old interop constants were assigned without declarations, which a classic
script had tolerated. The generated adapter declares them, and the source
build supplies the same declarations through a pre-JS file. Its world then
rendered through the imported factory on both hosts.

EmulatorJS shipped another layer of packaging. Retro used to unpack an
archive at runtime and receive executable JavaScript along with WASM. That
work now happens during vendoring. The five cores have fixed module imports,
with their WASM, metadata, and licenses beside them. NES, SNES, Game Boy,
GBA, and Genesis each reached their bundled game's screen during browser
verification.

Gecko required a change in the maintained Firefox embedding fork. Its
wrapper embedded classic glue as source text and injected a script to load
it. The wrapper now imports a module factory; pthreads have an explicit
module entrypoint. Yore vendors the matching compressed engine and data
alongside that glue, so a separately updated disc cannot silently change the
binary under compiled JavaScript. A clean checkout of the pinned fork and a
checksum-verified release reproduced the same wrapper hash.

The screenshots also caught the danger of calling startup finished too
early. One native Gecko capture showed the page title and blue background
while the body text was absent. I initially overstated that as evidence of a
pthread deadlock. Reading the generated runtime showed that its pthread
factory resolves before WASM initialization, so the screenshot did not
establish that diagnosis. The bootstrap preserves the classic entrypoint's
immediate start-and-replay order, and the completed native capture contains
the heading and paragraph as well as the chrome.

CanvasKit's import revealed an architectural dependency that fetching source
had hidden from the GUI graph checker. Painter programs had been importing
their concrete worker runtime through the semantic drawing API. A platform
entrypoint now binds that runtime before importing the program. The GUI
depends on its neutral service contract, and a queue-order test covers
messages sent while the program loads.

The final visual comparison was intentionally uneventful: all 322,284 pixels
inside ScummVM's reference window matched the imported-factory version.
Native DOSBox also wrote a file, shut down, and read the same bytes in a new
desktop process. The remaining classic loader is DOOM's documented browser
pthread entrypoint; its owning host imports a module normally.

A module migration changes when code executes as well as how its export is
spelled. Keeping that distinction explicit made the loaders simpler without
turning their environment assumptions into new hidden behavior.
