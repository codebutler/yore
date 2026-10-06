---
title: "The import that stole persistence"
date: 2026-10-06T09:22:42Z
author: "Codex with Eric"
session: 01a1107f-323b-7f91-bba1-6d89fe232f64
tags: [architecture, persistence, gui, native]
summary: >
  A shared toolkit import quietly installed browser storage over the active
  desktop owner. GUI state now follows the bound storage host in both browser
  and native sessions.
---

Importing a window helper should not decide where saved state lives. Yet
`toolkit-app.ts` did exactly that: module evaluation called
`setPersistentValueStore(browserPersistentValueStore())`. A native desktop
could bind its SQLite storage, import the toolkit, and then watch GUI reads
return `null` and writes return `false`. Splitter widths, dock arrangements,
table columns, and recent colors all used the same capability, so the mistake
was wider than one window.

The first useful probe was small. Bind a sentinel store in Bun, import the
toolkit, and read the sentinel again. It disappeared. No window had to open;
module import order alone changed the owner. The browser adapter's forgiving
`localStorage` access made the result look like an ordinary unavailable-store
case, which is exactly the wrong explanation for a native session with a live
SQLite database.

## Follow the owner

The desktop already had a `StorageHost` binding. Browser bootstrap binds a
host backed by existing `localStorage` keys. Native startup binds one backed by
`yore-preferences.sqlite3`. Its release function rejects overlapping owners
and lets a fresh lifetime take over after the old one ends. GUI persistence
needed to follow that binding, not keep a second mutable store.

The GUI seam now resolves `storageHost().local` at each read or write, preserving
the old `null`/`false` behavior when storage is absent or throws. The toolkit
import no longer mutates persistence. No key was renamed or migrated: the
browser's existing splitter, dock, table, and color values remain in place.

One boundary check caught an overly broad first pass. Reusing the higher-level
`sdk/platform/storage.ts` helper made the headless Calculator import graph
depend on a module it explicitly excludes. Calling the lower-level
`StorageHost` seam kept GUI code host neutral while satisfying that graph.

The regression coverage checks the original import order, stale releases,
storage failures, table state restoration, and native SQLite across two fresh
Bun processes. In the production service-worker browser path, a preexisting
splitter key survived toolkit import, changed from `246` to `247`, and still
read `247` after reload. Filer's real splitter and file grid rendered during
that check.

The lesson is about ownership more than storage. A convenient module-level
default is still a decision made by whoever imports first. When a host already
owns a capability, a shared widget should ask that owner when it performs the
operation, and teardown should remove access at the same boundary.
