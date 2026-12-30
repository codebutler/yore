# Vendored AfterTalk (WebAssembly embed) — provenance

AfterTalk is an AppleTalk stack, AFP server and AFP client in Swift. Its
`AfterTalkEmbed` product is a WASI preview-1 **reactor**: an embedder gives it
one Ethernet port and a storage backend, and it becomes a station on that LAN.
Yore runs it as an AppleShare file server on the virtual LAN
(`sdk/system/appletalk.ts`; rules in `.claude/rules/appletalk.md`).

**Do not hand-edit `aftertalk.wasm` — re-run `vendor/aftertalk/build.sh`.**
Engine fixes go to the source repository first; there is no `patches/`.

- Repository: https://github.com/codebutler/ClassicShare — **private** until it
  is renamed `codebutler/AfterTalk` and published, so the build is local-only
  for now (`AFTERTALK_REPO` in `build.sh` changes with the rename).
- Commit:  `d9785a021cb25b603c95d2e1e87744de6a96aa60` — `main`, including
  codebutler/ClassicShare PR #34 (`fix/srvr-parms-has-password-bit`) and
  PR #33 (`codebase-full-audit-review`). What moved since `82168b8`:
  - **`FPGetSrvrParms` `HasPassword` flag bit 7 (PR #34).** `clientVolumes`
    now decodes `HasPassword` from bit 7 (`0x80`) per Inside AppleTalk
    13-99 instead of bit 0 (`0x01`, `HasConfigInfo`). Unencrypted System 7.5
    volumes with `HasConfigInfo` set report `hasPassword: false`, and
    password-protected volumes report `hasPassword: true` up front.
  - **Codebase audit & WASI fixes (PR #33, PR #21).** Full audit remediation
    across subsystems and WASI build fixes.
  Before that, `82168b81d8ce8ff205d79e8bb5f20de29c17fb3d` — `main`, the merge of
  codebutler/ClassicShare PR #32 (`fix/atp-response-completion`), on PR #31
  (`fix/real-mac-findings`). What moved since `35fc66c`:
  - **ATP response completion by request bitmap (PR #32).** Classic Mac
    Personal File Sharing answers `ASP OpenSess` (and full-bitmap replies)
    without the ATP EOM bit. `OpenSess`, `CloseSess` and `Tickle` now send
    bitmap `0x01`, and `ATPResponseAssembler` completes once all requested
    packets arrive as well as on EOM. Abandoned `OpenSess` transactions also
    clean up late replies with `TRel` + `CloseSess`.
  - **Real-Mac server fixes (PR #31).** AFP names accept `/` (only `:` and
    NUL are invalid), every host volume-call status is honoured, and a
    stopping server sends each in-flight command reply before `CloseSess`.
  Before that, `35fc66c5d84a0046f8363f1659418284c98176cf` — `main`, the merge of
  codebutler/ClassicShare PR #30 (`feature/client-abi`), on PR #29
  (`feature/server-polish-client-abi`). What moved since `068eb94`:
  - **Sessions bound to a verified hardware address.** After a Mac's
    OpenSess the server sends an AARP Request for the Mac's address and
    collects answers for 300 ms; the session opens only if they all name
    the MAC the OpenSess came from (else aspServerBusy). A station back at
    the same address with another MAC is refused until the old binding has
    been silent 5 minutes. Measured against System 7.5 in Machines: the Mac
    answers in 13 ms; the 300 ms window is the delay a user feels, once.
  - **Desktop database** (FPOpenDT … FPGetComment): kept by the module per
    volume while the server runs, or by the host (volume flag bit 1, ops
    0x50–0x57; Yore declines). A Finder no longer makes a "Desktop" file.
  - **serverStop(grace, message)**: the AFP 2.1 shutdown attention (and
    FPGetSrvrMsg) first; completes only once every volume call is
    answered; each session's forks close once, in order.
  - **Session reporting**: `serverSessions` (0x12), `serverMessage`
    (0x13), events `serverSessionOpened` (0x82) / `serverSessionClosed`
    (0x83); the server tickles every session and expires silent ones.
  - **Logins and access in serverStart** (guest on/off, users, per-volume
    access, session timing); FPMoveAndRename (`volumeMove` 0x4E, flag bit
    2; Yore declines), FPCopyFile, FPSetVolParms, FPMapID/MapName.
  - Every name the host receives is one validated element (no `/`); volume
    sizes clamp to 2^31−1; new export `at_close`; the client ABI is
    complete (0x2F–0x3F, event `clientAttention` 0x84).

  Before that, `068eb94` (PR #28, on #26 and #27):
  - **One station, every role at once.** A station is one AppleTalk node
    demultiplexing by DDP socket: the AFP server, any number of discoveries
    and up to 32 client sessions run together.
  - **AARP table corrected.** A Probe never creates, updates or displaces a
    mapping, and the station defends its own node against one; entries are
    trusted 5 minutes after their last confirmation and verified with an
    AARP Request when suspect; NBP LkUp-Replies and AEP echoes go to the MAC
    the request came from. This is the fix for a second Mac VM's boot-time
    probes rebinding the first Mac's address, which sent the first Mac's
    replies to the second Mac and emptied its Chooser.
  - **ASP session checks.** A server honours a session's commands, Tickle
    and CloseSess only from the node that opened it; a stopping server sends
    CloseSess to every session's workstation socket.
  - **ABI change (client ops only).** `clientConnect` (0x20) answers a u32
    session handle, and every other client op (0x21–0x2C) starts with one;
    new `clientSessions` (0x2D) and `clientServerInfo` (0x2E); a new event,
    `sessionLost` (0x81), arrives through `host_event` beside
    `responseReady` (0x80), so a host switches on the event's op; new
    statuses -6 (no session) and -7 (session lost). `discover`,
    `serverStart`, `serverStop`, the volume calls 0x40–0x4D, the imports,
    the exports and the record header are unchanged.
- Built: 2026-11-13, swift.org Swift 6.4.2 + `swift-6.4.2-RELEASE_wasm` SDK,
  `wasm32-unknown-wasip1`, release, then binaryen `wasm-opt -Oz
  --strip-debug --strip-producers` (the repo's `Embed/build.sh`: the
  two-station proof passed 24/24, four-station 17/17, server ops 6/6,
  client ops 14/14).

Artifact:
- `aftertalk.wasm` — 9,298,206 bytes (from `Swift CI` `AfterTalkEmbed`
  artifact on `d9785a021cb25b603c95d2e1e87744de6a96aa60`, `Embed/build.sh`
  with `wasm-opt -Oz --strip-debug --strip-producers`), sha256
  `2362b62ca9b11832e1e13670875ea4672032e1c2fe277f6c8a3b62f888269d9a`.

There is no JavaScript glue. `sdk/system/appletalk/internal/wasm.ts` loads the
module through the realm's wasm host (`sdk/platform/wasm.ts`) and implements
its imports: `aftertalk.host_send_frame`, `host_log`, `host_event`,
`host_volume_call`, and the WASI calls it makes (`clock_time_get`,
`random_get`, `environ_sizes_get`; the rest of the declared WASI surface
throws by name). `sdk/system/appletalk/internal/wasm.test.ts` pins the exact
import and export lists. The ABI reference is the repo's `Embed/README.md`.

**License:** the source repository carries no LICENSE file as of this commit,
so none is vendored here. Add the repository's license when it is published.

## Refreshing

```sh
# swift.org Swift 6.4.2 on PATH, its wasm SDK installed, wasm-opt and Node 22+
AFTERTALK_REF=<commit> bash vendor/aftertalk/build.sh
# or a local checkout:
AFTERTALK_SRC=/path/to/checkout bash vendor/aftertalk/build.sh
bun test sdk/system/appletalk
```

Then update the commit, size and sha256 above.

## AfterTalk GUI runtime & P2P bridge (`vendor/aftertalk/p2p/`)

The desktop AfterTalk app (`apps/aftertalk/` via `EngineSurface("aftertalk")`
and `sdk/lib/aftertalk.ts`) runs the real Swift + Dear ImGui WebAssembly GUI
(`AfterTalkGUI.wasm`). Rather than checking the 58 MB `.wasm` binary into
`codebutler/yore`, the worker fetches `AfterTalkGUI.wasm` and its fonts/icons at
runtime over CORS (`Access-Control-Allow-Origin: *`, compatible with COOP/COEP
`require-corp`) from `https://codebutler.github.io/AfterTalk/demo/` (with
Cache Storage caching and an overridable base URL).

The pure-JS browser WebRTC + Nostr AppleTalk P2P modules (`p2p-crypto.mjs`,
`p2p-nostr.mjs`, `p2p-bridge.mjs`, zero external dependencies) are vendored
under `vendor/aftertalk/p2p/` from `codebutler/AfterTalk`:

- Repository: https://github.com/codebutler/AfterTalk
- Commit: `929df808fcb8666775218c0393f4a3ef8b4b7100` (`origin/main`)
- Files: `scripts/wasm/demo/{p2p-crypto.mjs,p2p-nostr.mjs,p2p-bridge.mjs}`

