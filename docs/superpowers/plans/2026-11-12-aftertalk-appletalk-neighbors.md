# AfterTalk in the browser: classic Macs in Neighbors

**Issue:** #2695
**Status:** Phase 2 (Yore in the Chooser) shipped (#2413, #2422, #2423); Phase 1 (Classic Macs in Neighbors / AFP client) remains unbuilt and is tracked in #2695.

> **Status as of the Neighbors-source PR (2026-11-13; this block is
> current, the ones below and the sections after them are history).**
>
> Built (Phase 1, pc side complete):
> - One station, two roles: the station runs while a guest is on the LAN
>   (30 s linger); the AppleShare server starts and stops on it with File
>   Sharing; the client role (`appletalk/internal/neighbors-source.ts`)
>   discovers Macs (NBP AFPServer + Workstation), lists them in Filer ▸
>   Neighbors with a classic-Mac glyph, connects (guest; 2-Way Randnum,
>   Randnum, clear text), mounts volumes (volume passwords), lists, reads
>   (ranged, resource forks), writes (truncate-and-rewrite, forks, Finder
>   info), mkdir/rename/move/delete, by (volume, dir id, name) only.
>   A Mac with File Sharing off is listed with how to turn it on. `afp://`
>   links, Help, debug, headless tests against the engine's own server.
> - Measured against a real System 7.5 Mac: discovery, server info, the
>   File-Sharing-off panel, the sign-in sheet, drop after shutdown, reload.
> - Loopback (Yore's own server through the client path, a debug flag):
>   mount, list, Text, Quick Look, a 5 MiB copy out (8.4 s, no long task),
>   a write, Eject (session released).
>
> Blocked on the engine (client side, reported with traces):
> - **clientConnect to a real System 7.5 Mac times out**: its OpenSessReply
>   has no EOM and the ATP assembler waits for EOM. Nothing past
>   discovery works against a real Mac until it is fixed and re-vendored;
>   the fix is in progress on the engine repo.
> - clientVolumes' HasPassword is read from bit 0 (should be bit 7).
>
> Remains: re-run the real-Mac steps (connect, volumes, reads, writes,
> forks round trip, both directions at once, shutdown attention) once the
> engine fix is vendored.

> **Status as of the engine-server-features PR (2026-11-13).**
>
> Done:
> - Phase 2 (Yore in the Chooser) ships: the AFP server runs on the
>   vendored engine at `35fc66c` (`vendor/aftertalk/SOURCE.md`).
> - Sessions are bound to a verified hardware address. Measured against
>   System 7.5 in Machines: the Mac answers the server's AARP Request in
>   13–16 ms; OpenSess is answered ~305–316 ms after it arrives (the
>   engine's 300 ms window). Stable per-VM MACs and node hints (#2419)
>   make restart-and-reconnect and a second VM connect at once.
> - The Finder's desktop database is kept by the engine (Yore declines
>   the dt host calls), so no `Desktop` file is made in a share.
> - Connected Macs are reported (session events) in Settings; a stop with
>   Macs connected sends the AFP shutdown attention with the reason and a
>   2 s grace, and the user gets a notice; Settings asks first only when a
>   Mac is copying a file in. A copy the stop cuts off is removed whole.
> - Two Basilisk II VMs run at once and both mount the share.
>
> Remains:
> - Phase 1 (the Mac in Neighbors, the AFP client) — not started; the
>   engine's client ABI (0x20–0x3F) is now complete for it.
> - Engine reports from this PR: names with `/` refused (a Yore `:`);
>   `HostVolume` ignores a failed `volumeInfo` reply's status; an
>   in-progress command's reply is lost when a stop closes its session.
> - Persistent desktop database (host dt calls keyed by VFS record id) if
>   Mac users need icons/comments to outlive a server run.

**Goal.** Boot a classic Mac in Machines and it appears in Filer ▸ Neighbors, like
a YoreNet peer. Open it, see its shared volumes, copy files out (later: in). Second
half: the Yore desktop appears in the Mac's Chooser as an AppleShare server.

The mechanism is AfterTalk (AppleTalk + AFP, pure Swift) compiled to WebAssembly and
attached to the virtual LAN as one more station that speaks EtherTalk.

## 1. Decisions (settled 2026-11-12)

1. **Bridged.** No network-mode setting. Every guest with a NIC is already a port
   on the one vnet LAN; the plan only verifies that and shows a read-only
   "Network: Yore LAN (bridged)" line in VM details.
2. **Direction.** Yore in the Chooser first (Yore is the AFP server), then the Mac
   in Neighbors (Yore is the AFP client). Flipped after spike C (§8). Sections
   7.1/7.2 and the PR table in §10 are still written in the old order; read 7.2
   and PR 9 as coming first.
3. **The repo.** Rename `codebutler/ClassicShare` to `codebutler/AfterTalk` and make
   it public, before PR 1. Check the tree for anything that should not be public
   first (test-server addresses and passwords in `AGENTS.md`, the vendored Apple
   PDFs under `Documentation/`, the third-party `avpn` driver sources).
4. **Guest disk image.** Replace the vendored `System-7.5.HD.dsk` with a prepared
   image (§8).
5. **No AppleTalk-specific switch.** Spike B found the bridge already switches
   every protocol; nothing to fix (§5).
6. **Transports.** EtherTalk first; AFP over TCP as a small add-on; LocalTalk
   (serial) is out of scope (§5a).

## 2. What exists today (measured, with sources)

### AfterTalk (`codebutler/ClassicShare` @ `c85c191`)

- ~36k lines of Swift in `Libraries/`: `Utilities` 4.5k, `Shared` 1.2k,
  `AppleTalkCore` 3.6k, `AFPProtocol` 9.1k, `AFPSession` 1.2k, `AFPServer` 3.3k,
  plus `SMBServer` 9.7k and `WebDAVServer` 3.3k, which this plan does not use.
- Client and server (`aft afp connect` / `aft afp serve`) are well tested against
  real classic Macs (per Eric, 2026-11-12), so protocol correctness is not a risk
  here; the risks are the wasm build, the guest image and the pc integration.
- It already has the right seams:
  - `AppleTalkDatagramIO` / `AppleTalkFrameIO` (`AppleTalkCore/AppleTalkIO.swift`):
    DDP and raw-frame I/O as protocols.
  - `RawEthernetIO` (`NIO/RawEthernetIO.swift`): the raw device. It requires
    `fileDescriptor: Int32` for NIO's selector. **That requirement is what a wasm
    port replaces.**
  - `AFPTransport`, and `AppleTalkTransport(ioFactory:)`, which takes an injected IO.
  - `AFPServerVolume` (protocol) with a `FileManager`-backed local implementation.
  - NBP build/parse, AARP cache, DDP, ATP, ASP client and server, AFP client,
    UAMs: No User Authent, Cleartxt Passwrd, Randnum Exchange, 2-Way Randnum.
- What ties it to a host OS:

  | Dependency | Where | wasm answer |
  |---|---|---|
  | `NIOPosix`, `NIOCore`, `NIOConcurrencyHelpers`, `Dispatch` | `AppleTalkCore/NIO/*`, `DSI/NIODSIFrameTransport`, SMB, WebDAV | exclude; new non-NIO frame channel |
  | `Darwin`/`Glibc`, BPF, AF_PACKET, `SystemConfiguration` | `BPFDevice`, `AFPacketDevice`, `Platform/*`, `LocalAppleTalkService`, UDP tunnel | exclude; host-injected device |
  | `PlatformFactory.macAddress(for:)` called from `AppleTalkAddressAcquirer` and both IO classes | `AppleTalkCore` | MAC comes from the injected device |
  | `CommonCrypto` (DES) | `DESEncryptor` | none needed: the `#else` branch is a pure-Swift DES (`performDES`) |
  | XPC | `Shared/XPC/*`, `AFPProtocol/Transport/XPC*` | none needed: already `#if os(macOS)` |
  | `Security` (random) | `RandNumAuth` | `SystemRandomNumberGenerator` |
  | `os.log` | `DSISession`, NIO DSI | swift-log only |
  | `FileManager`/`FileHandle` | `AFPServerVolume` local impl, `FileTypeDetector` | host-backed volume (phase 2) |
  | `CoreGraphics`/`ImageIO` | `MacIconParser` | exclude |
  | `swift-binary-parsing` (branch `main`, experimental `Lifetimes`) | `Utilities`, `AFPProtocol`, `AFPServer` | **unknown on WASI — spike A** |

### pc

- **Basilisk II is the only classic Mac with a NIC.** It hands full Ethernet frames
  to the host (`basilisk-worker.ts:449`, patched so every destination is forwarded)
  and joins vnet with `addPort` (`apps/machines/backends/basiliskii.ts:209`). The
  engine's send filter has an AppleTalk-broadcast case, but nobody has measured
  the guest emitting or receiving EtherTalk here (spike C).
  Mini vMac has no NIC (`minivmac.ts:82`), so System 6 is out of scope.
- **vnet is an lwIP bridge with 8 pooled taps.** Non-IP frames pass the address
  learner untouched (`addr-learn.ts:107`) and reach the bridge. It switches
  unicast, multicast and non-IP frames between guest ports (spike B, §5; the old
  "not switched" note in `bridge-unicast.test.ts` was a test artifact). Services
  are TCP/UDP only; a station joins as a port.
- **`/Neighbors` is one backend** (`netFS`, `sdk/system/neighbors.ts:139`) bound to
  the YoreNet roster. No provider seam. It has no `readBlob`; bodies ride in
  records. Filer, the places tree and the indexer special-case the mount.
- Nothing in the tree mentions AARP, EtherTalk, netatalk or AfterTalk.

## 3. Spikes first (each can stop or reshape the plan)

**A. Does the core compile to wasm, and how big is it?** In ClassicShare, build
`Utilities` + `Shared` + `AppleTalkCore` (less NIO, BPF, Platform) + `AFPProtocol`
(less NIO DSI) + `AFPSession` for `wasm32-unknown-wasi` with the Swift 6.2 wasm SDK.
Report:
- whether `swift-binary-parsing` builds (if not: pin a tag that does, or replace
  its ~16 import sites with the hand-rolled decoder `AFPBinaryDecoder` already is);
- binary size, raw and brotli, with Foundation vs `FoundationEssentials`;
- how actors, `Task.sleep` and `AsyncStream` are driven in a worker with no
  threads (a reactor export the host calls each turn, vs JavaScriptKit's event
  loop — prefer the first: pc's Wren loader is typed TypeScript with no generated
  glue, and this should match);
- a headless proof: feed a captured NBP LkUp-Reply frame in, get a server out.

Stop condition: no build without rewriting more than the I/O layer, or a binary
over ~25 MB brotli. Fallback then is a TypeScript port of the client half
(NBP/AARP/DDP/ATP/ASP/AFP client is ~10k of the 36k lines) with the Swift tests
as the conformance suite. That is a different project; decide it then.

**B. The bridge — done.** It already switches unicast, multicast and non-IP frames;
findings in §5.

**C. Is the guest ready?** Boot the vendored System 7.5 image, read the state from
the screen: is the Network control panel present, is EtherTalk selectable, does
Sharing Setup start File Sharing, does the Mac then send NBP for `AFPServer`? Use
the `aft talk discover` equivalent from spike A against a capture of the guest's
frames (debug flag in §5). This says how much of §8 is needed. AfterTalk's own
notes list working EtherTalk test guests ("Mac7", "Mac9" on `vmenet0`), so the
client is proven against real System 7 and 9 file servers; only this guest is not.

## 3a. Spike A result: the core builds for wasm (2026-11-12) — go

Clone `/tmp/claude/spike-a/AfterTalk`, branch `spike/wasm`, 5 local commits on
`c85c191`, not pushed; reproduce with `Embed/test/README.md`.

- **Builds** with swift.org Swift 6.4.2 + its wasm SDK, `wasm32-unknown-wasip1`,
  reactor. Only the I/O layer and build guards changed (109 files, +1544 −55; most
  are 5-line import blocks). `swift-binary-parsing` builds on WASI unchanged.
- **Size:** 2.21 MB brotli (8.5 MB after `wasm-opt -Oz`) on FoundationEssentials;
  12.2 MB brotli with full Foundation (ICU data). The small figure needs an
  ~8-line patch or fork of `swift-binary-parsing`, whose `public import
  Foundation` drags ICU in.
- **Concurrency:** plain WASI + our own typed loader works, no JavaScriptKit. Tasks
  run on a `ReactorExecutor` installed through Swift's *experimental*
  custom-executor interface; `at_poll()` returns ms to the next timer. The host
  frame device must suspend (parked continuation), not poll. Imports: three
  `aftertalk.*` functions + WASI (only clock, random, environ are called).
- **Headless proof (Node):** AARP probe, address claim, NBP lookup
  `=:AFPServer@*` out; a canned LkUp-Reply in; server reported. Self-test 13/13,
  including the pure-Swift DES against known answers.
- **Bug found:** swift-foundation's MacRoman encoding is wrong off Darwin (é →
  `BC`, not `8E`); `MacRomanCodec` is now table-driven everywhere.
- **Not run:** ATP, ASP, AFP client login/listing, and the whole server — compiled
  in, not exercised under the reactor.
- **Caveat:** native SwiftPM was already broken at `c85c191` on Swift 6.4.2 (macOS
  XPC files), so `AFPProtocol`/`AFPSession` and the test suites did not run
  natively before or after the changes.

Work the real ClassicShare PR needs, in order: get the native build and tests
green on 6.4.2 (pre-existing); fork/pin `swift-binary-parsing`; decide on the
experimental executor and pin the toolchain in CI; replace the `String(format:)`
shim (44 sites) and shim `NSError`; run an AFP login + listing and the server over
the reactor against a real Mac; build the request/response ABI; browser WASI shim.

## 4. Architecture

```
Basilisk II guest ──frames──▶ vnet.addPort ──▶ learning bridge (any protocol) ──▶ lwIP gateway
                                                   │  ▲
                                 vnet.addPort      ▼  │   (one more port)
                                         appletalk worker (aftertalk.wasm)
                                                   │
                                 sdk/system/appletalk  (stations, sessions)
                                                   │
                         Neighbors source ─▶ /Neighbors/<Mac name>/<volume>/…
```

Tiers, per `platform-layering.md`:

| Piece | Home | Notes |
|---|---|---|
| Engine | `vendor/aftertalk/` | `build.sh`, `SOURCE.md`, `LICENSE`, `aftertalk.wasm`. No patches dir. |
| Loader | `sdk/system/appletalk/internal/wasm.ts` | typed imports/exports, pinned by a test like `sdk/wren/wasm.test.ts` |
| Worker | `sdk/system/appletalk/internal/worker.ts` | module worker; owns the wasm, all sessions |
| Service | `sdk/system/appletalk.ts` | one per machine; stations as a bus property; lazy |
| Station port | `sdk/system/vnet.ts` `addHostPort` | one dedicated tap beside the pool; no protocol knowledge in vnet |
| Neighbors source | `sdk/system/neighbors/internal/sources.ts` + `appletalk-source.ts` | provider seam |
| Machines | `apps/machines/` | details line only; knows nothing about AppleTalk |

Rules that bind the design:
- **Nothing generic learns which guest is running.** The bridge forwards by MAC
  alone, the service matches NBP entity types. No Basilisk or System 7 check anywhere.
- **No driving the guest.** EtherTalk and File Sharing are properties of the disk
  image, never clicks or keys sent by the host.
- **Off the main thread.** AFP parsing, DES and file transfer run in the worker;
  the page holds a thin async client and receives file bytes as transferables.
- **Unbound means loud.** The native host has no vnet; the service reports
  "unavailable" there and the Neighbors source lists nothing, with a logged reason.

## 5. The LAN: it already switches (spike B, 2026-11-12)

**No bridge fix is needed.** The "doesn't switch unicast" finding came from how
`bridge-unicast.test.ts` is built: it sends to `MAC_B`, which is also tap B's own
hardware address. lwIP's `bridgeif_input` delivers a unicast for the bridge's or
any port's own address to the CPU only (`bridgeif_is_local_mac`,
`lwip/src/netif/bridgeif.c:226–246`). Everything else goes by the forwarding
database, or floods when unknown; ethertype is never inspected. vnet's taps sit at
`52:54:00:cb:02:01–08` (`vnet.ts:459`) and guests transmit from their own MACs, so
guest↔guest unicast is switched today. (#710's case was a slirp answering as its
tap's own address.)

Measured on the current vendored wasm (`bridge-switching.test.ts`,
`bridge-vnet-l2.test.ts`, local commit `b64ea94dc` in the spike worktree
`/Users/eric/Code/pc/.claude/worktrees/agent-aa47d4a0be8a75ded`):

| Case | Result |
|---|---|
| known unicast A→B | reached B only (switched, not flooded) |
| unknown unicast | flooded to B and C, not back to A |
| multicast `09:00:07:ff:ff:ff` | reached B |
| 802.3 + SNAP DDP and AARP, unicast | reached B, bytes intact |
| broadcast | flooded |
| gateway ARP / ICMP | answered, nothing leaked to B |
| destination = a tap's own address | to the CPU, not the port (by design) |
| through real `vnet.enable` + `addPort`, two Basilisk-shaped guests | AARP multicast and SNAP DDP unicast both arrived |

From code, not measured: flooded multicast also reaches lwIP, which drops unknown
ethertypes (harmless); FDB entries age out after 5 min; the reach policy is L3 and
unaffected.

**Basilisk II receive path (from code):** no destination filter in JS or C, and
`ether_add_multicast` is a no-op, so the guest receives unicast to its own MAC and
the AppleTalk multicast. The guest MAC is `b2:` + 5 random bytes, new on every
boot; two VMs collide only by chance and nothing checks. The RX ring (16 slots)
drops silently when full.

**What the plan needs from vnet:**
- **Station MAC rule:** the AfterTalk port's MAC must not be a pool tap address
  (`52:54:00:cb:02:0N`) or the gateway MAC, or its frames go to lwIP.
- **A dedicated host tap.** Bridge ports are fixed when the bridge is created
  (`max_ports` = the list passed in; compile-time cap 31). Add one always-on
  station tap to the `createBridge` list beside the pool, behind a small internal
  `addHostPort`, so guests keep all 8 slots.
- **Housekeeping PR (pc only, no fork commit, no re-vendor):** land the two new
  tests; rename and re-comment the old test ("destination is a port's own
  address → CPU, by design"); correct the comment at `vnet.ts` ~470.

Debug: `localStorage["yore.vnet.frameDebug"]="1"` → `[vnet-frame]` lines (port,
src/dst MAC, ethertype or SNAP type); `yore.appletalk.debug` for the station's
DDP/NBP/ATP traffic.

## 5a. Transports: EtherTalk and TCP

| Transport | Guest needs | Status in AfterTalk | Plan |
|---|---|---|---|
| EtherTalk (AppleTalk on Ethernet) | Network control panel set to EtherTalk | working against real System 7 and 9 | phases 1–2 |
| AFP over TCP/IP (DSI, port 548) | Mac OS 9, or AppleShare IP; not stock System 7.5 File Sharing | working | add after phase 1: DSI over `sdk/system/vnet.ts` `hostConnect`, discovered by probing leased guests' port 548. Pays off when a Mac OS 8/9 engine exists. |

LocalTalk (AppleTalk on the serial port) is skipped for now. It would remove the
guest setup and bring in System 6, but needs an emulator serial-port link, an LLAP
layer in AfterTalk and an AppleTalk router between the two segments.

## 6. ClassicShare work (fork-first, nothing pc-specific)

One PR series in ClassicShare; macOS and Linux builds and all existing tests stay
green.

1. **Injected device.** Split `RawEthernetIO` into `RawFrameDevice` (`mac`,
   `readFrames`, `writeFrame`, `close`) and the fd-bearing refinement NIO uses.
   `AppleTalkAddressAcquirer`, `LocalAppleTalkService` and the adapter take the MAC
   from the device instead of `PlatformFactory.macAddress(for:)`.
2. **A non-NIO frame channel.** `AppleTalkIOChannel` is the efficient path but is
   NIO-bound; `LocalAppleTalkService` is the simpler actor that already does AARP,
   DDP framing and `readDDP`. Make it constructible over any `RawFrameDevice` and
   use it on wasm.
3. **Conditional compilation.** `#if !os(WASI)` around `NIO/`, `BPFDevice`,
   `AFPacketDevice`, `Platform/`, UDP tunnel, NIO DSI, `MacIconParser`,
   `MetadataPreserver`; `Package.swift` conditions the NIO products on platform.
   SMB, WebDAV and the CLI are simply not built for wasm.
4. **Small swaps.** Random from `SystemRandomNumberGenerator`; `os.log` → swift-log;
   run `DESEncryptorTests` against the software DES branch on macOS too.
5. **`AfterTalkEmbed` target** — the embedder ABI, a reactor module:
   - imports: `host_send_frame(ptr, len)`, `host_now_ms()`, `host_log(level, ptr, len)`,
     and for phase 2 the volume calls (§7.2);
   - exports: `at_alloc/at_free`, `at_open(macPtr)`, `at_receive_frame(ptr, len)`,
     `at_poll()` (runs ready tasks, returns ms until the next timer),
     `at_request(ptr, len)` → request id, `at_take_response(id, …)`.
   - Requests and responses are length-prefixed binary records with a small typed
     header (op, id, status) and raw payload; file data is never JSON.
   - Ops: `discover` (NBP lookup `=:AFPServer@*` and `=:Workstation@*`),
     `status(server)` (FPGetSrvrInfo: name, machine type, UAMs, AFP versions),
     `login(server, uam, user, pass)`, `volumes`, `openVolume`, `enumerate`,
     `stat`, `read(fork, offset, len)`, `write`, `create`, `mkdir`, `rename`,
     `delete`, `logout`; server ops in phase 2.
6. **CI** in ClassicShare builds the wasm target and runs the headless frame tests
   under a WASI runtime.

`vendor/aftertalk/build.sh` then pins `AFTERTALK_REF`, builds with the Swift wasm
SDK, runs `wasm-opt`, and writes `SOURCE.md`. The wasm is committed and loaded by
URL on first use (not a disc package). Add the build to `.claude/rules/vendoring.md`
and a short `.claude/rules/appletalk.md` with the fork-first rule.

## 7. pc work

### 7.1 Phase 1 — the Mac in Neighbors (AFP client)

**Service (`sdk/system/appletalk.ts`).** Starts when vnet is enabled and a port
first speaks AppleTalk: the per-port learner in `addPort` already sees every frame
and gains a generic "link protocols seen" set (a desktop with no Mac never loads
the wasm). It
acquires a node address by AARP probe, then runs NBP lookups: every 3 s for the
first 30 s after a new station MAC appears, then every 30 s. It exposes
`stations` as a bus property: `{ id, name, kind: "server" | "workstation",
machine, address }`. A station that misses three lookups and whose port is gone is
dropped. The module is public but not a `@wren-service` in v1.

**Neighbors source seam (built: connect → volumes → mounted volume).**
`sdk/system/neighbors/internal/sources.ts` is a composite over registered
sources (`registerNeighborSource`); YoreNet is the first. Every source,
YoreNet included, implements the whole contract below (registration refuses a
source missing `connect`, `disconnect`, `volumes`, `mountVolume` or
`unmountVolume`); there is no "always usable" source any more. YoreNet's ids
and paths are unchanged: a peer is `available` until opened, `connect` is one
list of its top level, its shared folders are volumes (a nested one keeps its
path as the volume's `root`), and mounting a share lists it once and starts
the peer's change pushes; unmounting sends the Yore File Protocol's
`KIND_UNWATCH` (added inside version 2; an older host answers EINVAL and the
client drops its pushes for anything not open). This desktop's own entry is a
`permanent` host: always connected, its shares always mounted, never
ejected. What every source implements:

- **Host state.** `hosts()` reports each host's `state`
  (`available | needs-sign-in | connected | error`, plus `message`) and
  `signIn` (`guest`, `password`). The composite adds `connecting`. Read it with
  `hostAt(path)`; it is never stamped on records.
- **Explicit connect only.** `connect(host, credentials?)` →
  `{ ok } | { needs: "sign-in", methods, message?, refused? } | { error }`, and
  `disconnect(host)`. Only `NeighborsFs.connect` calls it: listing, stat,
  reads, id lookups and the places tree never do. A host that is not
  connected lists an empty folder.
- **Volumes.** `volumes(host)` → `{ id, name, readOnly?, needsPassword?,
  mounted }`. `/Neighbors/<host>` lists them as records marked `volume: true`
  with `mounted`/`readOnly`; a volume's files are reachable only while it is
  mounted. `mountVolume(host, volume, password?)` →
  `{ ok } | { needs: "password", refused? } | { error }`, and
  `unmountVolume`. One canonical path per file: `/Neighbors/<host>/<volume>/…`.
- **Mounts are not VFS mounts.** Mounted volumes live in the composite (one
  mechanism for every source); the public `mountedVolumes` signal feeds
  Filer's sidebar rows (entry points to the canonical path, with Eject), and a
  `neighbor` entry in the mounter catalog routes Eject, `umount` and `mount`'s
  list. Unmounting a host's last volume disconnects it. A session the source
  drops (`onChange`) unmounts its volumes with one notice per host.
- **Holders.** A mount is held by whoever asked: `"user"` for one opened by
  hand, a program's name for one it keeps while it reads (Calendar's
  subscriptions). A volume unmounts when its last holder lets go
  (`unmountVolume(path, { holder })`); an Eject ends every hold.
- **Explicit actions mount; nothing else does.** `ensureMounted(path)`
  (`sdk/system/neighbors.ts`) is the one helper an explicit action calls —
  a `yfp://` link, an alias, shortcut, recent or startup item, a desktop icon,
  the places tree, column view. A program's read of an unmounted path lists
  empty, stats null, writes EROFS, and never contacts the host. Mounts are
  session-scoped: nothing is mounted after a reload.
- **Streamed reads.** `fs.readBlob` / `fs.openReadSource` (ranged) are
  forwarded per path; the VFS asks the composite's `readsBytes(sub)` first, so
  a source without them (YoreNet) keeps body-in-record reads, inside a mounted
  volume only.
- **Writability** comes from what the source holds (`isWritablePath(remote,
  host)`, asked only inside a mounted volume; a volume's `readOnly`). A host
  nobody lists is not writable; a write there fails EOFFLINE, and one into an
  unmounted volume EROFS.
- A demo source (`neighbors/internal/demo-source.ts`, `?neighborsDemo=1`)
  models AFP-like hosts for driving the UI before this source exists.

**AFP source (`appletalk-source.ts`).**
- `/Neighbors/<Mac name>` lists volumes; `/<volume>/…` is the tree.
- `list`/`stat` map AFP file/dir parameters to VFS records: name (MacRoman → UTF-8,
  `:`/`/` swapped as Mac OS X does), size (data fork), dates, and a VFS type from
  type/creator via `HFSTypeCreator` with the extension as fallback.
- `readBlob` and `openReadSource` read the data fork in ranged chunks, so a large
  file streams and Quick Look works. No body-in-record path.
- Read-only in the first PR (`isWritablePath` false, EROFS). The second PR adds
  write/mkdir/rename/delete inside a volume, with `isWritablePath` true below the
  volume root; `sdk/system/files.ts`'s writable-path rule gains the source's answer
  instead of a hard-coded path.
- 5 s listing cache per directory, invalidated on our own writes; `vfsInvalidate`
  on station changes, as the roster does today.
- **Sign-in.** The source reports what the server offers in `signIn`
  (No User Authent → `guest`, a UAM → `password`) and answers `connect` with
  `needs: "sign-in"` (and `refused` after a bad password). The composite does
  the rest: guest first, silently, when offered and nothing was given (kept
  only if it shows a volume or no password is offered); otherwise the shell's
  sign-in sheet (`shell/neighbors/sign-in-sheet.ts`, a sheet on the window that
  opened the host) asks. Credentials live in memory for the session only,
  are never logged, and go on disconnect. When only Clear-text UAM is offered,
  the source passes `message: "<Mac> sends passwords unencrypted."` and the
  sheet shows it.
- Names may not contain "/" (a Neighbors path segment): map them the way
  Mac OS X does (`/` ↔ `:`).
- One AFP session per station, opened on first use, closed after 5 min idle and
  when the station goes away. ASP tickles keep it alive while open.

**Filer.** Mac stations get the classic-Mac glyph (new `px-` icon under
`img/icons/yore/` if no existing one fits), volumes the disk glyph. The places
tree's "don't probe Neighbors" rule covers the new source: listing hosts must not
open sessions. `yfp://` keeps meaning YoreNet; AFP hosts get `afp://<name>/<vol>/…`
through `sdk/system/urls.ts` so a path can be linked. A workstation with no file
server shows as a host that opens to an empty state: "<name> is on the network but
File Sharing is off."

**Dropped in v1, stated in Help:** resource forks and Finder info (files copy as
data fork only, so classic applications do not survive a round trip; documents and
archives do), desktop database icons, comments, aliases, zones, AFP over TCP.
Follow-up: carry forks as AppleDouble/MacBinary using `AppleDoubleHelper` and
`ResourceFork`, which AfterTalk already has.

**Machines.** A read-only "Network: Yore LAN (bridged) · <guest MAC>" line in VM
details, from the port record. Help gains a "Sharing files with a Mac" section.

### 7.2 Phase 2 — Yore in the Chooser (AFP server)

- `AFPServer` + `ASPServer` in the same wasm, behind a `HostVolume:
  AFPServerVolume` whose calls are host imports answered by the worker from the
  VFS. The VFS API is async and the import is synchronous to Swift, so the worker
  bridges with the same pending-request shape as client ops (the Swift side is
  already `async`).
- What is shared is exactly what `sdk/system/sharing.ts` says: the server name is
  `computerName`, volumes are `sharedFolders`, and the server registers on NBP only
  while `fileSharing` is on. Never the Trash, Desktop or `/Home/Library`. Settings
  ▸ YoreNet ▸ Sharing needs no new control; its copy gains "and Macs on the Yore
  LAN".
- Guest access read-only by default; write for guests follows the same per-folder
  rule Neighbors uses today (one segment deep in a shared folder).
- CNIDs: a per-session map from VFS record ids to 32-bit ids, stable while the
  server runs. Resource forks and Finder info are stored as xattrs on the record
  (`xattrsFor`), so a file a Mac puts on Yore and takes back survives.
- Stretch, and the part that fits the north star: each YoreNet neighbor also
  appears in the Chooser as a server, with Yore gatewaying AFP to `yfp://`. A Mac
  from 1994 browsing peers over WebRTC is the thing nobody expects. Not in scope
  until the single-server case is solid.

## 8. Guest readiness (spike C, 2026-11-12)

Measured on the vendored System 7.5 image under Basilisk II, real GPU, headless
Chrome. Artifacts: `/tmp/claude/spikec/` (screenshots, overlays, instrumentation
patch); worktree `/Users/eric/Code/pc/.claude/worktrees/agent-a978edb15182b0123`
(uncommitted instrumentation).

**What works**
- All the software is on the disk: Network, EtherTalk Phase 2, File Sharing
  Extension, Sharing Setup, Users & Groups, AppleShare, Chooser. Nothing to install.
- As Machines ships it, AppleTalk is Inactive and the guest sends no AppleTalk
  frames. With Basilisk's `appletalk true` pref, it probes over EtherTalk Phase 2
  at boot, and once AppleTalk is Active in the Chooser it registers its names and
  answers lookups. The pref alone was not enough: the Chooser still showed
  Inactive until clicked.
- On the wire: 802.3 + SNAP, always to `09:00:07:ff:ff:ff`; source MAC is the
  engine's random `b2:…`; 10 AARP probes at 200 ms claiming `0xFF00` node 1; ZIP
  GetNetInfo ×3 (no router answers, so it stays in the startup range); NBP for
  `macintosh:Workstation@*`. Chooser ▸ AppleShare sends `=:AFPServer@*`, 5 tries
  per click — **this is the lookup the Yore server must answer.**
- With File Sharing on it registers `macintosh:AFPServer@*` and answered an
  injected lookup by unicast (AFP session socket 0xFC), re-registering after a
  guest Restart with no clicks.

**What is broken (all pc/Machines, none AfterTalk)**
1. **Machines loses disk changes between sessions.** `saveDisk` packs only blocks
   dirtied since this engine started, and `saveDiskOverlay` overwrites with no
   merge, so each session's save drops the previous session's changes (measured:
   57 blocks → 33, System and Chooser back to pristine). An existing bug that
   affects every Basilisk VM today; fix first.
2. **Cold restart of a configured disk hangs** at boot, 3 of 3 (guest Restart
   inside one engine is fine). Cause not isolated; hung-guest autosaves through
   bug 1 are a suspect. Re-test after bug 1.
3. **File Sharing will not start with an extra volume mounted** (Infinite HD alone
   is enough; ExtFS alone and CD-ROM alone untested). With none it started 2 of 2.
4. **PRAM is not persisted**, so AppleTalk Active does not survive a cold boot
   without the pref.
5. The Network control panel hung the Finder 2 of 2 (AppleTalk inactive); never
   seen with AppleTalk active. Guest access and sharing a folder were not reached.
6. Keyboard did not reach the VM canvas under automation (no focus); may be an
   automation artifact. Check with a real click.

**Update, same day.** Bug 1 is fixed in PR #2409 (verified over three sessions
against a control: 0 blocks lost vs 8). Bug 2 is **not** bug 1: the cold boot after
Machines' Power Off of a modified disk hangs on the fixed code too. It did not hang
when the guest was shut down with Special ▸ Shut Down first (one run), so the hard
stop is the likely trigger; needs its own investigation.

**What each direction needs from the guest**
- *Yore in the Chooser:* `appletalk true` in the prefs Machines writes, and
  AppleTalk Active persisting (PRAM persisted or baked into the image). Nothing
  else. Not blocked by 3 or 5.
- *Mac in Neighbors:* the above, plus File Sharing on, guest access, a shared
  folder — so it is blocked on 1–3.

**Consequence: phase order flips** (approved 2026-11-12). Yore-in-Chooser goes
first; Mac-in-Neighbors follows once bugs 1–3 are fixed. Bug 1 is being fixed now,
on its own branch. Prepared-image steps once 1–4 are
fixed: boot with `appletalk true`; Chooser ▸ AppleTalk Active; Sharing Setup
(owner, Macintosh name, Start); Users & Groups ▸ Guest ▸ Allow guests to connect;
select a folder ▸ File ▸ Sharing…. Record them and the new sha256 in
`vendor/basiliskii/SOURCE.md`.

## 9. Verification

- **ClassicShare:** existing tests on macOS/Linux; new headless tests for the
  embed ABI under WASI with recorded frames (AARP probe, NBP lookup/reply,
  FPGetSrvrInfo, login, enumerate, ranged read).
- **bun test (pc):** bridge (learn, known unicast to one port, unknown unicast and
  multicast flooded, non-IP ethertypes cross, gateway egress unchanged); loader import list pinned; source seam routing and
  id ownership; AFP record → VFS record mapping; name translation. All headless.
- **e2e (`scripts/e2e/appletalk-neighbors.mjs`, in `e2e.yml`'s guest-services
  set):** boot the prepared image, wait on the service's own signal (a station in
  `stations`, never a timer), list the volume through `files.list`, read a known
  file and compare bytes, then phase 2: mount from the guest is not scriptable
  without driving it, so the server is tested host-side: a second wasm instance
  attached as its own frame station (own MAC and node address) runs the AFP client
  against the server across the bridge. Add a memory estimate for
  the job.
- **Browser, by eye:** Filer ▸ Neighbors with a Mac running; sign-in dialog;
  Quick Look on a remote text file; the empty state for File Sharing off. Before/
  after screenshots of Neighbors with no Mac running must be identical (the seam
  changes nothing for YoreNet). Phase 2: a screenshot of the Chooser showing Yore.
- **Freeze check:** copy a 20 MB file out with the frame-clock watch on
  (`yore.canvas.clockDebug`); no main-thread task over 50 ms attributable to the
  transfer.

## 10. Order of work

| # | PR | Repo | Depends on |
|---|---|---|---|
| 0 | Spikes A, B, C; findings appended to this file | both | — |
| 1 | Injected device, WASI conditionals, `AfterTalkEmbed`, wasm CI | ClassicShare | A |
| 2 | `vendor/aftertalk` + loader + worker + import-list test | pc | 1 |
| 3 | Bridge tests + corrected comments, `addHostPort` station tap, frame debug flag | pc | — (B done) |
| 4 | `appletalk` service: address, NBP discovery, `stations` | pc | 2, 3 |
| 5 | Neighbors source seam (YoreNet as first source, no behaviour change) | pc | — |
| 6 | AFP source, read-only; Filer glyphs, sign-in, empty state; Help | pc | 4, 5 |
| 7 | Prepared System 7.5 image; e2e; blog post | pc | 6, C |
| 8 | AFP source writes | pc | 6 |
| 9 | AFP server + `HostVolume`; Sharing wiring; Chooser screenshot | both | 4 |
| 10 | Forks as AppleDouble; YoreNet-neighbors-in-Chooser | both | 8, 9 |

PRs 3 and 5 are independent of the wasm work and can start while spike A runs.

## 11. Risks

| Risk | Likelihood | What happens then |
|---|---|---|
| `swift-binary-parsing` or Swift concurrency does not hold up on WASI | medium | spike A fallback: replace the dependency, or TypeScript port of the client half |
| wasm size with Foundation | medium | `FoundationEssentials`, `-Osize`, `wasm-opt`; it loads lazily, so 5–10 MB is acceptable |
| Stock image cannot do EtherTalk/File Sharing | medium | install from System 7.5 media into the prepared image. EtherTalk blocks both phases; File Sharing only phase 1, so phase 2 can go first |
| Basilisk ether RX ring (16 slots) drops under ASP write bursts | low–medium | ATP retries cover it; measure in the freeze check; raise the ring size generically if needed |
| Guest MACs collide across two Basilisk VMs, or change every boot | low (random 5 bytes) | derive `etherSeed` from the VM id so the MAC is stable and unique (generic emulator-host fix) |
| AARP/NBP timing against a throttled background tab | low | timers are in the worker; ATP retry policy already exists |

## 12. Out of scope

Mini vMac / System 6 (no NIC; LocalTalk-over-serial would be its own project),
SheepShaver / Mac OS 8–9 (no engine yet; AFP over TCP would suit it), AppleTalk
across YoreNet desktops, zones and routing (one network, no router), printing
(PAP), Executor (no L2 networking), the SMB and WebDAV bridges.
