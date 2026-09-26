# Dropbox-style folder sync over P2P

**Date:** 2026-07-25  
**Status:** IMPLEMENTED (v1) — see `sdk/system/sync/internal/` + Settings → Sync  
**Not this:** `docs/vfs-sync-api-plan.md` (guest↔host *synchronous* VFS bridge in `sdk/lib/wasm-fs/internal/`). Different problem; do not reuse that name.

---

## 0. Product decisions (locked)

| # | Decision | Status |
|---|----------|--------|
| P1 | **Folder-based invites** — capability link joins the share; friend or other device is just another peer with the link | **Locked** |
| P2 | **Keep net-fs unchanged** — live `/Network` browse + Drop Box stays; sync is a new `sdk/system/sync/internal/` service | **Locked** |
| P3 | **Conflicted copies** — divergent same-path edits → `name (conflicted copy from …).ext` | **Locked** |
| P4 | **Pure P2P** — sync only progresses when ≥2 share members overlap online; no Blossom/HTTP blob relay in v1 | **Locked** |
| P5 | **N peers per share** (one folder / many members); more folders = more shares | **Locked** |
| P6 | **Filer icon overlays while a file is syncing** — corner badge on tiles/list rows during active up/download (see §7.1) | **Locked** |
| P7 | **Tray icon whenever folder sync is enabled** — auto-appears with ≥1 configured share; click opens transfers/status (see §7.2) | **Locked** |

Blossom (Chirp’s content-addressed HTTP blob host) stays out of v1; possible Phase 4 if “peers never overlap online” becomes painful.

---

## 1. What exists today (and what it is *not*)

| Piece | Role today | Gap vs Dropbox |
|-------|------------|----------------|
| **`sdk/system/neighbors/internal/`** | Live remote FS under `/Network/<host>/…`. Lobby room `cb-netfs`. Create-only drop into shared roots (default `/Home/Shared`), ≤1 MB, no subfolders, no overwrite, no push invalidate | Online browse + inbox, **not** a local replica |
| **`apps/wire/`** | Napster search + **64 KB chunked** binary transfer, resume, 16 MB cap | Explicit pull, not continuous sync |
| **`sdk/net/yorelink/internal/`** | Yjs CRDT over invite-secret rooms | Open *documents*, not folder trees |
| **`sdk/system/files/internal` versions** | Local Time Machine on overwrite | Single-writer undo, not multi-peer merge |
| **`vfs.subscribe`** | Local in-process change feed | Peers never hear it |
| **net-fs identity** | Random hostname + 16-byte hex id (unsigned) | Not Nostr; planned unify is separate |
| **System identity** | Nostr secp / BIP-340 (`sdk/system/identity.ts`) | Already used by Buzz, Mail, Wire, collab |

**Bottom line:** building blocks are there (Trystero, Wire chunking, collab invites, VFS replica storage, Settings → Sharing UX). The missing piece is a **sync engine + protocol + local replica**, not more RPC on net-fs.

---

## 2. Recommended shape

### Keep net-fs; add `sdk/system/sync/internal/`

```
┌─────────────────────────────────────────────────────────────┐
│  /Home/Sync/<share>/…          local replica (userFS)       │
│         ▲                                                │
│         │ vfs.subscribe + apply ops                      │
│  sdk/system/sync/internal/                                         │
│    engine · manifest · transfer · store · bootstrap      │
│         │                                                │
│         ▼ Trystero room per share (password = invite)    │
│  peer's /Home/Sync/<share>/…                             │
└─────────────────────────────────────────────────────────────┘

Orthogonal:
  /Network/<host>/Shared/…     live browse / drop-box (net-fs, unchanged)
```

**Why not extend net-fs?**

1. net-fs security model is intentionally weak-inbox (create-only, public lobby).
2. Sync needs overwrite, mkdir, delete, rename, large blobs, change push.
3. Sync needs a **local** tree that works offline; `/Network` disappears when the peer does.
4. Naming: `sdk/lib/wasm-fs/internal/` is already the guest futex bridge — new home must be `sdk/system/sync/internal/` (or similar).

**Why not Yjs for the tree?** Folder sync wants content-addressed files + simple conflict copies, not a CRDT of every byte. Yjs stays for live editors; sync ships whole-file (or chunk) replacements keyed by path + content hash.

---

## 3. Trust & discovery

Reuse the **YoreLink invite** pattern (`sdk/net/yorelink/invite.ts`):

- Share URL: `sync:join?s=<secret>&k=<creatorPubkey>` (or `folder-sync:…` — register in `url-schemes`).
- `roomId = hash(secret)`; Trystero room password = secret (eavesdroppers on the relay can't join).
- Presence hello signed with **system Nostr key** (not net-fs random id). Verify against claimed pubkey.
- ACL v1: anyone with the link is a full read/write peer (Dropbox shared-folder semantics). Per-peer read-only is a later knob.
- No global sync lobby. Discovery = invite only. (Contrast net-fs's public `cb-netfs` roster.)

Pairing UX:

1. Settings → Sync (or Sharing tab) → **New shared folder** → pick/create local path → copy invite link.
2. Peer opens link (or Buzz/Mail handoff) → chooses local path (default `/Home/Sync/<name>`) → joins room → initial pull.
3. Both stay members until they leave; link can be rotated (new secret = new room; old peers orphaned — document this).

---

## 4. Data model

### Per-share local state (IDB or VFS sidecar under `/Home/Library/Sync/<shareId>/`)

Prefer VFS for inspectability (Filer, backup), consistent with Machines hygiene:

```
/Home/Library/Sync/<shareId>/
  share.json          # { id, name, roomHint, creatorPubkey, localRoot, peers[], createdAt }
  clock.json          # per-peer logical clocks / last-seen vector
  staging/            # partial downloads (openWrite), purged on complete
```

Replica root (user-visible):

```
/Home/Sync/<name>/…   # or user-chosen existing folder
```

### File identity on the wire

Each synced entry:

```ts
type SyncEntry = {
  path: string;          // posix relative to share root, no ".."
  type: "file" | "folder";
  size: number;          // 0 for folder
  mtime: number;         // authoring peer's modifiedAt
  hash: string;          // sha256 of file bytes; "" for folder
  deleted?: boolean;     // tombstone
  peer: string;          // author pubkey
  seq: number;           // author's per-share monotonic seq
};
```

**Stable path is the sync key** (Dropbox-like). Local userFS inodes are *not* shared across peers — same as today's `netfs:` vs UUID split.

Tombstones live in the manifest until all known peers have ack'd past that seq (or a TTL, e.g. 30 days), then GC.

---

## 5. Protocol (Trystero room `yore-fsync-<roomIdShort>`)

Action names ≤12 bytes:

| Action | Direction | Payload |
|--------|-----------|---------|
| `hello` | broadcast | `{ v, pubkey, shareId, vectorClock, hostname }` + sig |
| `manGet` | targeted | `{ reqId, since?: vectorClock }` — request manifest delta |
| `manPut` | targeted | `{ reqId, entries: SyncEntry[] }` — compact delta or full |
| `need` | targeted | `{ reqId, path, hash }` — want file bytes |
| `chunk` | targeted | binary `Uint8Array` + meta `{ reqId, seq, total, done, hash }` (Wire pattern) |
| `chg` | broadcast | `{ entries: SyncEntry[] }` — push after local commit |
| `ack` | targeted | `{ peer, vectorClock }` — "I have applied through …" |

**Wire reuse:** lift chunking/resume from `apps/wire/transfer.ts` into a shared helper (`js/p2p-transfer.ts` or under `folder-sync/transfer.ts`) so Wire and sync share one binary path. Prefer `vfs.openWrite` for staging (large-files plan Phase 1).

**Limits (v1 proposals):**

- Chunk 64 KB (Wire).
- Max file 64 MB (raise when quota UX is solid); reject with clear error.
- Manifest delta preferred; full tree only on first join or clock reset.
- Concurrent transfers: 2 up / 2 down per peer (Wire's slot idea).

---

## 6. Sync algorithm (v1)

On local change (`vfs.subscribe(localRoot)`):

1. Debounce (~300ms), rehash touched files, bump local `seq`, append to outbound journal.
2. Broadcast `chg` with new/updated/tombstone entries.
3. Persist journal so a crash mid-sync doesn't lose intent.

On peer `chg` / after `manGet` merge:

For each remote entry vs local:

| Case | Action |
|------|--------|
| Remote only (or remote newer hash, local unchanged since last sync) | download → write |
| Local only | upload when peer `need`s (or push-offer later) |
| Same path, **different hash**, both changed since last common clock | **conflict** |
| Same hash | no-op (update mtime metadata only if desired) |
| Remote tombstone, local unchanged | delete local (trash, not hard remove) |
| Remote tombstone, local changed | conflict (keep local, clear tombstone on next chg) |

**Conflict (P3a):** write peer bytes as  
`name (conflicted copy from <hostname> <date>).ext`  
alongside the local file; both sync thereafter as independent paths. No silent LWW.

**Initial join:** `manGet` full → `need` each missing hash → apply folders first (topo-sort) → files. Progress toast / Sync status window.

**Clock:** per-peer monotonic `seq` + vector of `{pubkey → seq}` is enough for v1. No hybrid-logical-clock unless we see skew bugs.

---

## 7. Engine lifecycle

- **Service, not an app** — `sdk/system/sync/internal/` like `sdk/system/neighbors/internal/` / `js/network/`.
- Bootstrap when network is online and at least one share is configured (`bootstrap.ts`).
- **Tray icon is mandatory while sync is enabled** (§7.2) — not optional polish.
- Settings UI: extend `settings-sharing` *or* add `settings-sync` — keep net-fs "Shared folders / Drop Box" wording distinct from "Synced folders."
- Filer: sync-root affordances + **live syncing overlays** (§7.1); context menu **Share this folder…** / **Sync status**.

`onQuit` / tab close: flush journal; partial `openWrite` staging survives for resume (Wire-like).

### 7.1 Filer icon overlays (P6)

While a path inside a sync root is actively uploading or downloading, Filer (and the shared folder-view / desktop glyph path) must show a **corner overlay** on that entry’s icon — same family as today’s alias / shared-folder badges (`createGlyph` → `.cb-alias-glyph` / `.cb-shared-glyph` in `sdk/system/icons.ts` + `js/base-sheet.ts`).

**States (v1):**

| State | When | Overlay |
|-------|------|---------|
| `syncing` | bytes in flight for this path (up or down) | animated sync badge (pixelarticons already has `img/icons/pixelarticons/v1/sync.svg` — register `px-sync` if missing) |
| idle | in a sync root, no transfer | no per-file overlay (optional later: quiet “synced” check) |
| conflict | path looks like a conflicted-copy name, or engine flags it | optional distinct badge in Phase 3; conflicted *filename* is enough for v1 |

**Plumbing:**

1. `sdk/system/sync/internal/` exposes a reactive query, e.g. `getSyncStatus(path) → "idle" | "syncing" | …` plus `subscribeSyncStatus(cb)` / bus topic `yore.folder-sync.status` so UI does not poll.
2. Extend `createGlyph` (or a thin wrapper) with `syncStatus?: "syncing"` → class `.cb-syncing-glyph` (corner `::after` / `::before`, mirror `.cb-shared-glyph`). Alias badge still wins if both would apply; syncing beats shared-folder badge on the same tile.
3. `shell/file-manager/folder-view.ts` (Filer + file picker) and desktop icons under a sync root re-render / patch the glyph class when status changes for visible paths — do **not** full-refresh the folder on every chunk.
4. List mode gets the same overlay on `.cb-folder-view-list-glyph`.
5. Tooltip via `tooltip()`: “Uploading…” / “Downloading…” when syncing.

Overlays are a **v1 success criterion**, not polish-only — land with transfers (Phase 2), not deferred past first usable sync.

### 7.2 Tray icon + status window (P7)

Whenever folder sync is **enabled** (at least one share configured / master sync switch on), a taskbar tray icon appears automatically — same ownership model as the network modem tray (`js/network/` → `tray.add`), not a Start-menu app the user has to launch.

**Lifecycle:**

| Condition | Tray |
|-----------|------|
| ≥1 share configured (sync enabled) | `tray.add({ id: "folder-sync", icon: "px-sync", … })` |
| Last share removed / sync disabled | `tray.remove("folder-sync")` |
| Active transfers | Update label (e.g. `Sync — 2 transferring`); optional `attention` or animated icon while busy |
| Idle, peers online | Quiet sync icon; tooltip summarizes shares + peer count |
| Idle, no peers online | Same icon; tooltip “Waiting for peers…” (pure P2P — nothing to do until overlap) |
| Conflicts pending | `attention: true` and label mentions conflict count |

**Click → status window** (singleton toolkit window, not a full Start-menu app):

- Current transfers: path, direction (↑/↓), peer, bytes/progress
- Per-share: local root, peer list (hostname + online/offline), last successful sync time
- Recent conflicts (link/reveal in Filer)
- Actions: pause/resume share (v1 nice-to-have), copy invite link, open sync root in Filer, open Settings → Sync

Implement as `shell/tray/sync.ts` + `shell/tray/sync-status.ts` (or a tiny `apps/sync-status/` that only exists to host the window — prefer keeping tray/status next to the service like network Status, so quitting unrelated apps cannot drop the icon).

Right-click context menu (optional v1): Pause all / Open sync folder / Settings.

**v1 requirement** — ship the tray as soon as shares can exist (Phase 1 stub is fine: icon + “No transfers” empty state); fill transfer rows in Phase 2.

---

## 8. Security notes

- Invite secret = capability. Rotating = new room; document that old links die.
- Sign `hello` and manifest entries (or the `chg` envelope) with system Nostr key so a room member can't spoof another peer's pubkey.
- Path sanitization: reject absolute paths, `..`, NULs; confine writes under `localRoot`.
- Do not sync `/Home/Library/Sync/…` sidecars into the replica (echo loop).
- Quotas: check `storageQuotaShortfall` before accepting large `need`s.
- net-fs remains the "semi-public inbox"; sync is private-by-link. Don't auto-publish sync roots onto `/Network`.

---

## 9. Phased delivery

### Phase 0 — extract (optional)

Optional: extract Wire chunk framing into a shared module with a bun test (no sync yet).

### Phase 1 — Pairing + empty sync + tray

- `sdk/system/sync/internal/{protocol,identity,store,lobby,bootstrap,tray}.ts`
- Invite mint/parse + URL scheme
- Settings: create share, join via link, list peers (presence only)
- **Tray icon auto-appears when a share exists**; click opens status window (empty transfers OK)
- No file bytes yet

### Phase 2 — Two-way file sync + Filer overlays

- Manifest + hash walk of local root
- `need`/`chunk` download into staging → `vfs` commit
- Upload path
- `vfs.subscribe` → `chg`
- Conflicted copies
- **Sync status API + Filer/folder-view/desktop syncing overlays** (§7.1)
- Status window lists live transfers; tray label/attention updates while busy
- Bun tests for merge cases (table in §6) over a fake transport

### Phase 3 — UX polish

- Sync-root context menus / settings polish
- Conflict list polish in status window
- Delete/rename/tombstone GC
- Raise size limits; `openWrite` resume across reloads

### Phase 4 — Later (explicitly out of v1)

- Blossom-backed offline relay for blobs when peers never overlap
- Read-only invite links
- Selective sync / ignore rules
- Same-account device roster without pasteable links
- Unifying net-fs identity with Nostr (already tracked elsewhere; sync should not wait on it)
- Syncing into `/Network` or replacing net-fs
- Idle “synced” checkmark overlay

---

## 10. Testing

| Layer | How |
|-------|-----|
| Merge / conflict pure logic | `bun test` with two in-memory trees + recorded journals |
| Chunk codec / hash | `bun test` (leaf, no DOM) |
| Invite / roomId | `bun test` (reuse collab invite helpers or shared extract) |
| End-to-end two peers | Playwright: two contexts, `?user=a` / `?user=b`, `?mocknet=1`, create share → join → write file in A → appear in B; conflict case; assert `.cb-syncing-glyph` mid-transfer; tray icon present; status window lists the transfer |
| Quota / large file | unit + one Playwright with a few-MB blob |

---

## 11. Explicit non-goals (v1)

- Replacing net-fs live browse
- CRDT/merged document editing (use collab)
- Encrypted-at-rest beyond what IDB/origin already provides
- Cross-origin sync to non-pc clients
- Automatic sync of arbitrary `/Home` (must opt into a share root)

---

## 12. File / module map (proposed)

```
sdk/system/sync/internal/
  protocol.ts      # room, actions, limits, types
  invite.ts        # thin wrap/reuse of collab invite crypto
  store.ts         # share.json / clock / staging paths
  manifest.ts      # walk local tree → SyncEntry[]; hash files
  merge.ts         # pure merge + conflict naming (bun-tested)
  transfer.ts      # chunk send/recv; staging via openWrite
  engine.ts        # subscribe, journal, schedule, apply
  lobby.ts         # joinRoom per share, hello, routing
  bootstrap.ts     # start/stop with network + config
  tray.ts          # tray.add/update/remove while sync enabled
  status-window.ts # singleton click target: transfers / peers / conflicts
  index.ts         # public API: listShares, createShare, joinShare, …

apps/settings-sync/   # or tab on settings-sharing

url-schemes: sync:join
```

Apps must not import each other; Settings and Filer call `sdk/system/sync/internal/` only. Tray/status are owned by the service (network-tray pattern).

---

## 13. Success criteria for v1

1. Two browsers join one invite; a file saved under A's sync root appears under B's within a few seconds while both online.
2. Offline edit on A, then both online → converges.
3. Concurrent edit of same path → conflicted copy, no silent loss.
4. Peer offline → local folder remains fully usable; `/Network` browse unchanged.
5. While a file is uploading/downloading, Filer shows a syncing icon overlay on that tile; overlay clears when the transfer finishes.
6. With ≥1 share configured, a sync tray icon is present without launching any app; click opens a status window that lists active transfers.
7. CI: merge unit tests + one Playwright multi-context smoke (overlay + tray/status mid-transfer).
