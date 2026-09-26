# A synchronous VFS API for guest filesystems (ticket #660 substrate)

Status: **plan / pre-code**. Branch `claude/vfs-sync-api-ticket-660`.

## The problem

Every emscripten/interpreter guest that needs to see Yore's files today **mirrors**
a VFS folder into a private, synchronous filesystem: bulk-copy the whole subtree
in at boot (`readVfsTree` → `writeTree`), run the guest against that RAM copy,
then reconcile changes back asynchronously (`createVfsMirror`: debounced outbound
writes + an inbound `vfs.subscribe`, with echo-suppression, coalescing, self-echo
sets, and per-app sidecar folding). See `sdk/lib/wasm-fs.ts`.

The mirror exists for exactly one reason: **the guest's FS syscalls are
synchronous, and `sdk/system/files/internal` is async-only.** The reconciliation machinery is the
tax for keeping *two* copies consistent. That tax buys real pain:

- **Whole-tree copy up front** — cost scales with folder size; memory doubles
  (bytes live in both the guest heap and IDB); you can't point it at anything
  large. This is *why* #660 exists: you can't run a classic Mac app "from
  anywhere" because mirroring all of `/Home` is too heavy, so the app is
  relocated into the one mirrored folder first.
- **Bounded to one folder** — arbitrary host paths (mounted ISOs, `/Neighbors`
  peers) aren't visible unless mirrored; read-only sources can't be the target.
- **Eventual consistency + divergence windows** — the two-way debounce is subtle
  and has bitten us (see `blog/2026-07-16-a-black-box-that-freezes.md`,
  `blog/2026-07-16-stop-streaming-the-hard-disk.md`).

## The insight: we already built the sync API, and emscripten gives us the seam

Two things are already true and change the shape of the work:

1. **A synchronous-VFS-over-async bridge already ships** — the terminal's
   `SyncVfs` interface (`sdk/system/kernel/internal/wasi/sync-vfs.ts`) + the futex transport
   (`sdk/system/kernel/futex.ts`: `createSab` / `SyncVfsClient` / `createServicer`).
   A worker calls `SyncVfsClient.read(...)`, blocks on `Atomics.wait`; the main
   thread services the request against the async VFS and `Atomics.notify`s the
   worker. To the guest it's a synchronous, **live** read-through — no copy, no
   divergence window. Real BusyBox coreutils already run over it.

2. **Emscripten provides the backend seam, at runtime, no rebuild.** `IDBFS`,
   `WORKERFS`, `NODEFS`, `MEMFS` are all just JS objects providing synchronous
   `node_ops`/`stream_ops`, mounted with `FS.mount(fs, opts, path)`. We can mount
   our *own* backend the same way on any **prebuilt** engine that exports `FS`.
   (The modern `-sWASMFS` OPFS backend implements this exact SAB+Atomics proxy
   internally — but that's a compile-time flag our vendored engines lack. The
   legacy `FS.mount` seam is the rebuild-free path.)

So this is **not** "invent a sync API." It's: **generalize the futex `SyncVfs`
out of the WASI kernel, back its servicer with `sdk/system/files/internal`, and mount it into each
guest through emscripten's own custom-FS-backend seam** (or, for Wine, behind its
own VirtualFS). We hand-roll neither the async→sync bridge nor the FS backend
architecture — both already exist.

The design is **read + write, live, in one piece** — not a read-only stepping
stone. Writes flow through `vfs.write`/`vfs.patch`, so version history and trash
apply for free.

## Architecture

Four layers. The bottom two are shared and generic; the top one is per-guest.

```
  guest (in a worker)                      main thread
  ┌──────────────────────────┐            ┌───────────────────────────────┐
  │ engine FS syscalls        │            │  sdk/system/files/internal (async: IDB, ISO,     │
  │   │                       │            │   /Neighbors, static)         │
  │   ▼                       │            │        ▲                      │
  │ ④ adapter                 │            │        │ vfs.stat/list/       │
  │   • emscripten VFSFS      │            │        │ readBlob/write/       │
  │     (node_ops/stream_ops) │            │        │ patch/remove/move     │
  │   • or Wine VirtualFS     │            │  ③ servicer (createServicer,  │
  │   │                       │            │     async backing = vfs)      │
  │   ▼                       │  SAB +     │        ▲                      │
  │ ②a SyncVfsClient ─────────┼── Atomics ─┼── 'go' ┘  + vfs.subscribe →   │
  │   (Atomics.wait, blocks)  │  futex     │           invalidation post   │
  │  [②b optional cache]      │            │                               │
  └──────────────────────────┘            └───────────────────────────────┘
        ① SyncVfs interface — the shared contract both ends satisfy
```

### ① `SyncVfs` — the interface (exists, keep)

`stat / list / read(off,len) / write(off,bytes) / truncate / mkdir / remove`,
range-capable. Already defined and bun-tested (`sync-vfs.ts`, `MemVfs`). We add
**`move(src,dst)`** (the WASI host notes rename isn't currently routed —
`host.ts:358`) so guest renames don't degrade to copy+unlink.

### ② The futex transport (exists; extract the FS core)

`sdk/system/kernel/futex.ts` already has the SAB layout, codec, `SyncVfsClient`
(worker), and `createServicer` (main). It's currently entangled with WASI-shell
ops (`SPAWN`, `FORK_*`, `READ_STDIN`, …). **Extract the FS-op subset**
(`STAT/LIST/READ/WRITE/TRUNCATE/MKDIR/REMOVE` + new `MOVE` + a change-signal)
into a neutral home — proposed `sdk/lib/wasm-fs/internal/` — so both the terminal and the
guests import the same transport. The shell ops stay layered on top in the
terminal. No behavior change to the terminal; it keeps composing FS + shell ops
on one SAB.

**②b (optional) worker-side cache** — a `SyncVfs` *decorator* that wraps the
client in the worker, caching stat + file bytes write-through, invalidated by the
servicer's change signal. Because it satisfies the same interface it drops in
transparently. **Default off** — the terminal proves the raw round-trip is fine,
and latency is not the headline risk (IDB ops are sub-ms; emscripten guests read
in coarse chunks, not byte-at-a-time). An engine that profiles hot opts in; we do
*not* bake caching into the bridge.

### ③ The servicer, backed by `sdk/system/files/internal`

`createServicer(sab, backing, opts)` already exists and already runs each request
against an async, promise-returning `SyncVfs`-shaped `backing`
(`futex.ts:895`, wired in `sh-session.ts:1250`). We supply a **new backing
adapter** `vfsSyncBacking(rootDir)` that maps the seven+one ops onto the real VFS:

| SyncVfs op | sdk/system/files/internal call | notes |
|---|---|---|
| `stat` | `vfs.stat` | type + size |
| `list` | `vfs.list` | name + type |
| `read(off,len)` | `vfs.readBlob` → slice | **servicer read-cache** (built): per-file byte cache in `vfsSyncBacking`, so range reads / read-modify-writes of one file don't re-fetch the whole blob. Self-consistent for guest ops (write/truncate repopulate, remove/move evict); `invalidatePath`/`invalidateAll` evict on external change |
| `write(off,bytes)` | read-modify-write via `vfs.write`/`vfs.patch` | version history + trash apply automatically |
| `truncate` | `vfs.patch` | |
| `mkdir` | `vfs.mkdir` | |
| `remove` | `vfs.remove` / `moveToTrash` | policy per mount |
| `move` | `vfs.move` / `vfs.rename` | inode-preserving |

Because writes land through the normal VFS API, **version history, trash, and the
`USER_WRITABLE_EXCEPTIONS`/EROFS policy all keep working** with zero extra code.
The servicer runs on the main thread's event loop and **never blocks** — it's the
worker that waits.

**Inbound invalidation (replaces the mirror's inbound seed-push) — built.** Each
servicer call site `vfs.subscribe(rootDir, e => backing.invalidatePath(e.path))`s;
on an external (Filer-side) change the servicer's read-cache drops that entry (and,
for a folder path, its cached descendants) → the guest re-reads on demand, so
external changes are **live** without ever pushing bytes in. The eviction lives in
the servicer backing itself (main-thread), not a worker-side cache + post — simpler,
and the guest's own writes stay self-consistent because `vfs.write` fires
`notifyChange` synchronously *inside* the awaited call, so the self-eviction runs
before `writeBytes`'s post-await repopulate, which wins. Wired in
`wine-worker-shell.ts` (C:\ exe dir + Z:\ `/Home`), `scummvm/engine.ts`
(`/Home/Games`), and `tic80/engine.ts` (both routed subtrees); unsubscribed at
teardown. Engines with their own directory cache (DOSBox `RESCAN`) additionally get
a `rescan()` hook fired on invalidation — the same hook `createVfsMirror` exposes.

**Write coalescing / version churn.** A guest rewriting a file rapidly would
otherwise spawn many versions. The servicer debounces `vfs.write` per path (a
small, *one-directional* coalesce — far simpler than the two-way mirror), and the
existing time-bucketed retention policy (`versions-policy.ts`) prunes the rest.

### ④ Per-guest adapter — three strategies (this is where "which thread" bites)

The adapter is the only per-guest part, and **which one applies is decided by
where the guest's FS syscalls actually execute** — because the whole scheme rests
on `Atomics.wait`, which is legal only *off* the browser-main thread. There are
three cases, not one:

- **Strategy A — custom emscripten backend (`VFSFS`), for single-threaded
  emscripten running in a *dedicated worker*.** A JS object with `mount` +
  `node_ops` (getattr/setattr/lookup/mknod/rename/unlink/rmdir/readdir) +
  `stream_ops` (open/read/write/llseek/close) that call `SyncVfsClient`
  synchronously, mounted in `preRun` via `FS.mount(VFSFS, { client, root }, path)`
  — exactly like IDBFS. **No engine rebuild.** The load-bearing precondition:
  the FS singleton and its `node_ops` run *on a worker thread* that can block.
  That's true for a single-threaded module in a dedicated worker (ScummVM,
  TIC-80, DOSBox) — and, it turned out, for a `PROXY_TO_PTHREAD` module
  *instantiated in* a dedicated worker, whose FS syscalls all proxy to that
  worker (**Executor**, with a `wasiErrno` translation for its newer glue's
  WASI errno ABI).

- **Strategy B — native volume backend + non-proxied imports, for
  `PROXY_TO_PTHREAD` engines *instantiated on the page*.** Under
  `PROXY_TO_PTHREAD` emscripten hardcodes
  `if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(...)` into *every* FS
  syscall wrapper, so the legacy `FS` singleton lives on the **instantiating
  thread**. Instantiated on the page, that's the browser-main thread and any
  `FS.mount` backend's `node_ops` run there — where `Atomics.wait` is illegal;
  Strategy A cannot work *in that configuration*. Instead, take the guest
  subtree *out* of emscripten's FS and give the engine a native volume backend
  (C++) that calls new emscripten JS-library imports which are **not**
  `__proxy`'d — those run on the calling pthread and *can* `Atomics.wait`.
  Needs a **C++ source patch + an emscripten rebuild** — and interception at
  the *symbol* layer, which stdio streams' raw syscalls slip under (pc#711's
  fopen bug class). **Executor shipped this first, then RETIRED it**: hosting
  the whole module in a dedicated Worker makes the *worker* the main runtime
  thread — blockable — so plain Strategy A works after all with pthreads kept
  (see § Executor). The "impossible" was conditional on page-main
  instantiation, not on `PROXY_TO_PTHREAD` itself. Strategy B remains the
  documented fallback for a pthreads engine that genuinely must stay
  page-hosted; nothing uses it today. DOOM is technically the same class but
  has no live FS, so it stays on its one-shot copy.

- **Strategy C — synchronous write-through over a non-emscripten guest FS.**
  **Wine** has no emscripten FS; it uses a vendored Map-based `VirtualFS`
  (`vendor/wine-assembly/lib/filesystem.js`) inside its worker. ✅ **Shipped
  (this branch):** every guest mutation writes straight through to Yore's VFS via
  the `SyncVfsClient` (`apps/wine/live-fs.ts`'s `wrapVfsWriteThrough`) — the
  debounced two-way `createVfsMirror`/`mirror-ops`/`persistMirrorOps` apparatus
  is gone, saves land live/synchronously, same futex substrate underneath.
  **Reads stay a one-shot boot seed** (`importSiblings`), deliberately: the
  vendored read path — `findFirstFile`'s basename/8.3/DX-CD fallbacks,
  `MapViewOfFile` reading `entry.data` directly, the RCT natural-sort
  enumeration — is fragile Win32 emulation, and keeping the seed runs it on
  byte-identical data so it cannot regress (a one-shot RO import is exactly what
  the seed-vs-mirror split sanctions). Making reads lazy over the client too is a
  possible follow-up on `C:\`, gated on being able to verify the whole Wine game
  matrix headless. Wine is now **worker-only** (`createWineWorkerDriver`): the
  legacy main-thread runner (`wine-window.ts`, `yore.wine.runner=main`) was retired
  once the worker path stabilized — a main-thread FS can't block on `Atomics.wait`,
  so it could never use the substrate, and keeping it was the last thing pinning
  `createVfsMirror` outside Executor.

  ✅ **Live `Z:` host drive (follow-up branch):** a *second* drive maps onto
  Yore's `/Home`, browsable in place (like real Wine's `Z:` → the unix root), and
  here reads DO go live — the drive is new so nothing depends on the fragile read
  path. `wrapLiveFs` (`live-fs.ts`) generalizes the write-through to route by
  drive and adds Z: read-hydration: on demand it `list`/`stat`/`read`s `/Home`
  through a second client (a servicer rooted at `/Home`; the `go` wake carries a
  `drive` tag) and injects the results into the vendored Map, so the same read
  path runs on real bytes. A case map (lowercase guest path → real
  case-sensitive VFS path) bridges the VirtualFS's lowercasing to Yore's
  case-sensitive VFS. The dialog UI is a vendored-WAT patch
  (`patches/drive-hop.patch`): a `[Z:]`/`[C:]` drive-hop entry at each drive
  root, plus a full-path fix in the IDOK handler so a Save names the right drive;
  and the worker runner learned to forward double-clicks
  (`WM_LBUTTONDBLCLK`), which it never did before — folder navigation in the file
  dialog was inert there.

All three share ①–③ verbatim; only the top edge differs.

## Threading — the universal prerequisite (and where each engine stands)

`Atomics.wait` freezes its thread, and the **main thread must never block**. So
the rule is: **FS syscalls must execute on a worker/pthread that may block, while
the `sdk/system/files/internal` servicer stays on main.** Grounded per-engine status:

| Engine | FS syscalls run on | Blockable today? | Current mirror | Work to adopt |
|---|---|---|---|---|
| **ScummVM** | dedicated worker (MODULARIZE) | ✅ | one-shot RO copy `/Home/Games`→`/vfs`; saves in IDBFS | mount VFSFS in the worker; optionally redirect saves into VFS |
| **TIC-80** | dedicated worker (classic glue) | ✅ | **two-way** via a main-thread *shadow `Map`* + full-tree re-post after every save | mount VFSFS in the worker; delete shadow/diff — **biggest cleanup** |
| **Wine** | dedicated (classic) worker | ✅ | ~~outbound-only bulk copy + `persistMirrorOps` write-back~~ → **live: synchronous write-through (this branch)** | ✅ done — `wrapVfsWriteThrough` over the client; watchdog handled by counting servicing as liveness |
| **DOOM** | worker pthread (PROXY_TO_PTHREAD) | ✅ | one-shot RO WAD copy, no write-back | low value (read-only, no live mirror to remove) — optional |
| **Executor** | dedicated worker hosting the `PROXY_TO_PTHREAD` module (FS proxies to the worker) | ✅ | ~~two-way `createVfsMirror`~~ → ~~Strategy B C bridge~~ → **live: VFSFS `/mac` + `/ext` over the mac-volume servicer** | ✅ done — worker-hosted runtime + Strategy A with `wasiErrno` translation (see § Executor) |
| **DOSBox** | dedicated worker (js-dos/wdosbox in a Worker) | ✅ | ~~two-way `createVfsMirror` `/Home/Library/DOS`→C:\~~ → **live: VFSFS C:\ over the servicer** | ✅ done — worker-harness port + Strategy A (see § DOSBox); supersedes "keep the mirror" record #115 |

Two engines don't get it for free — and both are **in scope**: the solution must
work for all six. Each gets its own dedicated section below (grounded by spikes).

- **DOSBox** must move into a worker before any of this applies. This is **not** a
  wasm rebuild — the single-threaded `wdosbox` factory runs fine inside a worker;
  it's a *harness* port (importScripts the factory in a worker,
  `transferControlToOffscreen`, synthesize input events, bridge audio). **ScummVM
  already did exactly this port** (`apps/scummvm/scummvm-worker.ts`), so it's a
  known quantity, just real work. See **§ DOSBox: worker-harness port**.
- **Executor** ran FS on the proxied main runtime thread (page-main
  instantiation), so its VFSFS node_ops would have executed on main and
  couldn't block. The rework that landed: host the whole module in a
  **dedicated Worker**, making the worker the main runtime thread — blockable
  — so plain VFSFS mounts work with `PROXY_TO_PTHREAD` kept. See
  **§ Executor: FS on a blockable thread**.

## Per-app migration

Ordered by leverage (shared spine first, then the highest-payoff consumers,
then the ones needing prerequisite work). This is a *dependency* order, not a
capability staging — every consumer gets full live read+write.

1. ✅ **Shared substrate** — `sdk/lib/wasm-fs/internal/vfs-backing.ts` (`vfsSyncBacking`),
   `emscripten-vfs-fs.ts` (`VFSFS`), `route-backing.ts` (`routeByTopSegment`),
   `OP.MOVE` in the futex transport. All bun-tested over `MemVfs`. (The `SyncVfs`
   core stays in `sdk/system/kernel/internal/wasi/` for now — a physical relocation is deferred to
   avoid churning the terminal; blob cache + inbound invalidation are follow-ups.)
2. ✅ **TIC-80** (live, this branch) — VFSFS at the persist dir; saves write live
   to `/Home/TIC-80`; config routes to hidden `/Home/Library/TIC-80`; shadow
   `Map` + `fs-snapshot` diff + `createVfsMirror` deleted. Headless-verified.
3. ✅ **ScummVM** (live, this branch) — `/vfs` is a VFSFS mount over `/Home/Games`,
   dropping the `readVfsTree` bulk copy of the game folder; the SAB servicer runs
   on the host. Saves stay on IDBFS (`/saves`) — unchanged. Boot verified headless
   (launcher renders through the mount); the interactive Add-Game→`/vfs` read is a
   preview spot-check (the read/write mechanism itself is TIC-80-verified).
4. ✅ **Wine** (live, this branch) — the worker runner writes guest C:\ mutations
   straight through to the exe's folder via `wrapVfsWriteThrough` over a
   `SyncVfsClient` on a shared SAB; the shell creates the servicer over
   `vfsSyncBacking(vfs, exeDir)` and services each `"go"` (counting it as a
   watchdog heartbeat, so a slow write never reads as a freeze). The debounced
   `mirror-ops`/`persistMirrorOps` path is deleted. Reads stay the `importSiblings`
   boot seed (see Strategy C for why). Headless-verified: notepad `File → Save`
   lands live in `/Home/Programs/note.txt`, read straight back from the Yore VFS.
   The main-thread runner (legacy escape hatch) stays on `createVfsMirror`.
5. **DOSBox** — ✅ done (Strategy A). Ported to `dosbox-worker.ts`
   (`transferControlToOffscreen` + servicer), C:\ remounted onto a `VFSFS` view of
   `/Home/Library/DOS`, `createVfsMirror` deleted. Retires the #115 "keep the
   mirror" decision. See § DOSBox for the five worker-specific traps.
6. **Executor** — Strategy B (§ Executor): the `pc_vfs` C++ volume backend +
   non-proxied `_pc_vfs_*` imports + main-side servicer, replacing
   `createVfsMirror` for `/mac`; sidecar fold/push moves into the servicer;
   `~/.executor` untouched. Includes the emscripten rebuild + a
   `vendor/executor/patches/` source patch. **This is what unblocks #660**: a live
   read-through `/mac` makes mounting an app's *containing* folder — an ISO,
   `/Neighbors` peer, `/Home/Documents` — as an extra read-only volume cheap, so a
   Mac app runs in place with no relocation. ⏳ **JS half built + tested**
   (`mac-volume-backing.ts` + `mac-volume-servicer.ts`, see § Executor Status);
   the C++ backend + rebuild + wire-in + mirror deletion are the remaining half.
7. **DOOM** — nothing to fix. Its guest FS is read-only and one-shot (WADs into
   MEMFS at `preRun`, no write-back, no live mirror), so there is no mirror to
   remove and no divergence to cure. It's PROXY_TO_PTHREAD (Strategy B class), so
   a live mount would cost the full C++/rebuild path for zero user benefit —
   leave the one-shot copy. "Works for all" is satisfied: all six are accounted
   for; five get the live bridge, DOOM needs none.

## § DOSBox: worker-harness port (prerequisite, then Strategy A) — DONE

**Shipped.** DOSBox now runs off-thread in `apps/dosbox/dosbox-worker.ts`;
`engine.ts` transfers an OffscreenCanvas + spawns the worker + runs the sync-VFS
servicer; C:\ is a **live VFSFS view of `/Home/Library/DOS`** (no bulk copy, no
`createVfsMirror` two-way mirror). Verified headless: boots to `C:\>` on the VFS
drive, and a guest write (`echo … > FILE`) lands in `/Home/Library/DOS` through the
servicer + read-cache. Five worker-specific traps beyond the ScummVM recipe, each
cost a headless boot to find:

- **`window` must BE the worker global (`self`), not a stub object.** js-dos evals
  wdosbox's UMD indirectly (`eval.call(window, src)` → global scope) and the UMD
  writes its factory to the bare global `exports`, which js-dos reads back as
  `window.exports.WDOSBOX`. On the main thread `window.exports = {}` makes a global
  `exports`; a separate `self.window` stub breaks that link → `new WDOSBOX` throws
  "e is not a constructor". Fix: `self.window = self` + DOM props assigned onto
  `self`.
- **The FS-root remount.** js-dos's `main()` hardcodes `-c "mount c ." -c "c:"`
  (C: = emscripten root `/`, which holds tmp/home/dev/proc — can't remount root).
  So mount VFSFS at `/vfs` and pass extra args `-c "mount -u c" -c "mount c /vfs
  -t dir" -c "c:"` that run AFTER, unmounting C: and remounting it onto the VFS
  drive. No conf hack, no rebuild.
- **`document.createElement("canvas")` must return a real `OffscreenCanvas`.** SDL1
  builds intermediate surfaces on created canvases and calls `getContext("2d")`; a
  fake element with `getContext()→null` crashes `SDL_FillRect` on a null ctx.
- **The ASYNCIFY `sync_sleep` / setImmediate main-loop use `window.postMessage(msg,
  "*")` + a same-window "message" echo to yield/resume.** In a worker that throws
  (2nd arg must be a transfer list). Since `window === self`, intercept the
  main-thread shape (2nd arg a STRING) and re-dispatch it as a same-context message
  event with `source === self` — **asynchronously** (`setTimeout 0`): a synchronous
  echo rewinds ASYNCIFY mid-unwind and hangs.
- **Synthesize a `keypress` after each printable keydown.** SDL1 reads the character
  from `savedKeydown.keypressCharCode`, set by the keypress a real browser emits;
  our synthetic keydown emits none, so letters register no character.

Original gap list (all addressed), each tied to its ScummVM analogue:

- **`apps/dosbox/dosbox-worker.ts`** (classic worker; `importScripts`). ⟵
  `scummvm-worker.ts`.
- **Host handoff**: replace `<script>`+`Dos(canvas,…)` with
  `bootCanvas.transferControlToOffscreen()` + `new Worker(new URL("./dosbox-worker.ts", …))`
  + a `{type:"boot", canvas, base}` post. ⟵ `scummvm/engine.ts:118-119,198-210`.
  (Simpler than ScummVM: wdosbox reaches the canvas as `Module["canvas"]`, no
  `#canvas` id lookup — so no id shim needed.)
- **Worker DOM stubs**: `self.window`, `self.document` (real `EventTarget`),
  `self.screen`. ⟵ `scummvm-worker.ts:34-75`.
- **OffscreenCanvas shims** for every DOM API wdosbox/js-dos touch that an
  OffscreenCanvas lacks: `style={}`, `getBoundingClientRect`,
  `clientWidth/clientHeight`, `requestPointerLock`, `requestFullscreen`,
  `toDataURL`, `parentElement`. Cleanest is to pass js-dos an `onprogress` so it
  never builds `DosUi` (which does `canvas.parentElement.replaceChild(...)` + DOM
  CSS injection). ⟵ `scummvm-worker.ts:237-256` (DOSBox needs the extra
  pointerlock/fullscreen/toDataURL stubs SDL1 touches).
- **Audio bridge — different shape from ScummVM.** ScummVM's build uses
  `createScriptProcessor`; **wdosbox uses `createBufferSource`/`createBuffer`/
  `destination`/`currentTime`** (AudioBufferSourceNode scheduling). The worker
  fake-`AudioContext` must polyfill *that* surface and ship filled PCM out;
  host side **reuse `sdk/lib/emulator/internal/audio-bridge.ts`** (MessagePort → real
  `AudioContext` on the shared master gain, so system volume/mute apply) rather
  than ScummVM's inline `playPCM`. Resume the real context on user gesture
  (wdosbox's `fixSounds` unlock).
- **Input forwarding + synthesis** (`MouseEvent`/`KeyboardEvent` aren't
  constructable in a worker → dispatch decorated generic `Event`s). Note DOSBox
  binds **all** mouse events *incl. `mouseup`* on the canvas (ScummVM put mouseup
  on `document`), and keyboard defaults to `document` — or set
  `Module.keyboardListeningElement = offscreen` and dispatch keys there. Wheel
  needs `deltaY`/`detail`. ⟵ host `scummvm/engine.ts:212-293`, worker
  `scummvm-worker.ts:149-202`.
- **Module load**: `importScripts` the js-dos loader (with the `self.window` stub,
  since js-dos runs `wdosbox` via `eval.call(window,…)`); set `Module.canvas`,
  `Module.locateFile`→`wdosbox.wasm.js`. Keeping js-dos preserves its
  conf/extract/`fs`/`main`/`ci` conveniences `engine.ts:185-209` relies on.
  ⟵ `scummvm-worker.ts:272-328`.
- **Command-interface seams over messages**: `rescan` → `{type:"rescan"}` →
  `ci.shell("rescan")`; teardown → `{type:"quit"}` → `ci.exit()` (both are pure
  JS↔wasm, zero DOM — they just have to run where the wasm lives). Title routing:
  replace the DOM-based `vendor/dosbox/patch-glue.mjs` hook
  (`canvas.getRootNode().host.closest(".yore-window")`) with a `{type:"title"}`
  message → `chrome.setTitle`. ⟵ `scummvm-worker.ts:349-357`,
  `scummvm/engine.ts:170-178`.
- **Relaunch/lifecycle**: `worker.terminate()` + fresh spawn instead of
  `shutdownEngine()`+`canvas.cloneNode`; keep the `emscripten-slot.ts`
  single-instance guard.

Once in the worker, DOSBox is a Strategy-A engine: mount `VFSFS` at C:\ (=FS root
`/`) in the worker's `preRun`, delete `createVfsMirror` + the synchronous
`FsBridge` (`engine.ts:73-87`) that can no longer cross the thread boundary. The
`rescan` seam becomes the servicer's invalidation→`{type:"rescan"}` hook.

## § Executor: FS on a blockable thread (DONE — worker-hosted runtime + Strategy A)

**Shipped (pc#729): Executor's module is instantiated in a dedicated Worker
(`apps/executor/executor-worker.ts`), which makes that worker the "main
runtime thread" every `PROXY_TO_PTHREAD` FS syscall proxies to. `Atomics.wait`
is legal there, so `/mac` + `/ext` are plain Strategy-A VFSFS mounts** —
`createVfsFs` over a futex `SyncVfsClient` on a standalone SAB, serviced on the
page by `createMacVolumeServicer`. The engine keeps its pthreads (emulator,
timer, SDL); nothing about the threading model inside the module changed —
only where it was instantiated.

The history, kept because the reasoning is instructive:

- The original analysis ("Strategy A is impossible for Executor") observed
  that every FS syscall wrapper begins with
  `if (ENVIRONMENT_IS_PTHREAD) return proxyToMainThread(...)`, so with the
  factory called on the page the FS singleton lives on browser-main where
  `Atomics.wait` is illegal. **That impossibility was conditional on page-main
  instantiation, not on `PROXY_TO_PTHREAD` itself** — moving the factory call
  into a worker dissolves it.
- The interim **Strategy B** C bridge (`pc_vfs_bridge.cpp`, strong libc-symbol
  overrides + dir `--wrap` flags on the pthread) shipped first and worked —
  until pc#711 showed its structural flaw: symbol-level interception misses
  the **raw syscalls stdio streams compile down to** (musl's `fopen` calls
  `__syscall(SYS_openat)` directly, never the public `open()` symbol), so a
  boost `ifstream` of a synthesized `.finf` sidecar silently read zero bytes
  and every double-clicked app booted to the Finder. VFSFS intercepts at the
  FS layer, *below* both, so the whole bug class is gone by construction. The
  bridge, its `--wrap` flags, its `_pc_vfs_*` exports, and the
  `executor-pc-vfs-finf.patch` call-site workarounds are all deleted.
- **errno ABI trap (cost a crash to find):** Executor's emsdk-4.x glue
  compiles musl with **WASI errno numbering** (ENOENT=44), while
  `kernel/wasi/sync-vfs.ts`'s ERRNO table (and the three older engines'
  glues) use classic numbering (ENOENT=2). Untranslated, the guest's first
  missing-file probe read errno 2 = EACCES, and boost's *throwing*
  `is_regular_file` overload killed the emulator pthread with an uncaught
  `filesystem_error`. `createVfsFs` now takes an opt-in `errno` translation
  hook (`wasiErrno`); the classic engines default to identity. Diagnosed with
  `localStorage["yore.executor.vfsDebug"]="1"` — the worker-side VFSFS call
  narration that replaced the C bridge's `PC_VFS_DEBUG`.
- `~/.executor` stays on emscripten IDBFS (IndexedDB works in the worker);
  the MacTCP `.IPP` ring (`mactcp_bridge.cpp`, pc#711) still lives at a
  static address in the wasm SAB and is mapped by the page via the worker's
  `rings` handshake behind an `addRunDependency`.

The page-side halves, `vfsSyncBacking`/`createServicer`-shaped and bun-tested:

- `apps/executor/mac-volume-backing.ts` — the **sidecar-aware backing**. Wraps
  `vfsSyncBacking(vfs, "/mac")` for ordinary files and SYNTHESIZES the `.finf`
  (16-byte FInfo) / `.rsrc` (resource fork) helper files Executor's local volume
  probes, straight off the owning record's Mac xattrs + `forks.rsrc`. Guest writes
  to a sidecar accumulate (read-modify-write, no close op on the wire) and fold
  back into the record via `vfs.patch` after a 300ms debounce — exactly the
  mirror's `scheduleSidecarFold`, now one-directional. **The entire inbound seed
  (`collectSidecarFiles`) + push (`pushSidecars` + `vfs.subscribe`) machinery of
  the mirror driver disappears**: a Filer-side xattr edit is simply visible on the
  guest's next read. Bun-tested (synthesis, read-your-write, chunk-coalesced fold,
  remove/truncate, and behind the real `createServicer` transport).
- `apps/executor/mac-volume-servicer.ts` — `createMacVolumeServicer(vfs)`: owns
  the SAB, wires the backing + `createServicer`, drains with `Atomics.waitAsync`
  (legal on browser-main — never blocks), and `vfs.subscribe`s the mount for
  read-cache invalidation. `stop()` unsubscribes + wakes any parked waiter
  (teardown discipline). Exports `serviceOnce()` for the non-waitAsync path/tests.

Both are wired into `executor-window.ts`: the servicer + its standalone SAB
are created *before* the worker spawns (so the mounts are serviceable from
main()'s first `MacVolumes` scan), and the worker wraps one `SyncVfsClient`
per mount prefix — full guest paths for the servicer's mount router, writes
chunked under the ring capacity.

**Standing disciplines (unchanged in spirit from the bridge era):**
- **Deadlock guard**: the worker's runtime thread blocks in `Atomics.wait`;
  the servicer must stay the browser-main event loop (`Atomics.waitAsync`
  drain — never synchronously blocked on the guest).
- **Teardown**: `terminateAllThreads()` must not leave a thread parked in
  `Atomics.wait`; the quit handshake runs worker-side first, then the page
  stops the servicer (which wakes any pending wait) and `terminate()`s the
  worker.

## What gets deleted when the last consumer migrates

- `createVfsMirror` (the whole two-way live mirror) — `sdk/lib/wasm-fs.ts`.
  **Executor is now its ONLY remaining consumer** (`executor-window.ts` — DOSBox
  migrated to Strategy A, Wine's legacy main-thread runner was retired). The
  Strategy-B servicer that replaces it is built + tested (`mac-volume-*.ts`);
  deleting `createVfsMirror` happens when the Executor rebuild wires it in.
- ✅ Wine's **worker-runner** `mirror.ts` write-back (the `mirror-ops` protocol +
  `persistMirrorOps` call) — replaced by `live-fs.ts`'s synchronous write-through
  (`mirror.ts` itself stays for the legacy main-thread runner).
- TIC-80's main-thread shadow `Map` + `diffSnapshots` + `postTree` re-walk.
- Per-engine `readVfsTree`+`writeTree` bulk-copy seeds (kept only where a genuine
  one-shot RO import is still wanted, e.g. bundled assets).

`readVfsTree`/`writeTree` themselves stay (bundled-asset seeding still uses them).

## Edge cases & frictions to design around

- **Wine's heartbeat watchdog** (`WATCHDOG_TIMEOUT_MS = 4000`) assumes the worker
  loop keeps breathing; a futex wait blocks it (the `setInterval` heartbeat can't
  fire while the worker is parked on `Atomics.wait`). ✅ **Resolved:** the shell
  counts *servicing a `"go"`* as liveness — each serviced FS request resets
  `lastBeat` — so a worker blocked doing real FS I/O is treated as making
  progress, and only a true hang (no heartbeat AND no FS activity) trips the
  watchdog. IDB round-trips are still ms, so waits are short regardless.
- **SAB boot handoff (Wine)** ✅ — the exe payload still transfers (it's the PE
  image, not the FS), and the write-through SAB rides the boot message *shared by
  structured clone* (a `SharedArrayBuffer` isn't transferable, so it's simply not
  in the transfer list). The worker builds its `SyncVfsClient` from `msg.sab`.
- **Classic vs module workers** — Wine and TIC-80 spawn *classic* workers
  (`new Worker(url)`, using `importScripts` for the engine glue); the terminal
  uses module workers and `import`s `SyncVfsClient` directly. A classic worker
  can't `import` the ES-module client. **Resolution:** convert the engine worker
  to a **module worker** (`{ type: "module" }`) and load the classic emscripten
  glue via `fetch(url).then(t => (0,eval)(t))` instead of `importScripts` (module
  workers lack `importScripts`; indirect-eval runs the classic script in the
  worker global, the same trick js-dos already uses). Then `SyncVfsClient`
  imports normally. Risk to verify in-browser: the vendored glue must not itself
  call `importScripts` (emscripten output generally doesn't). Alternative if a
  glue resists eval: build a classic-script bundle of the client — avoided unless
  forced, to keep one source of truth.
- **Directory caches** — DOSBox caches its host listing; wire the servicer's
  invalidation to the engine's `rescan()` hook (already the `createVfsMirror`
  contract).
- **Cross-origin isolation** — SAB needs COOP/COEP, already in place project-wide
  via `sw.js`. No new requirement.
- **Read-only sources (#660)** — mounted ISOs and `/Neighbors` peers are read-only
  in `sdk/system/files/internal`; the servicer surfaces that as EROFS on write, exactly the semantics
  a read-only Mac disc wants. The live read-through means *no* copy of a
  multi-hundred-MB ISO into guest memory (the ISO backend already lazily slices
  its source Blob — the servicer's range reads ride that).

## Testing

- **Bun** — the FS core is already headless-testable (JSC has Workers + SAB +
  Atomics). Extend for `move` and the invalidation signal, driven over `MemVfs`.
  `vfsSyncBacking` has its own unit tests (round-trip, offset write, truncate,
  EROFS passthrough, mount confinement) plus the read-cache suite (cache hits skip
  `readBlob`, write repopulates, remove/move evict, `invalidatePath` folder-evicts
  + ignores out-of-mount paths, `invalidateAll`).
- **Playwright (headless, `--no-sandbox`)** per engine: real save/load, assert the
  bulk copy is gone (memory stays flat on a big folder), and that an external
  Filer edit becomes visible in the running guest (live invalidation).

## Build status

Landed on `claude/vfs-sync-api-ticket-660` (all unit-tested, four gates green):

- **`sdk/lib/wasm-fs/internal/vfs-backing.ts`** — layer ③, `vfsSyncBacking` over `sdk/system/files/internal`, now
  with the per-file read-cache + `invalidatePath`/`invalidateAll` (inbound
  invalidation wired at every servicer call site via `vfs.subscribe`).
- **`sdk/lib/wasm-fs/internal/emscripten-vfs-fs.ts`** — the `VFSFS` Strategy-A backend.
- **`sdk/lib/wasm-fs/internal/route-backing.ts`** — `routeByTopSegment` (TIC-80 config split).
- **`sdk/system/kernel/futex.ts`** — `OP.MOVE` + `SyncVfsClient.move` + servicer case.

**Decision — `sync-vfs.ts` stays in `sdk/system/kernel/internal/wasi/`.** An earlier note floated
relocating the transport-neutral core (`SyncVfs` interface, `VfsError`/`ERRNO`,
`normPath`, `MemVfs`) into `sdk/lib/wasm-fs/internal/`. The dependency graph vetoes it: the leaf
is imported by **8 kernel-side files** (`host.ts` codes against `SyncVfs`;
`futex.ts` marshals its errno over the wire; plus 6 co-located tests) vs. 6
`sdk/lib/wasm-fs/internal/` adapters. It's the WASI kernel's synchronous FS contract, and the
sync-fs backings are downstream of it — moving it would make the lower-level kernel
reach *up* into the adapter layer and worsen more imports than it improves. The
adapters import *down* into the kernel primitive; that's the correct direction.

**TIC-80 is live on this** (the first consumer): its persist dir is now a VFSFS
mount, carts save straight through to `/Home/TIC-80`, and engine config
(`.local`/`.tic80config`) routes to a hidden `/Home/Library/TIC-80` via
`routeByTopSegment`. The classic worker keeps `importScripts(tic80.js)` and pulls
`SyncVfsClient`/`createVfsFs` in via **dynamic `import()`** (classic workers
support it — no module-worker/eval-glue conversion needed after all). The
shadow-`Map` + `fs-snapshot` diff + `createVfsMirror` wiring are deleted. Verified
headless (SwiftShader): boot through VFSFS, console `save vfstest` → the cart
appears live in `/Home/TIC-80`, config lands in the hidden Library folder.

**ScummVM is live on this** too — `/vfs` is a `VFSFS` mount over `/Home/Games`,
dropping the game-folder bulk copy (boot-verified headless).

**Wine is live on this** (worker runner): `apps/wine/live-fs.ts`'s
`wrapVfsWriteThrough` wraps the vendored `VirtualFS` so every guest write/delete/
rename to the exe's folder persists synchronously through a `SyncVfsClient` on a
shared SAB, serviced by the shell over `vfsSyncBacking(vfs, exeDir)`. The
debounced `mirror-ops`/`persistMirrorOps` write-back is deleted; reads stay the
`importSiblings` boot seed (Strategy C explains why the fragile vendored read
path is left untouched). The watchdog counts servicing as liveness. Verified
headless (SwiftShader): booted notepad on a seeded file, `File → Save`, and read
the typed bytes straight back out of the Yore VFS. The legacy main-thread runner
stays on `createVfsMirror`.

Remaining consumers, each its own atomic in-browser-verified pass (the engine
must not land half-migrated):

1. Convert `tic80-worker.ts` to a **module worker** and load `tic80.js` via
   `fetch`+eval (see the classic/module-worker note below).
2. In the worker: at the persist-dir mount, mount `VFSFS` (over a `SyncVfsClient`)
   instead of IDBFS; delete `readTree`/`postTree`/`fs-*` message handling.
3. On the host (`engine.ts`): create the SAB + servicer wired to
   `routeByTopSegment({ main: vfsSyncBacking(vfs, "/Home/TIC-80"), local:
   vfsSyncBacking(vfs, "/Home/Library/TIC-80"), localNames: {.local,.tic80config} })`;
   wire `worker.onmessage 'go' → servicer.service()`; delete the shadow `Map` +
   `diffSnapshots`.
4. Remove the mirror wiring in `tic80-window.ts` (`createVfsMirror`, the lazy
   bridge, `mirror.install`).
5. **Verify headless** (Playwright, SwiftShader): boot, `SAVE` a cart in the
   console, confirm the file appears live in `/Home/TIC-80` (not via a re-post),
   relaunch and confirm it loads, and confirm no bulk copy / shadow remains.
   Screenshots per CLAUDE.md.

## Risks & open questions

1. **Executor rebuild** (largest single piece): the `pc_vfs` C++ volume backend +
   non-proxied imports + emscripten rebuild (§ Executor). Approach is settled
   (Strategy B, reusing the proven rootless SAB seam); the residual risk is
   build-toolchain/CI plumbing and the deadlock/teardown discipline, not
   feasibility.
2. **DOSBox worker port** is a self-contained sub-project (ScummVM is the proven
   template) — land the port as a behavior-neutral step before wiring the VFS
   bridge, so each half is reviewable on its own.
3. **Watchdog / long waits (Wine)** — bounded by keeping the servicer fast; design
   a heartbeat-during-wait if profiling shows it.
4. **Version churn on hot writes** — servicer-side per-path write debounce +
   existing retention policy.
5. **Latency** — explicitly *not* the headline risk (terminal precedent; coarse
   guest IO; range reads; optional cache). Called out only so we measure rather
   than assume.
