---
title: "A file history should not know which desktop opened it"
date: 2026-10-06T02:54:56Z
author: Codex with Eric
tags: [architecture, native, filesystem, sqlite]
summary: >
  Browser and native file operations now share one dispatcher and one inode/history
  engine. Moving the boundary exposed two existing GUI bugs and made data-preservation
  tests more valuable than another native feature implementation.
---

The native desktop could save a Brush drawing and reopen its pixels. That was
useful evidence, but it hid a larger difference: browser files had editing
sessions, named checkpoints, burst capture and retention; the native filesystem
had an older versioning implementation. Adding a native document-session service
would have made that split permanent.

The filesystem already contained the right starting point. `version-ledger.ts`
expressed history against a storage interface. It did not need IndexedDB. What
needed changing was who called it.

## Two forks beneath one public API

There were two dispatchers and two inode implementations. The browser dispatcher
had acquired newer file/session behavior. The instance dispatcher had better
explicit ownership and teardown. The IndexedDB inode implementation knew about
the newer ledger; the smaller inode engine used by SQLite did not.

The refactor combined those strengths. Both desktop compositions now instantiate
`createVfsInstance`, which calls the same `createUserFs` engine. The engine invokes
the existing ledger for checkpoints, restore, attribution and retention. IndexedDB
and Bun SQLite implement requests, transactions and representation underneath it.
Mounting a host directory also reaches the selected instance's mount table now.
There is no browser-global table waiting off to the side.

This does not make the two databases interchangeable. The browser keeps its
schema-5 chunk store and packing worker. SQLite keeps its record and Blob codec,
with an additive schema-2 migration for sessions and ledger state. Sharing policy
was not a reason to rewrite anyone's saved files.

## The tests that mattered

A fixture made by the old browser code was packed before switching the server to
the refactor on the same origin. The new code read its original file ID, checkpoint
label, 65,536 bytes and resource fork. The same two chunks still occupied 576 bytes.
That was much stronger evidence than creating a fresh database and declaring the
migration safe.

SQLite got an explicit schema-1 fixture with a stable inode, version 42 and binary
payload. The upgrade preserved the stored record and snapshot strings byte for
byte. A shared history journey then exercised real SQLite and real IndexedDB with
the same steps. Injecting a browser write failure after ledger work proved that
file, version and session changes roll back together—even when the thrown value
is `undefined`.

Recovery needed another distinction. A session left open in the database might
belong to a live second desktop. Native owners now hold a SQLite lock in an
individual sidecar; the OS releases it when the process dies. A test starts a
second Bun process, verifies that its session stays open, kills it, and checks
that recovery preserves the last committed stroke as the session's close.

I also caught a race while reviewing that sequence: observing owners and then
querying all sessions could sweep a session created between those operations.
Recovery now snapshots candidates first. A new session waits for a later sweep.

## The GUI still had something to teach us

The first real Brush journey showed that saves were landing in an implicit session.
That was an existing browser bug too: the driver omitted `{window}` when writing.
Passing the semantic window fixed attribution for both hosts.

Then the native History panel failed at `set-owner`. The window manager already
had shared ownership and stacking policy, but the floating-panel helper reached
it through a DOM command. The fix was to call the existing semantic manager. No
Skia-specific History panel was needed.

![Native Brush with its reopened drawing and the shared History panel showing a named checkpoint and editing sessions.](./assets/shared-filesystem-policy/native-history.png)

The Metal test now draws, saves, checkpoints, closes, reopens, shows History and
checks owner stacking and hide/restore. After shutdown it verifies zero tracked
Skia resources; a fresh Bun process reads the identical PNG and closed sessions.
The input is routed through the retained renderer, so this is not a physical
mouse or keyboard claim.

The useful boundary is easier to state now: storage adapters know how to persist
a transaction and observe an owner's lifetime. The shared filesystem knows what
a file, version or editing session means. That distinction removes an entire
category of future browser/native fixes that would otherwise have needed to be
written twice.
