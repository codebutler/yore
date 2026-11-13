---
paths:
  - "sdk/system/appletalk.ts"
  - "sdk/system/appletalk/**"
  - "vendor/aftertalk/**"
  - "shell/appletalk-trigger.ts"
---

# AppleTalk — the engine's repo is the source of record, and no guest detection

The desktop is an AppleShare file server on the Yore LAN: a classic Mac in
Machines (System 7.5 on Basilisk II) sees it in **Chooser ▸ AppleShare** and
mounts the shared folders. The protocol engine is **AfterTalk** (AppleTalk +
AFP in Swift), built to WebAssembly and vendored as `vendor/aftertalk/aftertalk.wasm`.
The plan is `docs/superpowers/plans/2026-11-12-aftertalk-appletalk-neighbors.md`.

## The engine repo

- **Source of record: `codebutler/ClassicShare`** (private; to be renamed
  `codebutler/AfterTalk` and made public). `vendor/aftertalk/build.sh` pins
  `AFTERTALK_REPO` + `AFTERTALK_REF` and runs the repo's own `Embed/build.sh`
  (build, `wasm-opt -Oz`, its two-station proof). The embedder ABI —
  imports, exports, records, ops — is that repo's `Embed/README.md`.
- **Fork-first.** AppleTalk/AFP behaviour, the record format and new volume
  calls are fixed in that repo (a branch and a PR there, with a test), then
  `AFTERTALK_REF` is bumped and the wasm rebuilt. Never patch the engine in
  pc; there is no `vendor/aftertalk/patches/` and there must not be one.
- **Nothing Yore-specific in the engine repo** — not in code, comments,
  tests or commit messages. It is a standalone AppleTalk stack with an
  embedder ABI; Yore is "an embedder" there.
- Never contact any upstream project (netatalk, swift-binary-parsing, …).

## No guest detection, no driving the guest

- The station is one more port on the LAN (`vnet.addHostPort`); vnet reads
  no ethertype for it and nothing in vnet knows AppleTalk.
- Nothing checks which guest is running. The service starts when ANY guest
  attaches (`shell/appletalk-trigger.ts`) and answers whoever asks.
- Never click, type or otherwise drive the Mac from product code. Settings
  a Mac needs (AppleTalk Active, File Sharing) belong in the guest disk image,
  not in host keystrokes. Driving the guest by hand through agent-browser to
  verify a change is fine; it never becomes product code.

## Where the pieces live

| Piece | File | Notes |
|---|---|---|
| Engine | `vendor/aftertalk/` | `build.sh`, `SOURCE.md` (commit, size, sha256), `aftertalk.wasm`. |
| Loader | `sdk/system/appletalk/internal/wasm.ts` | Typed imports + a minimal WASI shim through the realm's wasm host. `wasm.test.ts` pins the exact import and export lists. |
| Records | `…/internal/records.ts` | The ABI's record codec. |
| Run loop | `…/internal/station.ts` | Turns: hand in input, `at_poll`, take responses, schedule by `at_poll`'s answer. Never calls into the module from an import. Shared by the worker and the tests. |
| Thread | `…/internal/worker.ts`, `client.ts`, `protocol.ts` | Module worker owns the instance; page client with death handling. |
| Volumes | `…/internal/volumes.ts`, `names.ts`, `types.ts` | Page-side answers to volume calls from the VFS. |
| Service | `…/internal/service.ts`, `wiring.ts`, public `sdk/system/appletalk.ts` | When to run; `appleTalkStatus` bus property. |
| UI | `apps/settings-yorenet/sharing-view.ts` | One status line; Help in `apps/settings-yorenet/help.md`, `apps/machines/help.md`. |

## Rules of the volume host

- **Authorization is decided at use time.** Every op that names an item
  goes through `#resolve` → `#validate` (and every fork op re-validates its
  fork): the record exists by its VFS id, is inside the shared root, nothing
  on the way is hidden, the share is live. Never authorize from the node
  map, a listing cache, or anything the guest can write.
- **Only a validated forkClose writes**, and by record id
  (`writeById`/`patchById`/`renameById`/`removeById`), never by a path that
  may now name another record, and it says "commit" only when what the VFS
  answered has the size written (else the close fails, miscErr).
- **A stop is ordered** (`VolumeHost.stopping()` then `close()`, both
  before the station closes): take nothing new but fork calls; send
  serverStop and wait while volume calls are still running — the engine
  ends each session by closing its forks one at a time, awaiting each
  commit, so a fixed deadline cuts writes off; keep the port attached until
  the station's last frames have left (the engine sends each Mac a CloseSess
  as it stops: a bounded flush, `FLUSH_QUIET_MS`/`FLUSH_MAX_MS`), so a Mac
  disconnects at once instead of after its 2-minute session timer; drain
  what was handed in; release the rest (a dropped dirty write is a console
  warning). The
  engine closes each still-open fork twice at a stop; the second close of
  a released handle is answered as done.
- **A guest is untrusted input.** Every Mac name becomes a path only through
  `childPath()` (valid Mac name, one plain segment, no leading '.');
  existence before a create or rename is asked of the VFS (`stat` + a fresh
  listing), never of the listing cache; sizes, offsets and counts from the
  wire are bounded before allocating (`MAX_FORK_BYTES`,
  `MAX_BUFFERED_BYTES`, `MAX_OPEN_FORKS`; 64-bit fields beyond
  `Number.MAX_SAFE_INTEGER` are refused by `RecordReader`).
- **The write rule is sharing's**, the drop box of
  `neighbors/internal/host.ts`: new files directly inside a shared folder;
  nothing that was there may be changed. Don't invent a per-folder setting.
- **Mac metadata uses the desktop's existing fields**: `macType`,
  `macCreator`, `finderFlags`, `forks.rsrc`. Finder flags (Invisible
  included) live only in `finderFlags`; the VFS's own `hidden` is the host's
  decision — hidden records are never listed to a Mac and a Mac can never set
  or clear `hidden`.
- **Calls are serialized** (one at a time per server run) and each is
  bounded by `CALL_TIMEOUT_MS`, so caps are checked with nothing in flight.
- **Finder housekeeping** on things the Mac does not own (it stamps the
  folder it copies into) is acknowledged and nothing is kept: refusing it
  makes the System 7.5 Finder abandon the copy with a disk error.

## Debug

`localStorage["yore.appletalk.debug"]="1"` → `[appletalk]` lines across the
pipeline (state, worker, requests, every volume call with op/path/status/
bytes/ms, the engine's log at debug level, per-turn poll timing) and
`yoreAppleTalk.dump()`. Frames on the wire: `yore.vnet.frameDebug`.

With it off, the console shows only faults: engine lines at warning or
error level except echoes of a volume reply (`AFPVolumeError(resultCode:`)
and "Unsupported AFP command" (`engineLogShown`), and the volume host's own
`warn` — a VFS error or miscErr, a timeout, a dropped write. A Finder's
ordinary refusals (not found, the drop box's access denied, exists) are
the protocol working and stay in the trace.

## Client ops and events

Yore runs only the server role, but the module is one AppleTalk node that
can also hold client sessions (the headless tests use them as the Mac).
Every client op after `clientConnect` starts with the u32 session handle
`clientConnect` answered. `host_event` carries `responseReady` (0x80) and
`sessionLost` (0x81): the pump switches on the op; a `sessionLost` is a
debug log line, since Yore opens no sessions of its own.

## Tests

`bun test sdk/system/appletalk` — loader pin and records, the volume host
over an in-memory VFS (names, drop box, hardening), the service over doubles,
and `server.test.ts`: the real wasm twice on a simulated segment (server with
the volume host; the module's client ops as the Mac) — discover, guest login,
volumes, enumerate, ranged read, write with a resource fork, rename, delete,
and a read-only volume. `stop.test.ts` runs the same pair over the REAL VFS
(native SQLite store), so the VFS's own write path is under test: a fork
left open at a server stop, written over an earlier one, and slow commits
in a row. The in-memory fixture cannot catch a VFS that drops a write.
`concurrent.test.ts` runs the server with two client stations in session
at once and forged AARP probes for one client's address (a second Mac
booting from the same disk state): both sessions keep working and nothing
for the probed node goes to the prober's MAC.
