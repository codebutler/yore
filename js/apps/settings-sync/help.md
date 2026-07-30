# Sync

Keep a folder identical across peers on the network — Dropbox-style, peer-to-peer.

## How it works

1. Create a synced folder (or pick an existing one under `/Home`).
2. Copy the invite link and send it to a friend — or open it on your other device.
3. While both sides are online, changes copy both ways automatically.

Sync only runs when peers overlap online (no cloud relay). Conflicted edits become
`name (conflicted copy from …)` files so nothing is silently lost.

A tray icon appears whenever you have at least one synced folder. Click it for
live transfers and peer status.

## Sharing vs Sync

**Sharing** (Settings → Sharing) is the live `/Network` browse and Drop Box inbox.
**Sync** is a private local replica kept in step with peers who hold the invite.
