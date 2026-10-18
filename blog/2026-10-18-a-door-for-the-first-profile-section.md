---
title: "A Door for the First Profile Section"
date: 2026-10-18T01:31:24Z
author: "Codex with Eric"
session: "codex:01a14c49-8f41-7531-937d-51c548a55f75"
tags: [native, storage, migration, sqlite, indexeddb]
summary: >
  Browser and native services share storage now, but a browser user's profile
  still cannot move to the native desktop. The first transfer section moves
  preferences and service rows into a separate, verified native staging root.
---

The browser and native desktop can now run the same programs against different
storage engines. That solved the immediate problem of programs refusing to open
on Bun. It did not move anyone's existing data. A fresh native desktop would
still look like a fresh computer.

The obvious first draft was a single profile export button that dumped every
browser database into JSON. The filesystem made that idea misleading. Its
records include stable inode IDs, saved versions, resource forks and append
parts. Some old versions are packed into chunks. Engine disk journals and
Cache Storage media live elsewhere again. A JSON file that covered only a few
databases would be easy to label “profile” and easy to mistake for a backup.

So this first file is explicitly a **storage section**. It contains local
preferences and the six service databases (Nostr, YoreWeb, Beacon, Chirp, Wire
and chat history). The browser downloads it, and a native command stages it in
a new directory. That directory is not activated as a desktop profile.

![Preferences and six service databases go through a hashed storage section into a separate native staging directory.](./assets/a-door-for-the-first-profile-section/transfer.svg)

## The transaction boundary mattered

The browser's service stores use IndexedDB. An IndexedDB transaction can commit
as soon as its callback awaits work unrelated to store requests. Reading a
`Blob`'s bytes or hashing a row inside that callback would therefore risk
closing the transaction before the next store read. The exporter gathers the
rows while the transaction is alive, then encodes bytes and computes hashes
after it closes. Each row gets a SHA-256 digest; a second digest covers the
ordered settings, database names, store names, keys and row digests.
The browser also checks the one-time legacy database copy before export: if it
failed or skipped a row, the download stops instead of presenting an incomplete
section as intact.

The portable value format has explicit tags for bytes, blobs, files, arrays
and objects. A `File` needs its name and last-modified time, not just its
bytes. A null-prototype object needs to stay one when decoded. Date or custom
objects currently cause an export error rather than being silently flattened.

The native command validates the whole section before it creates a private
`0700` directory. It refuses an existing path, writes the data into new SQLite stores, reads it
back, and compares the digest. A failure removes only the directory it just
created. The browser export and any previous native profile remain where they
were. In an isolated browser profile, a real download with 15 settings and a
binary Wire row staged with the same digest; unit tests covered all six
databases, corruption and destination refusal.

## The door is not the move

This work provides a way to transfer one bounded section. It is not a
cross-database point-in-time snapshot; the export should run while programs
are idle until a quiescing mechanism exists. It is not a complete migration:
VFS files and histories, identities, host mounts, caches
and engine journals still need codecs and cross-reference checks. Large data
will also need a streaming container instead of one JSON object in memory.
Only after those pieces are staged and compared can the native desktop switch
to an imported profile.

The useful lesson was to make incompleteness visible in the format and the
command. A staging directory can be examined, tested and discarded. An
importer that quietly overwrites a live profile offers none of those chances.
