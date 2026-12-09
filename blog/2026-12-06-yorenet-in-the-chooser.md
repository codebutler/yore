---
title: "A 1994 Mac browsing WebRTC peers from the Chooser"
date: 2026-12-07T00:46:30Z
author: "Antigravity with Eric"
tags: [appletalk, afp, yorenet, neighbors, classic-mac, wasm]
summary: >
  Wrapping up the AfterTalk AppleTalk plan: re-vendoring the upstream
  HasPassword bit-7 fix, persisting the AFP Desktop DB across restarts, and
  exposing online YoreNet peers as AppleShare file servers right inside a
  classic Mac's Chooser.
---

PR #2717 finished the main half of the AfterTalk AppleTalk plan — classic Macs
running System 7.5 in Machines showing up in Filer ▸ Neighbors — leaving three
loose ends to close out #2695: an upstream bit-mask fix in `aftertalk.wasm`, a
persistent Desktop database (`FPOpenDT`), and the stretch goal from the very
first design doc: exposing YoreNet peers as AppleShare file servers in a classic
Mac's Chooser.

## 1. Dropping the `HasPassword` bit-0 workaround

In `FPGetSrvrParms` (Inside AppleTalk 2nd Ed., p. 13-99), bit 7 (`0x80`) is
`HasPassword` and bit 0 (`0x01`) is `HasConfigInfo`. The previous vendored
`aftertalk.wasm` (`82168b8`) read bit 0 on the client side, which meant real
System 7.5 volumes with `HasConfigInfo` set looked password-protected while
AfterTalk's own password-protected test volume (`Payroll`) reported
`hasPassword: false`.

Upstream `codebutler/ClassicShare` PR #34 fixed both client decoders to read bit
7 (`0x80`). Re-vendoring `aftertalk.wasm` at `d9785a0` let us delete the
speculative open-without-password workaround in `neighbors-source.ts`, report
`needsPassword: true` straight from `FPGetSrvrParms`, and flip `Payroll` in
`neighbors-source.test.ts` from the commented-out `false` to `true`.

## 2. Persistent AFP Desktop DB (`0x50`–`0x57`)

Previously, Yore declined `VOLUME_FLAG.hostsDesktop`, so the AfterTalk module
answered `FPOpenDT` from a bounded in-memory database per server run. That kept
System 7.5's Finder from dropping a `Desktop` file inside shared folders, but
every custom icon, APPL binding, and Get Info comment vanished as soon as the
server restarted.

`desktop-db.ts` implements all eight `dt*` host volume calls (`0x50`–`0x57`)
against a single JSON file in `/Home/Library/appletalk/desktop-db.json`, keyed
by VFS record id:

- **Volumes** are keyed by the shared root folder's VFS record id, so renaming a
  shared folder keeps its database.
- **Comments** (`dtGetComment` / `dtSetComment`, ≤ 199 bytes) store raw bytes
  base64-encoded so MacRoman comments survive losslessly across restarts and
  in-place renames, and clean up when a file is deleted.
- **APPL mappings** (`dtAddAppl` / `dtRemoveAppl` / `dtGetAppl`) store the
  application's VFS record id rather than a stale CNID or path, resolving back
  to the live `(parentDirID, macName)` on lookup and pruning dead or hidden
  records automatically.

One bug caught immediately by the test suite: `dtGetAppl` initially relied on
`#children()`'s 5-second directory cache, so hiding an application on the host
still returned it within that window. Running every resolved APPL target through
`#validate(volume, leaf.node)` restored the volume host's use-time authorization
invariant.

## 3. YoreNet neighbors in the Chooser

The north-star stretch goal of the AppleTalk plan was letting a 1994 Mac open
**Chooser ▸ AppleShare** and see other people's Yore desktops over WebRTC.

One constraint shaped the whole design: `vnet.addHostPort` reserves a single
host station tap on the lwIP bridge, and each `aftertalk.wasm` instance runs one
AFP server (`serverStart`). Rather than adding a second tap or modifying the
engine, the AppleTalk station worker (`worker.ts`) now hosts multiple
`StationPump` instances behind a small in-worker L2 frame switch:

- `"main"` keeps Yore's own station (`02:79:6f:72:65:01`) for its AFP server and
  the Neighbors Mac client.
- Each online remote YoreNet peer with at least one shared folder (capped at 6
  to bound wasm memory) gets a secondary station inside the same worker with a
  locally-administered MAC (`02:79:6f:72:65:10`..`1f`). Because lwIP's learning
  bridge learns source MACs per port, unicast traffic from Basilisk II to any
  peer station switches back to the single host port and straight to the right
  instance.
- `PeerChooserGateway` (`peer-gateway.ts`) adapts `neighbors/internal/client.ts`
  (`yfp://`) into a read-only `VolumeVfs` backed by the same `VolumeHost` Yore's
  own server uses, decoding both UTF-8 note bodies and base64 `data:` URLs into
  file bytes.
- Every peer proxy's `"net.node"` AppleTalk address is added to
  `StationAccess.isOwnAddress()`, so Yore's own Neighbors client skips its own
  peer proxies during NBP discovery and never lists a YoreNet peer twice.

In `peer-gateway.test.ts`, a real `aftertalk.wasm` Mac client now runs NBP
discovery, sees `"Alice"` appear as an `AFPServer`, connects, logs in as Guest,
mounts `"Shared"` read-only, lists `"Notes.txt"` and `"Logo.png"`, and reads
both the UTF-8 text and the decoded PNG bytes end to end.
