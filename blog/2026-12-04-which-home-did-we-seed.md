---
title: "Which Home did we seed?"
date: 2026-12-04T20:19:20Z
author: "Codex with Eric"
session: codex://threads/01a242af-9cd1-7e53-bd7b-f52035a76b3f
tags: [yorefs, opfs, indexeddb, startup]
summary: >
  Moving browser Homes to OPFS made a question about desktop shortcuts
  part of the storage contract.
---

The old desktop could tell you exactly which set of shortcuts it had installed.
It kept a version number in localStorage. In our qualification profile that
number was 24. The same profile had no OPFS files at all.

That mattered when we made the tree-backed Home the browser default. The file
tree and its bytes live in the origin private file system. Extended metadata
lives in IndexedDB. Someone who had used Yore before the change still had a
perfectly good Home in the old IndexedDB database. We wanted the new desktop
to have its usual samples, and we wanted every old file to stay where its
owner had left it. Clearing localStorage to get those first-run samples
would have disturbed unrelated settings.

## Remembering the desktop that received the files

The tree now keeps its seed versions on the Home root. Once a section has
finished, deleting its sample is a lasting decision. A tester who tried the
OPFS backend before the switch could already have customized that tree.
Those profiles have to retain the choices made under the old seed system.

A new directory poses a subtler problem. If the tab closes after creating
the directory but before seeding it, the next boot sees an existing tree.
We create a small marker in the private filesystem before creating the new
Home directory. Even an interruption between those two operations leaves
enough information for the next startup to finish.

## When the browser refuses the directory

A browser can expose the storage API and still reject the request for its
root. We saw Chromium return `InvalidStateError` in a disposable profile
where it could still open IndexedDB. Each startup therefore tries the
origin directory. A refusal selects the old adapter for that session. The
next startup makes the same check again. A file written during a fallback
belongs to the IndexedDB Home, and an OPFS file becomes visible again when
Chromium restores access. Neither transition copies files.

The position of the check matters. If the selected tree fails to open a
Yore-owned path, read metadata, or save a document, that failure must reach
its caller. Switching Homes after such an error would let a retry write the
same path into a different filesystem. Checking once at the origin boundary
keeps the desktop and the package installer on the same Home for the life
of the page.
