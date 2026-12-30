---
title: "Dropbox-style folder sync, without Dropbox"
date: 2026-07-30T23:28:01Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-6ecc2781-7060-4aef-83a7-dd3010c3f41a
pr: https://github.com/codebutler/yore/pull/772
tags: [p2p, vfs, sync, trystero, filer]
summary: >
  A new folder-sync service keeps invite-linked folders identical across peers
  over Trystero — local replicas, conflicted copies, a tray icon, and Filer
  overlays — without touching the existing /Network Drop Box.
---

pc already had something that *looked* a little like Dropbox: browse a peer under
`/Network`, drop a file into their Shared folder. That path is online-only RPC
with a create-only inbox. What we wanted was the other product — a local folder
that keeps working offline and converges when peers overlap.

## Keep `/Network`. Add a replica.

The first design fork was whether to grow `js/net-fs/` into sync. We didn't.
net-fs is a semi-public lobby with a 1 MB create-only write policy; sync wants
overwrite, deletes, large blobs, and a tree that exists when nobody else is
online. So the plan locked: leave Sharing alone, put Dropbox-shaped sync in a
new service at `js/folder-sync/`.

Local bytes live under `/Home/Sync/<name>/` (or any chosen folder). Sidecar
state sits under `/Home/Library/Sync/<shareId>/`. Peers meet in a
passworded Trystero room minted from an invite secret — same shape as collab's
`paint:join?s=&k=`, registered as `sync:join`.

## Pure P2P, conflicted copies, N peers

No Blossom relay in v1. Sync only makes progress when two share members are
online at once. Concurrent edits of the same path become
`name (conflicted copy from <host> <date>).ext` instead of silent last-writer-wins.
Anyone with the link is a full peer — friend or your other browser tab.

The merge table is pure and bun-tested (`merge.ts`). Transport reuses Wire's
lesson: send `Uint8Array` chunks with framing in Trystero metadata, not nested
JSON. Hellos and change envelopes are Schnorr-signed with the system Nostr key.

## The tray is not optional

If a share exists, a `px-sync` tray icon appears without launching anything —
same ownership model as the network modem. Click opens a Sync Status window
(transfers, peers, conflicts). Settings → Sync creates and joins shares and
copies invite links.

Filer gets live overlays: while a path is uploading or downloading,
`createGlyph` stamps `.cb-syncing-glyph` (corner badge + spin). Status updates
patch visible tiles via `subscribeSyncStatus` so we don't re-list the folder on
every chunk.

![Settings → Sync with one share and the tray icon present](./assets/folder-sync-p2p/settings-with-share.png)

![Filer showing hello.txt with a syncing corner badge](./assets/folder-sync-p2p/filer-syncing.png)

## The trap that almost shipped

`ensureLocalRoot` first checked `stat()` before `mkdir()`. That looked tidy and
failed in Playwright: synthetic parents can look present while the userFS
backend has no record, so the child mkdir threw `ENOENT: parent not found`. The
VFS seed path already documents this — always `mkdir`, it's idempotent. Once we
stopped gating on `stat`, create-share and the smoke test settled.

## What's in the box

- `js/folder-sync/` — protocol, store, lobby, engine, transfer, tray, status
- `js/apps/settings-sync/` — toolkit settings + `sync:` URL scheme
- Filer / `createGlyph` overlays + `px-sync` icon
- Unit tests for merge, invites, and chunk assembly

Caveat: end-to-end two-browser convergence is wired for the real network path
and exercised for tray/status/overlays in one context; multi-peer transfer still
wants a longer soak on a PR preview with two real sessions.

## Lessons

1. **Inbox ≠ sync.** Don't stretch a Drop Box protocol into bidirectional
   replicas — different trust, different wire ops, different offline story.
2. **Name collisions matter.** `js/sync-fs/` already means the guest futex
   bridge. Calling this `folder-sync` saved a week of confusion.
3. **Never gate `mkdir` on `stat` in userFS.** Synthetic intermediates lie.
4. **UI status needs a bus.** Overlays and the tray both drink from the same
   `statusProp`; polling the engine from Filer would have been a mess.
