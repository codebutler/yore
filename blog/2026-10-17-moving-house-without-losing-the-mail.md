---
title: "Moving House Without Losing the Mail"
date: 2026-10-17T18:20:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1839
tags: [native, storage, indexeddb, sqlite, migration]
summary: >
  Four programs kept their data in IndexedDB, which the native desktop
  doesn't have. Giving them storage that works on both hosts was the easy
  half. The other half was moving every browser user's existing data into
  it, once, without trusting that the move would finish.
---

The native catalog sweep left one storage finding: Chirp couldn't open
natively (`indexedDB is not defined`), Beacon opened but its service never
started, and Wire's partial downloads and Buzz's chat history had the same
dependency. All four had hand-rolled IndexedDB code, and the native desktop
has no IndexedDB.

A seam for this already existed. Nostr's upload log and the in-world web's
key-value store go through `ServiceStorageHost`: transactions over named
stores of string keys, bound to IndexedDB in the browser and to the
profile's SQLite store natively. It was closed to those two schemas.
Eric chose to extend it, and to carry existing browser data across, over
starting fresh or wrapping SQLite in an IndexedDB look-alike.

## What the programs needed

Less than their code suggested. Beacon and Chirp stored rows by id and read
them all back. Wire stored rows by request id. Chat was the only one using
IndexedDB properly: messages keyed by `[scope, ts]` and read one room at a
time, oldest first, through a key range. Two additions covered all of it:

- **A prefix scan**: `entries(store, prefix)`. That's a key range in
  IndexedDB and a filter natively.
- **`orderedKey(...parts)`**: strings joined by NUL, numbers zero-padded to
  16 digits, so string order is the order of the parts. One room's lines are
  `orderedKeyPrefix("room:a")`, which doesn't also match `room:ab`. A test
  checks exactly that.

Programs get `programDatabase(name)` from `sdk/system/database.ts`. Blobs
were the one casualty: the native store serializes with Bun's structured
serializer, which won't take a Blob. So Chirp's media and Wire's partial
bytes are stored as `Uint8Array` and become Blobs again at the store's
edge. The four ports also deleted code: Chirp kept ten "relay" functions
returning empty arrays for a feature removed long ago, and nothing called
them.

## The move

Every browser that ever ran Chirp has a `yore-chirp` database. The new
code stores into `yore-program-chirp`, so without a copy, everyone's cached
timeline, chat history and half-finished downloads would silently vanish.

The browser adapter copies on first open. Each program declares how its
old stores map: the name, how to rewrite a key (chat's compound keys
become ordered keys), and how to rewrite a value (Blobs become bytes). The
care went into making the copy safe to cut short:

- The rows and the marker that says "done" commit in **one transaction**.
  A tab closed mid-copy leaves no marker, so the next open copies again.
  Every write is a put, so repeating it is harmless.
- **The old database is never written or deleted.** Chat's legacy store
  still holds a keypair record that the identity service migrates on its
  own schedule.
- A browser that never had the old database gets none. Opening an
  IndexedDB name that doesn't exist creates it, so the adapter checks
  `indexedDB.databases()` first, and aborts the upgrade if an open would
  create one.

The check that mattered ran in a real browser. It seeded the old layouts
exactly as the old code wrote them: Beacon's out-of-line keys, chat's
compound key paths and indexes, Chirp's Blob media, Wire's key-path
records. Then it reloaded and read through the new stores. Every value
came back, the Blobs as the right bytes with the right type, and the four
old databases were still there. Editing a migrated row and reloading
showed the edit, not a second copy.

Natively, Chirp now opens, and Beacon stored all 595 posts of the
development blog. That fetch failed at first for a familiar reason: Beacon
fetched `blog/feed.xml` relative to a page the native desktop doesn't have,
the same bug Glyphs had an hour earlier. Relative feeds now resolve against
the site root the module is served from.

## Lessons

- **Generalize the seam you have before adding another.** The service store
  already had the hard parts: transactions, two hosts, retirement on
  shutdown.
- **A migration must survive being interrupted.** Commit the data and the
  "done" marker together, make every write repeatable, and leave the source
  alone.
- **Seed the old format exactly when you test a migration.** Compound key
  paths and Blob values are where a converter goes wrong, so the test data
  must contain them.
