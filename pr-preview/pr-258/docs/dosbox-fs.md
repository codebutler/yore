# DOSBox C: drive ⇄ VFS — sync model and the passthrough-driver decision

> Decision record for issue #115 ("true synchronous FS driver / live VFS
> passthrough"), follow-up to the DOSBox app (#113). TL;DR: **the mirror
> stays; the full synchronous passthrough driver is not worth the rebuild.**
> What #115 actually wanted day-to-day — Filer changes visible to a live DOS
> session — is implemented without any rebuild as a two-way live mirror.

## What's implemented (as of this doc)

The persistent C: drive is an in-memory (MEMFS) copy of `/Home/Library/DOS`,
kept live-synchronized in **both** directions:

- **Boot:** the folder is read recursively and seeded onto C: before DOS
  starts (`loadFolder` in `js/apps/dosbox/index.js`).
- **Outbound (DOS → VFS):** the emscripten `FS.trackingDelegate` reports every
  write/delete/rename; changes are coalesced and flushed to the VFS on a
  600 ms debounce, plus a final capture-and-flush on reboot/quit.
- **Inbound (VFS → DOS), new for #115:** while a persistent session runs, a
  `vfs.subscribe("/Home/Library/DOS", …)` mirrors external changes (Filer
  drops, renames, deletes, edits) into the live MEMFS on the same debounce.
  DOS sees the file on its next directory read — no reboot. Folder moves are
  seeded as whole subtrees (children of a moved folder get no notifications
  of their own); a byte-compare skips files that already match.
- **Drive-cache rescan:** DOSBox's `mount c .` caches the host directory
  listing, so a file added to MEMFS after mount is invisible to `DIR`/open
  until a `RESCAN`. After applying inbound changes we queue one via the
  js-dos shell-input seam (`ci.shell("rescan")` — `rescanDrive()` in
  `engine.js`). It executes at the next `C:\>` prompt: immediately when the
  shell is idle, deferred until program exit when one is running (same
  semantics as swapping a floppy mid-game).
- **Echo suppression, both directions:** our own VFS writes sit in a
  `selfEcho` set for the duration of the call (VFS notifications fire
  synchronously inside `write`/`remove`), so the inbound subscription ignores
  them; inbound MEMFS writes run with the trackingDelegate suppressed
  (`suppressTracking` in `engine.js`), so they don't flush back out.

What this does **not** change: C: is still a full in-memory copy, and boot
still pays one full read of the folder.

## Why not a true synchronous passthrough driver

A real custom emscripten FS backend whose ops hit the VFS directly is blocked
on sync-vs-async: DOSBox calls FS ops synchronously mid-emulation; the VFS is
IndexedDB-backed and returns Promises. Bridging that requires one of:

1. **Asyncify** — the vendored `wdosbox` has Asyncify compiled in, but js-dos
   6.22 exposes no seam to register an Asyncify-backed FS, so this needs a
   custom `wdosbox` build plus a hand-written FS layer on
   `Asyncify.handleSleep`. Suspend/resume on *every* disk op is slow and
   deadlock-prone in tight I/O loops (DOS programs poll files constantly).
2. **Worker + SharedArrayBuffer + Atomics** — run DOSBox in a worker and
   block its sync FS calls on `Atomics.wait` while the main thread services
   the VFS (the Terminal's WASI futex-bridge shape). Also a custom build:
   the vendored 6.22 build is single-threaded and main-thread-only.

Both paths mean rebuilding `wdosbox` with emscripten (not in the dev/cloud
container; the js-dos 6.22 branch's build is dated) and writing C/glue —
weeks of effort. The payoff would be (a) no boot seed and (b) no memory
copy. For the drive sizes this app realistically hosts (DOS-era folders,
tens of MB at the extreme), neither limitation bites: boot seeding is
sub-second and the memory copy is small against the wasm heap DOSBox
already allocates. The one user-visible limitation — one-way liveness —
is now fixed by the inbound mirror above. **Decision: keep the mirror.**

Re-evaluate if either happens:
- **js-dos v8 migration.** v8 is maintained and has a different FS/
  persistence model; if the app ever moves to it, revisit whether its FS
  seam makes passthrough (or at least lazy mounting) cheap. That's a
  re-vendor + API rewrite decision in its own right, not an FS tweak.
- **Genuinely large drives** (hundreds of MB) become a real use case and
  boot-seed time / memory pressure is observed, not hypothetical.

### Why not the "lazy seeding" middle step either

The issue floated on-demand seeding (read a file from VFS into MEMFS only
when DOS first opens it) to cut boot cost. That founders on the same
blocker: the *open/read happens synchronously* inside the emulator, so the
lazy fetch would need the very sync-over-async bridge the full driver
needs. Lazy seeding without a rebuild isn't possible; with a rebuild you'd
build the real driver instead.

## Pointers

- `js/apps/dosbox/engine.js` — boot, trackingDelegate, inbound mutation
  helpers (`writeCFile` / `mkdirC` / `removeCPath`, tracking-suppressed).
- `js/apps/dosbox/index.js` — seed, outbound flush, inbound subscription
  (`installInboundSync` / `applyInbound`), echo suppression.
