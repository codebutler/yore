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
mounts the shared folders (and online YoreNet peers with shared folders appear
in Chooser alongside it as read-only AppleShare servers via
`internal/peer-gateway.ts`). The other way round, a Mac with File Sharing on
appears in **Filer ▸ Neighbors** (the station's client role,
`internal/neighbors-source.ts`). The protocol engine is **AfterTalk** (AppleTalk +
AFP in Swift), built to WebAssembly and vendored as `vendor/aftertalk/aftertalk.wasm`.

## The engine repo

- **Source of record: `codebutler/AfterTalk`** (public). `vendor/aftertalk/build.sh` pins
  `AFTERTALK_REPO` + `AFTERTALK_REF` and runs the repo's own `Embed/build.sh`
  (build, `wasm-opt -Oz`, its four station proofs). The embedder ABI —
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
| Thread | `…/internal/worker.ts`, `client.ts`, `protocol.ts` | Module worker owns the primary station plus any secondary peer-proxy stations behind an in-worker L2 frame switch; page client with death handling. |
| Volumes | `…/internal/volumes.ts`, `desktop-db.ts`, `names.ts`, `types.ts` | Page-side answers to volume calls from the VFS and persistent Desktop DB (`FPOpenDT` / `0x50`–`0x57` in `/Home/Library/appletalk/desktop-db.json`). |
| Service | `…/internal/service.ts`, `wiring.ts`, public `sdk/system/appletalk.ts` | One station, three roles: server, client, and peer gateway; `appleTalkStatus` bus property. |
| AFP client | `…/internal/afp.ts` | Typed client ops over one `request`; per-session queue; traces sizes, never payloads. |
| Neighbors source | `…/internal/neighbors-source.ts` | Discovery, hosts, sessions, volumes, files. Registered by `wiring.ts`. |
| Peer Chooser gateway | `…/internal/peer-gateway.ts` | Exposes online YoreNet peers with shared folders as read-only AFP servers in Chooser (secondary stations inside the worker; own addresses excluded from Mac discovery). |
| UI | `apps/settings-yorenet/sharing-view.ts` | One status line; Help in `apps/settings-yorenet/help.md`, `apps/machines/help.md`. |

## In Yore's own Linux desktop

There the same service runs in the Machines app, wired by
`shell/platforms/linux-share/old-macs.ts`: its port is on the machines' bridge
(`MachineHost.plug`), it is there only while a small Mac is, and it has the server
role alone (no client role, no peer gateway, no Desktop database of the host's).
Its volumes are real folders (`mac-files.ts`), which a VFS that has `whole` gives to
the Macs as disks of their own where the user lets others change them; without
`whole` a volume stays the drop box described here. It does not
write through the files service, which keeps versions: `keepOld` keeps what a fork held in a hidden folder beside the file, and
`settled` (no Mac has the file open for writing any more) deletes that, or puts it in
the Trash when the Mac never closed the file or left it empty. `removeById` goes to
the Trash too. Quitting Machines and its Power Off wait for the writes
(`MachineHost.stored`).

## One station, two roles

- **The station** (worker + LAN port) runs while the network is on and a
  guest is attached, and `STATION_LINGER_MS` after the last guest leaves.
- **The server** starts and stops ON the station with File Sharing; a
  restart (rename, folders) never takes the station down, so a Mac mounted
  in Neighbors stays mounted.
- **The client role** (`ClientRole`) hears `up`, `stopping(lanUp)` (it logs
  out of every Mac first, bounded), `down`, session loss, server attention
  and LAN port changes. A station stop: server stop (ordered, below), then
  the client role, then a bounded frame flush, then the port and worker.

## Rules of the Mac client (the Neighbors source)

- **Only `connect` opens a session.** Discovery is NBP lookups and
  FPGetSrvrInfo; listing, stat, reads, id lookups and the places tree never
  connect. A connect that fails never leaves a handle open.
- **Everything by (volume, directory id, one name)** — the 0x2F–0x3F ops,
  never the path ops (0x24–0x28 split on `/`). A Mac name with `/` is the
  Neighbors segment with `:` (`names.ts` `segmentForMacName` /
  `macNameForSegment`, the server's swap inverted).
- **A Mac is keyed by its AppleTalk address `net.node`** (Machines pins a
  VM's MAC and node hint); the engine reports no hardware address. Two Macs
  NBP lists with one name are told apart by ` (net.node)`. A Mac missing
  three rounds is dropped once a LAN port it was seen with is gone.
- **Rights come from the parent directory's user-access byte** (the high
  byte of the access rights); unknown is not writable; a read-only volume
  never is.
- **Dates are corrected by the server's clock** (FPGetSrvrParms' time,
  read at mount, against the desktop's clock `std/time` `now()`).
- **Bounded:** listings `MAX_LISTING`, `MAX_OPEN_FORKS` read forks closed
  after `FORK_IDLE_MS`, `SESSION_INFLIGHT`/`SESSION_QUEUE` per session,
  transfers ≤ `MAX_TRANSFER`, writes in `WRITE_CHUNK`, files ≤ 2 GB, a
  folder delete ≤ `MAX_DELETE` items.
- **Writes** truncate and rewrite the data fork in place (AFP 2.x has no
  atomic swap: a write cut off leaves the file part-written; a NEW file that
  fails is deleted), then the resource fork, then the Finder info (the
  record's type/creator, else `types.ts` by extension). A save of unchanged
  bytes is not sent.
- **Forks:** records carry `forkLengths.rsrc`; `vfs.readFork` and
  `vfs.copy` fetch it through the source, so a Mac application copied out
  and back keeps its resource fork.

## Rules of the volume host

- **Authorization is decided at use time.** Every op that names an item
  goes through `#resolve` → `#validate` (and every fork op re-validates its
  fork): the record exists by its VFS id, is inside the shared root, nothing
  on the way is hidden, the share is live. Never authorize from the node
  map, a listing cache, or anything the guest can write.
- **What a Mac wrote is stored soon, and never thrown away.** The rule is
  `neighbors/internal/held-writes.ts`, shared with the SMB server; read its
  top comment. In short: stored 2 s after the last write, every 10 s while
  writing goes on, at the close, and at the end of the connection. Old
  contents are kept first (`keepOld`: a version in the history) or, where
  that can't be done, the new ones go into "Letter (incomplete)" beside the
  file until the Mac closes it. That one is the server's only while it lies
  where it was made and as the server last wrote it (`beside-file.ts`): once
  the user moved, renamed, hid or edited it, it is neither written nor
  removed, and another is made. A file that was emptied and not written to
  since is left as it was. A failed store refuses the Mac's next write and
  its close, and the user is told.
- **Every store is validated first** (`#mayStore`), and goes by record id
  (`writeById`/`patchById`/`renameById`/`removeById`), never by a path that
  may now name another record. It says "commit" only when what the VFS
  answered has the size written (else the store fails, miscErr).
- **FPFlush and FPFlushFork do not reach us.** The engine answers them itself
  and has no volume call for them, so the 2 s above is what a Mac gets. It
  has no FPExchangeFiles either: programs save by delete and rename.
- **A stop is ordered** (`VolumeHost.stopping()` then `close()`, both
  before the station closes): with Macs connected and the LAN up, send
  serverStop with a grace (`STOP_GRACE_S`) and the reason as the server
  message — the Mac shows the AppleShare shutdown alert with it — and
  notify the user; otherwise stop at once. During the grace the host keeps
  serving; after it, take nothing new but fork calls. serverStop completes
  only once every volume call is answered (the engine closes each
  session's forks once, in order, after any command in progress), so wait
  while calls run and count the idle window only after the grace. A fork
  the engine closes at a stop is stored like any other, and `close()` stores
  what is still open. The engine's own closes look like the Mac's, so a fork
  that was still being written counts as cut short: the user hears that the
  file may be incomplete. One that had been still for 2 s gets no notice.
  Machines' Power Off waits for `storeMacWrites()`, a few seconds at most.
  Keep the port
  attached until the station's last frames (CloseSess to each Mac) have
  left: a bounded flush, `FLUSH_QUIET_MS`/`FLUSH_MAX_MS`.
- **Ask before cutting a copy off, nowhere else.** Settings calls
  `confirmMacWritesStop()` before turning File Sharing or the network off,
  changing the folders or renaming; it asks only while a Mac is writing a
  file (`VolumeHost.filesBeingWritten`), not for one it merely has open. The notice and the Mac's
  alert happen in the service's stop, so every trigger gets them.
- **serverStart says everything**: guests on (deliberately — sharing has no
  users), no users, every volume guest-open, the engine's session timing.
  Volume flags ask for `VOLUME_FLAG.hostsDesktop` when a `DesktopDb` store is
  attached (icons, APPL bindings and Get Info comments persist in
  `/Home/Library/appletalk/desktop-db.json`, keyed by VFS record id, so no
  `Desktop` file appears in a share and data survives restarts and renames),
  and decline `volumeMove` (the drop box has nothing a Mac may move).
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
  One exception, for the contents only (no delete, rename or move): a file that
  a machine made and the user has not changed since may be saved to again after
  a restart (`neighbors/internal/made-by-machine.ts`, shared with SMB). Only the
  servers write its mark, with the bytes; the mark holds the record's id and
  digests, so a copy or a file the user changed has none that counts. The old
  contents are kept in the history before the first byte is taken, or the write
  is refused (`HeldWrites.mayTake`). A save goes into the file itself only when
  the writing pauses or ends; one that passes 10 MB is refused and the old
  contents are put back. Restoring a version takes the mark off. A pause can't be
  told from the end: after a crash in mid-save the first part may stand in the
  file, with the old contents in the history.
- **A file the user has changed is the user's**, also one a machine made in this
  run (`MachineFiles` remembers what the server stored). Only new contents
  count, not a name, a tag or a colour. The machine can't write, rename or delete
  it any more; what it was saving goes beside it, "(incomplete)", and the next
  write or the close fails.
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
bytes/ms, the engine's log at debug level, per-turn poll timing; the client
path: discovery rounds, server info, `afp <op> <handle> <bytes> <status>
<ms>`, connects (method only), mounts, fork opens, cache hits, session loss)
and `yoreAppleTalk.dump()` (server status, station, Macs with sessions,
mounts, open forks; `yoreAppleTalk.request(op, payload)` for a raw op).
`yore.appletalk.engineTrace="1"` opens the next station at engine log level
0 (every ATP header). `yore.appletalk.listSelf="1"` lists this desktop's
own server in Neighbors — a loopback for driving the client path with no
Mac, never evidence about a Mac. Frames on the wire: `yore.vnet.frameDebug`.

With it off, the console shows only faults: engine lines at warning or
error level except echoes of a volume reply (`AFPVolumeError(resultCode:`)
and "Unsupported AFP command" (`engineLogShown`), and the volume host's own
`warn` — a VFS error or miscErr, a timeout, a dropped write. A Finder's
ordinary refusals (not found, the drop box's access denied, exists) are
the protocol working and stay in the trace.

## Client ops and events

The station is one AppleTalk node that runs both roles on the same port: the
AFP server (when File Sharing is on) and the Neighbors client role
(`neighbors-source.ts` + `afp.ts`, active whenever a guest is attached).
Every client op after `clientConnect` starts with the u32 session handle
`clientConnect` answered. `host_event` carries `responseReady` (0x80),
`sessionLost` (0x81), `serverSessionOpened` (0x82), `serverSessionClosed`
(0x83) and `clientAttention` (0x84): the pump switches on the op (an
unknown or malformed one is a problem line). Server session events feed the
status's `macs`; `sessionLost` and `clientAttention` route to the client role.

Every session is bound to a hardware address the server verifies with an
AARP Request at OpenSess (a System 7.5 guest answers in ~15 ms; the window
is 300 ms). A station back at the same AppleTalk address with another MAC
is refused for 5 minutes — which is why Machines gives each VM a stable MAC
and node hint. pc sees nothing of a refusal (the engine answers the Mac).

(Fixed in `d9785a0` / PR #34: `clientVolumes` decodes `HasPassword` from bit 7
`0x80` per Inside AppleTalk 13-99 instead of bit 0 `0x01` `HasConfigInfo`.
Fixed in `82168b8` / PR #31 + PR #32: `clientConnect` ATP completion by
request bitmap for System 7.5 `OpenSessReply` without EOM, `/` in AFP names,
honouring host volume-call statuses, and replying before `CloseSess`.)

## Tests

`bun test sdk/system/appletalk` — loader pin and records, the volume host
over an in-memory VFS (names, drop box, hardening), the service over doubles,
and `server.test.ts`: the real wasm twice on a simulated segment (server with
the volume host; the module's client ops as the Mac) — discover, guest login,
volumes, enumerate, ranged read, write with a resource fork, rename, delete,
and a read-only volume. `stop.test.ts` runs the same pair over the REAL VFS
(native SQLite store), so the VFS's own write path is under test: a copy
left unfinished at a stop (stored, with a notice), a slow commit running when
serverStop is sent (kept; no deadlock), a grace-period stop (the Mac gets
attention 0xA001 and a copy finished in the grace is kept), and sharing
turned off mid-copy, and a document saved and left open (stored, the save
before it in the history). The in-memory fixture cannot catch a VFS that drops a
write. `service.test.ts` covers the session events, the notice and the
stop payloads; `server.test.ts` checks that only "No User Authent" is
advertised.
`neighbors-source.test.ts` runs the Neighbors source against the engine's
own server (users, guests, a volume password, a Mac-like permissive volume
host `mac-volume.fixture.ts`) through the real composite: discovery,
guest and password logins (each UAM), paging, ranged reads, forks,
writes, rename/move/delete, read-only volumes, shutdown attention, session
loss, no credentials in any log. `afp.test.ts` covers the pure parts and a
hostile server double (counts that lie, endless pages, a skewed clock, `/`
names, a full queue). `concurrent.test.ts` runs the server with two client stations in session
at once and forged AARP probes for one client's address (a second Mac
booting from the same disk state): both sessions keep working and nothing
for the probed node goes to the prober's MAC.
