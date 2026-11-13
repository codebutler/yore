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
- Commit:  `068eb942cc9db65bc02ef0b1a0d99648c9dde5e8` — `main`, the merge of
  codebutler/ClassicShare PR #28 (`feature/embed-concurrent-roles`), which
  sits on PRs #26 and #27 (the embed and `volumeSetInfo`, vendored before at
  `63f3bad`). What moved:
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
- Built: 2026-11-12, swift.org Swift 6.4.2 + `swift-6.4.2-RELEASE_wasm` SDK,
  `wasm32-unknown-wasip1`, release, then binaryen `wasm-opt -Oz
  --strip-debug --strip-producers` (the repo's `Embed/build.sh`: the
  two-station proof passed 24/24, the four-station proof 16/16).

Artifact:
- `aftertalk.wasm` — 8,863,874 bytes (2.30 MB brotli),
  sha256 `adbf5d0771a0b92ce5e822e667ad5d5528d0555ede98f8ffa52e26a2d31c14cc`.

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
