# A synchronous VFS API for guest filesystems (ticket #660 substrate)

Status: **plan / pre-code**. Branch `claude/vfs-sync-api-ticket-660`.

## The problem

Every emscripten/interpreter guest that needs to see pc's files today **mirrors**
a VFS folder into a private, synchronous filesystem: bulk-copy the whole subtree
in at boot (`readVfsTree` → `writeTree`), run the guest against that RAM copy,
then reconcile changes back asynchronously (`createVfsMirror`: debounced outbound
writes + an inbound `vfs.subscribe`, with echo-suppression, coalescing, self-echo
sets, and per-app sidecar folding). See `js/wasm-fs/index.ts`.

The mirror exists for exactly one reason: **the guest's FS syscalls are
synchronous, and `js/vfs` is async-only.** The reconciliation machinery is the
tax for keeping *two* copies consistent. That tax buys real pain:

- **Whole-tree copy up front** — cost scales with folder size; memory doubles
  (bytes live in both the guest heap and IDB); you can't point it at anything
  large. This is *why* #660 exists: you can't run a classic Mac app "from
  anywhere" because mirroring all of `/Home` is too heavy, so the app is
  relocated into the one mirrored folder first.
- **Bounded to one folder** — arbitrary host paths (mounted ISOs, `/Network`
  peers) aren't visible unless mirrored; read-only sources can't be the target.
- **Eventual consistency + divergence windows** — the two-way debounce is subtle
  and has bitten us (see `blog/2026-07-16-a-black-box-that-freezes.md`,
  `blog/2026-07-16-stop-streaming-the-hard-disk.md`).

## The insight: we already built the sync API, and emscripten gives us the seam

Two things are already true and change the shape of the work:

1. **A synchronous-VFS-over-async bridge already ships** — the terminal's
   `SyncVfs` interface (`js/kernel/wasi/sync-vfs.ts`) + the futex transport
   (`js/kernel/wasi/futex.ts`: `createSab` / `SyncVfsClient` / `createServicer`).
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
out of the WASI kernel, back its servicer with `js/vfs`, and mount it into each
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
  │ engine FS syscalls        │            │  js/vfs (async: IDB, ISO,     │
  │   │                       │            │   /Network, static)           │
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

`js/kernel/wasi/futex.ts` already has the SAB layout, codec, `SyncVfsClient`
(worker), and `createServicer` (main). It's currently entangled with WASI-shell
ops (`SPAWN`, `FORK_*`, `READ_STDIN`, …). **Extract the FS-op subset**
(`STAT/LIST/READ/WRITE/TRUNCATE/MKDIR/REMOVE` + new `MOVE` + a change-signal)
into a neutral home — proposed `js/sync-fs/` — so both the terminal and the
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

### ③ The servicer, backed by `js/vfs`

`createServicer(sab, backing, opts)` already exists and already runs each request
against an async, promise-returning `SyncVfs`-shaped `backing`
(`futex.ts:895`, wired in `sh-session.ts:1250`). We supply a **new backing
adapter** `vfsSyncBacking(rootDir)` that maps the seven+one ops onto the real VFS:

| SyncVfs op | js/vfs call | notes |
|---|---|---|
| `stat` | `vfs.stat` | type + size |
| `list` | `vfs.list` | name + type |
| `read(off,len)` | `vfs.readBlob` → slice | **servicer blob cache** keyed by `(id, mtime)` so range reads of one file don't re-fetch the whole blob |
| `write(off,bytes)` | read-modify-write via `vfs.write`/`vfs.patch` | version history + trash apply automatically |
| `truncate` | `vfs.patch` | |
| `mkdir` | `vfs.mkdir` | |
| `remove` | `vfs.remove` / `moveToTrash` | policy per mount |
| `move` | `vfs.move` / `vfs.rename` | inode-preserving |

Because writes land through the normal VFS API, **version history, trash, and the
`USER_WRITABLE_EXCEPTIONS`/EROFS policy all keep working** with zero extra code.
The servicer runs on the main thread's event loop and **never blocks** — it's the
worker that waits.

**Inbound invalidation (replaces the mirror's inbound seed-push).** The servicer
`vfs.subscribe(rootDir)`s; on an external (Filer-side) change it posts an
invalidation `{path|id}` to the worker. The worker drops any cached entry (②b)
and the guest re-reads on demand → external changes are **live** without ever
pushing bytes in. Engines with their own directory cache (DOSBox `RESCAN`) get a
`rescan()` hook fired on invalidation — the same hook `createVfsMirror` already
exposes.

**Write coalescing / version churn.** A guest rewriting a file rapidly would
otherwise spawn many versions. The servicer debounces `vfs.write` per path (a
small, *one-directional* coalesce — far simpler than the two-way mirror), and the
existing time-bucketed retention policy (`versions-policy.ts`) prunes the rest.

### ④ Per-guest adapter (the only part that differs)

- **Emscripten legacy-FS engines** — a custom backend **`VFSFS`**: a JS object
  with `mount` + `node_ops` (getattr/setattr/lookup/mknod/rename/unlink/rmdir/
  readdir) + `stream_ops` (open/read/write/llseek/close) that call
  `SyncVfsClient` synchronously. Mounted in `preRun` via
  `FS.mount(VFSFS, { client, root }, guestPath)` — exactly like IDBFS. **No
  engine rebuild**; needs only `FS` exported (all ours are) and a blockable
  worker. This *replaces* `readVfsTree`+`writeTree`+`createVfsMirror` for the
  engine: the guest reads/writes straight through the mount.
- **Wine** — it has no emscripten FS; it uses a vendored Map-based `VirtualFS`
  (`js/apps/wine/mirror.ts`, `GuestFs`). Back `GuestFs`'s read/write with the
  `SyncVfsClient` instead of an in-memory `Map` (lazy-fetch on miss, write-through
  on mutate). The `wrapVfsForMirror` monkey-patch + outbound `persistMirrorOps`
  path is deleted. Same futex underneath, different adapter.

## Threading — the universal prerequisite (and where each engine stands)

`Atomics.wait` freezes its thread, and the **main thread must never block**. So
the rule is: **FS syscalls must execute on a worker/pthread that may block, while
the `js/vfs` servicer stays on main.** Grounded per-engine status:

| Engine | FS syscalls run on | Blockable today? | Current mirror | Work to adopt |
|---|---|---|---|---|
| **ScummVM** | dedicated worker (MODULARIZE) | ✅ | one-shot RO copy `/Home/Games`→`/vfs`; saves in IDBFS | mount VFSFS in the worker; optionally redirect saves into VFS |
| **TIC-80** | dedicated worker (classic glue) | ✅ | **two-way** via a main-thread *shadow `Map`* + full-tree re-post after every save | mount VFSFS in the worker; delete shadow/diff — **biggest cleanup** |
| **Wine** | dedicated (classic) worker | ✅ | outbound-only bulk copy + `persistMirrorOps` write-back | back `VirtualFS` with the client; mind the 4 s heartbeat watchdog |
| **DOOM** | worker pthread (PROXY_TO_PTHREAD) | ✅ | one-shot RO WAD copy, no write-back | low value (read-only, no live mirror to remove) — optional |
| **Executor** | **proxied to the main runtime thread** | ⚠️ needs rework | two-way `createVfsMirror` + Mac sidecars | **spike:** service FS on a blockable thread while `js/vfs` stays on main |
| **DOSBox** | **main thread** (single-threaded classic glue, no SAB/worker) | ❌ | two-way `createVfsMirror` `/Home/Library/DOS`→C:\ | **worker-harness port first** (see below); explicit "keep the mirror" record #115 |

Two engines don't get it for free — and both are **in scope**: the solution must
work for all six. Each gets its own dedicated section below (grounded by spikes).

- **DOSBox** must move into a worker before any of this applies. This is **not** a
  wasm rebuild — the single-threaded `wdosbox` factory runs fine inside a worker;
  it's a *harness* port (importScripts the factory in a worker,
  `transferControlToOffscreen`, synthesize input events, bridge audio). **ScummVM
  already did exactly this port** (`js/apps/scummvm/scummvm-worker.ts`), so it's a
  known quantity, just real work. See **§ DOSBox: worker-harness port**.
- **Executor** runs FS on the proxied main runtime thread, so its VFSFS node_ops
  would execute on main and can't block. The rework: get Executor's FS onto a
  blockable thread (its pthread) so the backend blocks there while the servicer
  runs on the browser main thread. See **§ Executor: FS on a blockable thread**.

## Per-app migration

Ordered by leverage (shared spine first, then the highest-payoff consumers,
then the ones needing prerequisite work). This is a *dependency* order, not a
capability staging — every consumer gets full live read+write.

1. **Shared substrate** — extract the FS-op core into `js/sync-fs/`
   (`SyncVfs` + `move` + change-signal + `SyncVfsClient` + `createServicer`),
   add `vfsSyncBacking(rootDir)` (servicer↔`js/vfs` adapter, blob cache, inbound
   invalidation), and the emscripten `VFSFS` backend. The terminal re-imports the
   moved core unchanged. All bun-testable over `MemVfs`.
2. **TIC-80** — highest payoff: delete the main-thread shadow `Map` + the
   per-save full-tree re-post; mount `VFSFS` at the persist dir in
   `tic80-worker.ts`. Saves become live writes to `/Home/TIC-80`.
3. **ScummVM** — mount `VFSFS` for `/Home/Games` (`/vfs`) in the worker, dropping
   the `readVfsTree` bulk copy. Decide whether saves also move from IDBFS into the
   VFS (nice-to-have, not required).
4. **Wine** — back `GuestFs` with the client; delete `mirror.ts`'s monkey-patch +
   the outbound `persistMirrorOps` path. Handle the watchdog + SAB boot handoff
   (below).
5. **Executor** — after the threading spike resolves: mount `VFSFS` at `vol:/mac`
   in place of `createVfsMirror`; keep the sidecar (`.finf`/`.rsrc`) translation
   (it's about Mac xattr encoding, orthogonal to the FS backing — it just reads
   through the live mount now). **This is what unblocks #660**: with a live
   read-through FS, mounting an app's *containing* folder — an ISO, `/Network`
   peer, `/Home/Documents` — as an additional read-only volume is cheap, so a Mac
   app runs in place with no relocation.
6. **DOSBox** — worker-harness port (ScummVM template), then mount `VFSFS` at C:\.
7. **DOOM** — optional; only if we want WADs live rather than one-shot copied.

## What gets deleted when the last consumer migrates

- `createVfsMirror` (the whole two-way live mirror) — `js/wasm-fs/index.ts`.
- Wine's `mirror.ts` monkey-patch + outbound `persistMirrorOps` wiring.
- TIC-80's main-thread shadow `Map` + `diffSnapshots` + `postTree` re-walk.
- Per-engine `readVfsTree`+`writeTree` bulk-copy seeds (kept only where a genuine
  one-shot RO import is still wanted, e.g. bundled assets).

`readVfsTree`/`writeTree` themselves stay (bundled-asset seeding still uses them).

## Edge cases & frictions to design around

- **Wine's heartbeat watchdog** (`WATCHDOG_TIMEOUT_MS = 4000`) assumes the worker
  loop keeps breathing; a futex wait blocks it. IDB round-trips are ms, so waits
  are short — but keep servicer ops fast (range reads + blob cache) and consider
  pausing the watchdog for the duration of a wait, or letting the servicer emit a
  heartbeat on behalf of a blocked worker.
- **SAB boot handoff (Wine)** — the exe payload is currently *transferred* into
  the worker, and SAB is explicitly excluded from the transfer list
  (`wine-worker-shell.ts:1216`). Moving to a live mount changes the boot handoff:
  the worker gets the SAB + servicer wiring instead of a byte payload.
- **Classic vs module workers** — Wine and TIC-80 use *classic* workers
  (`importScripts`); the terminal uses module workers. `SyncVfsClient` must be
  loadable in a classic-worker context (a built/`importScripts`-able copy), not
  only as an ES module.
- **Directory caches** — DOSBox caches its host listing; wire the servicer's
  invalidation to the engine's `rescan()` hook (already the `createVfsMirror`
  contract).
- **Cross-origin isolation** — SAB needs COOP/COEP, already in place project-wide
  via `sw.js`. No new requirement.
- **Read-only sources (#660)** — mounted ISOs and `/Network` peers are read-only
  in `js/vfs`; the servicer surfaces that as EROFS on write, exactly the semantics
  a read-only Mac disc wants. The live read-through means *no* copy of a
  multi-hundred-MB ISO into guest memory (the ISO backend already lazily slices
  its source Blob — the servicer's range reads ride that).

## Testing

- **Bun** — the FS core is already headless-testable (JSC has Workers + SAB +
  Atomics). Extend for `move` and the invalidation signal, driven over `MemVfs`.
  `vfsSyncBacking` gets its own unit tests (blob-cache hits, version-on-write,
  trash-on-remove, EROFS passthrough).
- **Playwright (headless, `--no-sandbox`)** per engine: real save/load, assert the
  bulk copy is gone (memory stays flat on a big folder), and that an external
  Filer edit becomes visible in the running guest (live invalidation).

## Risks & open questions

1. **Executor threading** (highest risk for #660): getting its FS onto a blockable
   thread while `js/vfs` stays on main. In scope — detailed in
   **§ Executor: FS on a blockable thread**; the spike grounds the *how*, not
   *whether*.
2. **DOSBox worker port** is a self-contained sub-project (ScummVM is the
   template) — sequence it so it doesn't stall the higher-leverage
   TIC-80/ScummVM/Wine wins, but it ships.
3. **Watchdog / long waits (Wine)** — bounded by keeping the servicer fast; design
   a heartbeat-during-wait if profiling shows it.
4. **Version churn on hot writes** — servicer-side per-path write debounce +
   existing retention policy.
5. **Latency** — explicitly *not* the headline risk (terminal precedent; coarse
   guest IO; range reads; optional cache). Called out only so we measure rather
   than assume.
