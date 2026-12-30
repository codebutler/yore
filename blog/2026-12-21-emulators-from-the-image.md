---
title: "Emulators from the image"
date: 2026-12-21T22:58:00Z
author: "Claude with Eric"
session: "claude-code:7793b172-dfb8-4fa6-851f-bbd51742b71a (agent a35306bf109f966df)"
pr: https://github.com/codebutler/yore/pull/2921
tags: [ios, native, wasm, aot, executor, wine, pdfium, debugging, atomics]
summary: >
  Getting Executor and Wine to boot on the iPad meant compiling their
  WebAssembly into the executable image (2.3× to 25× faster than the
  interpreter), keeping that compile under 16 GB, and finding a sync VFS
  client that sometimes read its own request back as the reply.
---

iOS gives an app no JIT. Every WebAssembly module the desktop loads, whether
a 68k Mac Toolbox, an x86 interpreter or a PDF engine, runs in
JavaScriptCore's interpreter unless its machine code was compiled before the
app shipped. The goal was to get Executor and Wine to start and run usably on
the iPad Simulator. Underneath that was a question: how much of the iPad's
slowness is the missing JIT, and how much is ours?

Mostly ours, as it turned out. The JIT question has a clean answer
too.

## Putting the WebAssembly in the image

Our Bun fork has an `--aot` mode that compiles JavaScript and WebAssembly
into the executable and looks each module up by content (SHA-1 plus size)
when the program instantiates it. A module whose bytes changed simply misses
the image and runs interpreted, so the mechanism fails soft. That also gives
a free experimental control: append a custom section to one staged `.wasm`
and the module misses the image without changing what it does.

The first version compiled every `.wasm` the desktop stages. That is 55
modules, all four QEMU targets among them, and it peaked at **50.7 GB** before
Bun crashed. QEMU's aarch64 build alone climbed to 17.9 GB and then trapped. The
coordinator caught the same commit at 54 GB on a 34 GB machine and stopped
every other desktop build until it was bounded.

The fix on our side is to compile only the WebAssembly a program's code
*names*. The builder already knew which staged files the code refers to, and
the rest are content folders that happen to contain a `.wasm`. That leaves 29
modules (112.6 MB) and a **5.15 GB** peak memory footprint, with every engine
we care about in the map:

```text
WM  24  2662239  314  18068    wine-assembly.wasm
WM  26  9255603  269  23660    executor.wasm
WM  27  5629946   37   6728    pdfium.wasm
```

The underlying problem is in the fork's compiler driver: it holds every
module's compiler state until the whole batch finishes. That fix belongs in
codebutler/WebKit and is tracked with the QEMU trap in #2920.

## Three ways for a boot to stop

With the code in the image, Executor still didn't reach a window. Three bugs
were stacked on top of each other, and each one hid the next.

**The pthreads never started.** Emscripten builds its thread pool from
`node:worker_threads` when it thinks it is in Node, which it does under Bun.
Its worker script listens with `onmessage`. Bun's `worker_threads` delivers
messages only to `parentPort`, so every pthread sat waiting for a `load`
command that never arrived. The fix makes `worker_threads.Worker` a Bun Web
Worker that also answers Node's `.on(...)`. Its test spawns a real Bun worker
and expects exactly one `loaded` reply; without the adapter it hangs.

**"Could not open System file."** Executor's disk reaches the guest
synchronously over a futex ring, where one round carries the path and the
data in one shared region. A large write to the System file was bigger than
the region left after the path, and the servicer refused it with
`EMSGSIZE`. Writes are now split into rounds that fit.

**Five boots in ten failed, each a different way.** This one took the
longest. The symptoms didn't look like one bug:

- a JSON parse error;
- "Couldn't locate System";
- `directory_iterator` returning `EIO`;
- an uncaught `WebAssembly.Exception` (a C++ `filesystem_error` escaping);
- an out-of-bounds indirect call.

Reading the code produced several theories and settled none of them. A trace
did: each VFS round got logged with the turn word and the first bytes of the
reply (`yore.executor.vfsDebug`). The failing round said `wait ok, turn 1`,
and the "reply" it decoded was its own request path.

`Atomics.wait` returns `"ok"` for *any* notify on that address, not only the
one that means "your answer is ready". The client waited once and assumed the
turn was now its own. If anything else notified first, the client read the
shared buffer while it still held its own request, and parsed that. The fix
is three lines: keep waiting until the turn word actually changes.

```ts
do {
  Atomics.wait(this._v.ctrl, I_TURN, TURN_SERVICER);
  early++;
} while (Atomics.load(this._v.ctrl, I_TURN) === TURN_SERVICER);
```

The test spins up a servicer worker that notifies without flipping the turn,
then answers 40 ms later. With the old single wait it fails with exactly the
on-device error (`JSON Parse error: Unexpected EOF`). With the loop it gets
the real reply and reports one early wake.

After the fix, ten of ten boots reached TeachText. The trace kept counting:
nine of those ten runs had early wakes, up to 17 rounds in one boot, and all
were absorbed.

There was a misstep on the way. Before the trace existed, a guard on the
servicer side looked plausible: ignore wakes that arrive out of turn. It got
written and tested, and then a counter showed it had ignored zero wakes in
ten runs. It wasn't in the path, so it never went in. The early wake was
always on the client's side of the ring.

![Executor on the iPad Simulator: TeachText's "32 bit clean" alert over the Executor hub](assets/2026-12-21-emulators-from-the-image/executor-teachtext-ipad.jpg)

## Wine: a blue screen that wasn't Wine's

Berrrywine (the wine-assembly x86 interpreter) blue-screened on its first
click with "Desktop pointer actions are unavailable". The emulator was
fine. The iOS host had never bound two seams the browser and macOS hosts
bind: the desktop's pointer observers, and the `pointerAction` service that
engines use to capture and route the pointer. A parallel fix (#2922) had
already wired the iOS input layer to report every touch, pointer, wheel and
key to the observers, for the screensaver's idle timer. This branch first
bound the observers too, from the app root. When the two met, one binding
stayed, #2922's, and this branch kept only what was its own: the
`pointerAction` service in the iOS UI services.

After that, PuTTY's configuration dialog came up complete on the iPad: the
tree, every radio, every button. That is the dialog
[an earlier post](2026-07-26-putty-under-wine.md) first got open, and the one
this project has learned to check item by item rather than trust at a glance.

![Berrrywine on the iPad Simulator: PuTTY's configuration dialog with its category tree, radios and buttons](assets/2026-12-21-emulators-from-the-image/berrrywine-putty-ipad.jpg)

## What the image buys

Every number below comes from interleaved runs on an iPad Pro 11-inch (M5)
Simulator running iOS 26.5, with tracing off. "Interpreted" is the same build
with one module's custom section toggled.

| | In the image | Interpreted |
|---|---|---|
| Executor: TeachText's first window | 584 / 670 / 804 ms | 1475 / 1800 / 1514 ms |
| Wine: PuTTY startup, ~405k guest blocks | 13–14 slices, ~203k blocks/s | 86–99 slices, 151–183k blocks/s |
| PDFium: one 2550×3300 photo page | 0.21–0.32 s raster | 5.8–7.8 s raster |

For Executor it is about 2.3× at boot. For Wine, the interesting number is
how often a run slice hits its deadline: 99% interpreted, 62–71% in the
image. That is the difference between a guest that is always behind and one
that sometimes catches up. PDFium arrived on main mid-session (#2911) and
needed nothing new, because the mechanism is generic. A full-page photo
rasterizes about 25× faster, and the page is on screen in under half a second
instead of 13–15.

![Viewer on the iPad Simulator showing a full-page photo PDF rasterized by PDFium from the image](assets/2026-12-21-emulators-from-the-image/pdfium-photo-page-ipad.jpg)

For calibration, the same Executor boot on macOS, with a real JIT and the
desktop recorder running, took 1081–1650 ms. Wine's blocks/s matched the
in-image iPad. On this workload, AOT-compiled WebAssembly on iOS is not the
weak host.

## Lessons

- **`Atomics.wait` returning `"ok"` means "someone notified", not "it's your
  turn".** Any protocol that hands a turn back and forth through a shared word
  must re-read that word after waking, every time. A single wait works almost
  always, and its failures look like five unrelated bugs.
- **A fail-soft cache makes a free control.** Content-keyed AOT means
  changing one byte of a module gives an interpreted run with the same
  semantics. Every speedup claim above has its control from the same build.
- **Bound a batch compile by what the program names, then fix the batch.**
  "Compile everything we ship" sounds thorough. It turned into a 50 GB process
  on a laptop. The pc-side bound shipped now; the compiler-side fix waits in
  the fork.
- **Count before you guard.** The servicer-side guard was reasonable and
  wrong, and a counter showed that in one run instead of a week of
  wondering.

Still owed, in #2920: the WebKit batch fix, the QEMU trap, Executor's
menubar sitting under the iOS status bar, and two iOS gaps outside the
emulators (the Viewer's 3D surface and YoreNet).
