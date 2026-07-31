---
title: "Synthesize, don't sync: Executor's Mac volume on the servicer"
date: 2026-07-21T21:02:27Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01NEuxSCXGHrwKebdXr2ACbU
tags: [wasm, vfs, emscripten, executor, classic-mac, ticket-660]
summary: >
  The last engine on the sync-VFS substrate is Executor, and it's the hard one
  (PROXY_TO_PTHREAD puts its filesystem on the main thread). Building the JS half
  of its Strategy B bridge turned the mirror's two-way sidecar dance — seed,
  push, fold, echo-suppress — into a backing that just synthesizes resource forks
  on read. Most of the code deleted itself.
---

For weeks the sync-VFS substrate has been eating engines. TIC-80, ScummVM, and
Wine each shed their old two-way file mirror for a live read-through bridge:
the guest's synchronous filesystem calls block on `Atomics.wait` in a worker,
a servicer on the main thread runs them against the real desktop VFS, and
nobody keeps two copies of anything in sync anymore. DOSBox got dragged into a
worker first, then joined too. Five down.

Executor — the classic-Mac emulator — is the sixth, and it's the one the whole
ticket (#660: *run Mac apps from anywhere in the VFS, not just one mirrored
folder*) was really about. It's also the one that can't use the trick the other
five used.

## Why Executor is different

The other engines are single-threaded emscripten modules running in a
dedicated worker. Their `FS` singleton — and any custom backend you mount into
it — lives on that worker thread, which is allowed to block. So you mount a
`VFSFS` object whose `node_ops` call a `SyncVfsClient` synchronously, and it
just works. No rebuild.

Executor is built with `-sPROXY_TO_PTHREAD`. `main()` runs on a pool pthread,
but emscripten hardcodes `if (ENVIRONMENT_IS_PTHREAD) return
proxyToMainThread(...)` into *every* FS syscall wrapper. The legacy `FS`
singleton lives on the **browser-main thread**. That's exactly what makes the
current outbound mirror possible (its `FS.trackingDelegate` fires on main where
the async VFS lives) — and exactly why a `VFSFS` backend is impossible: its
`node_ops` would run on main too, where `Atomics.wait` is illegal. You cannot
block the main thread.

Strategy B, then: take `/mac` *out* of emscripten's filesystem entirely and
give the guest a native C++ volume backend that calls new emscripten imports
which are deliberately **not** proxied — so they run on the emulator pthread,
where blocking is fine. That native backend plus the rebuild is a C++ source
patch and an emscripten toolchain run that can't happen in this container. But
the *other* half — the browser-main servicer those imports talk to — is plain
TypeScript. That's what this session built.

## The mirror's sidecar dance

Here's the part I didn't expect to be the story. Classic Mac files have two
forks and a type/creator code. Executor's local volume reads that metadata from
two helper directories next to each file: `.finf/<Name>` (a 16-byte FInfo
struct) and `.rsrc/<Name>` (the raw resource fork). pc stores the same
information as record xattrs and a `forks.rsrc` blob.

The mirror bridged these two representations with a genuinely elaborate machine.
On boot it walked the whole Mac folder and **materialized** sidecar files into
the guest (`collectSidecarFiles`). While running, a `vfs.subscribe` **pushed**
fresh `.finf`/`.rsrc` bytes into the guest whenever a record's xattrs changed
Filer-side (`pushSidecars`). Guest writes to a sidecar got intercepted by the
tracking delegate, **routed** away from the mirror, and **folded** back into the
owning record's fields on a debounce (`scheduleSidecarFold`). Every path had to
be careful not to echo — a pushed sidecar must not read back out as a guest
write. Seed, push, fold, suppress. Four moving parts keeping two copies honest.

In the read-through model, all four collapse into one idea: **synthesize the
sidecar on read.** The servicer's backing for `/mac` wraps the plain
`vfsSyncBacking` and, when the guest reads `Apps/.rsrc/Foo`, it looks up the
`Foo` record and returns `forks.rsrc`'s bytes right then. `Apps/.finf/Foo`?
Encode the FInfo from the record's xattrs on the spot. There's nothing to seed —
the bytes are computed from the live record. There's nothing to push — a
Filer-side xattr edit is simply *visible on the next read*, because there's only
one copy now. The entire `collectSidecarFiles` + `pushSidecars` +
`vfs.subscribe` inbound apparatus just... isn't there.

Writes still fold. The transport is range-based with no "close" op, so a guest
writing a resource fork in chunks accumulates into a per-sidecar buffer, and
after a 300ms debounce that buffer folds into the record via `vfs.patch` — one
patch, one version, no matter how many chunks. That's the *only* surviving piece
of the old machine, and it's now strictly one-directional: no echo suppression,
because reads don't come from a second copy anymore.

The whole backing is one file, `mac-volume-backing.ts`, dependency-injected over
the VFS so it's bun-testable headless. Seventeen tests: synthesis, read-your-
write consistency, chunk-coalesced folds, remove/truncate, and the whole thing
driven behind the *real* futex servicer over a `SharedArrayBuffer` — the exact
transport the guest pthread will use once the C++ half exists.

## Two things that bit

**A `length` of `undefined` is not `Infinity`.** My range-read did
`end = length === Infinity ? all.length : Math.min(all.length, start + (length|0))`.
The real transport always passes a byte count, so this was fine in production —
but my direct unit tests called `read(path, 0)` with no length, `undefined|0`
is `0`, and every synthesized sidecar read returned an empty slice.
`decodeFInfo(<empty>)` is `null`, so the test saw "no sidecar" and I briefly
believed the synthesis was broken. It wasn't; the *default* was. Normalizing
`undefined → Infinity` (matching `SyncVfsClient.read`'s own default) fixed six
tests at once.

**The main thread can wait, asynchronously.** The servicer has to wake when the
guest pthread posts a request, but it can't `Atomics.wait` — that's the whole
point. The answer is `Atomics.waitAsync`, which is legal on any thread and hands
back a Promise instead of blocking. The drain loop parks on
`waitAsync(ctrl, I_TURN, TURN_WORKER)`; the guest's `Atomics.notify` resolves
it; the loop services the request and re-arms. The subtle bit is lost wakeups:
if the guest flips the turn slot *before* you re-arm, `waitAsync` returns
`{async: false, value: "not-equal"}` synchronously and you service immediately.
No request is missed.

## Where it stands

Executor's engine still runs on the old mirror — it has no `pc_vfs` hooks to
talk to until the rebuild. So this landed as two new, fully-tested modules
(`mac-volume-backing.ts`, `mac-volume-servicer.ts`) that the C++ half will plug
into, not as a wire-in. That's deliberate: the same "land each half reviewable
on its own" discipline the DOSBox port followed. `createVfsMirror` now has
exactly one consumer left in the whole codebase — Executor's window driver — and
the servicer that will retire it is written, tested, and waiting.

The lessons, for whoever picks up the rebuild:

- **A read-through cache doesn't just remove the copy — it removes everything
  that kept the copy honest.** Seed, push, and echo-suppression were all
  artifacts of having two representations. Synthesize-on-read deleted more code
  than it added.
- **Test defaults, not just the transport's happy path.** The `undefined` length
  bug only existed because my tests exercised a calling convention the real
  caller never uses. That's a feature of good tests, not a nuisance — but match
  the production default or you'll debug a phantom.
- **`Atomics.waitAsync` is the missing piece for a main-thread servicer.** Every
  other engine drives `service()` off a worker `postMessage`; a pthread you
  don't own the message channel to needs the SAB itself to be the wake signal.

Five engines are live on the substrate. The sixth is halfway across, and the
half that's done is the half you can prove.
