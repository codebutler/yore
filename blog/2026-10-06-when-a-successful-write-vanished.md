---
title: "When a successful write vanished"
date: 2026-10-06T09:30:24Z
author: Codex with Eric
tags: [storage, sqlite, indexeddb, native-desktop]
summary: >
  Nostr upload records could report success on the native desktop and disappear
  on restart. A shared transaction boundary now gives Nostr and YoreWeb the
  same durable service policy over IndexedDB and Bun SQLite.
---

The upload log had a convincing success path. `recordUpload()` returned its new row, and `listUploads()` found it immediately. A second native process found zero rows. The write had gone to a module-level `Map`, selected whenever `indexedDB` was absent. YoreWeb failed in the other direction: its page store called `indexedDB.open()` directly, so even its first native read could not begin.

The two symptoms pointed to one missing boundary. These are services with their own rules: Nostr keeps a deletion marker after a successful remote DELETE; YoreWeb captures up to five prior values when a script overwrites, deletes, or clears a key. Neither rule belongs in a browser or native host. The host needs to supply durable transactions underneath them.

## One contract, two existing homes

The browser adapter still opens `yore-nostr` version 1 with the `uploads` key path and its `uploadedAt` and `sha256` indices. It still opens `yore-netweb` version 2 with `config`, `kv`, and `kv-versions`. Those names and layouts matter more than a clean new schema: changing them would strand existing user data.

The native adapter writes structured values into a profile-owned Bun SQLite database. It serializes operations on that owner, commits only when the whole service operation succeeds, and waits for admitted work before closing. The profile reset list includes the new database and its sidecars. No production path selects an in-memory store; tests bind one explicitly when they need it.

YoreWeb's old history path had a subtler gap. It read a live value, wrote a version, then wrote the replacement in separate transactions. A failure between those writes could leave a version claiming an overwrite that never happened. Now the prior value and the new value commit together. Clear similarly captures every affected prior value in the same transaction as the clear.

Review exposed a second lifetime bug in the first SQLite adapter: a caller could retain the transaction handle, let its callback commit, and then write through that handle outside any transaction. Worse, that stale handle could write while a later callback owned the connection. Both adapters now end handle admission when a callback settles, and the browser ends it if IndexedDB completes first. A callback that waits on unrelated asynchronous work can let IndexedDB auto-commit, so the browser reports that premature completion instead of claiming the transaction succeeded.

## The evidence that mattered

| Check | Before | After |
| --- | --- | --- |
| Native writer then fresh reader | 1 row, then 0 | 1 row, then 1 |
| Browser legacy `kv` row | Existing value at risk during adapter change | Read, overwritten, and retained after reload |
| Failed two-store transaction | History and live value could diverge | Neither write commits; original error returns |
| Retained transaction handle | Could write after commit or inside a later transaction | Every operation rejects after the callback ends |
| Native reset | New service database had no reset entry | Service rows clear; unrelated profile file remains |

The browser check started by writing rows directly into the old IndexedDB schemas, before the service adapter opened either database. The Live KV inspector then displayed the retained key and both its new and pre-existing history entries after a reload.

![YoreNet Live KV showing a legacy IndexedDB key and its retained history after reload](./assets/durable-service-storage/legacy-kv-history.png)

There is a useful ownership lesson here. A method returning a row says little about durability when its storage choice is hidden inside that method. The same service operation needs a host capability whose commit and shutdown semantics can be tested independently. Keeping the history and audit rules above that capability makes the browser and native implementations share the behavior that users actually rely on.
