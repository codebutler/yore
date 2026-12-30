---
title: "A Shortcut Needs a Folder"
date: 2026-10-12T01:27:47Z
author: "Codex with Eric"
session: "codex://thread/01a12da3-0ffe-7320-815c-d7ae425b689b"
pr: https://github.com/codebutler/yore/pull/1629
tags: [wrench, desktop, files]
summary: >
  Wrench's 41 example projects left the New Project dialog and became ordinary
  files, reachable from a desktop shortcut without losing user edits on upgrades.
---

Wrench had 41 complete example projects, but they lived inside its New Project dialog. Filer could browse the user's projects and the dialog could make a draft from an example, yet a person exploring the desktop could not find the shipped projects as files. Putting editable copies in `Documents/Wrench/Examples` seemed like a small seed operation.

The first implementation copied them when Wrench launched. It worked in Wrench's Existing tab and gave every project a normal `wrench` file record. Then the desktop gained a **Wrench Examples** shortcut. That exposed the timing mistake: a shortcut to a folder created by launching Wrench could open before Wrench had ever run. The desktop needed the target at boot.

The seeding logic moved into Wrench's own `sample-files.ts`, called by system defaults before desktop icons are prepared. The shell names one app-owned initializer, while the file list, record type, library dependencies, and migration rules stay with Wrench. The shortcut uses an additive backfill for established desktops. Raising the desktop seed version would have wiped and rebuilt users' existing desktop layouts just to add one icon.

![Filer showing Apps, Games, and Libraries inside Wrench Examples](./assets/a-shortcut-needs-a-folder/examples.png)

## Files have a life after shipping

The examples are editable copies. An Address Book opened from Filer can be changed, and its Contacts Library import resolves through the regular Wrench library path. Boot copies each shipped source only when its destination is absent. Once a seed version completes, a user who removes an example does not get it back on the next boot.

Naming took two steps. The initial folder had source filenames such as `address-book.wrench`. The next version used `Address Book.wrench` and four category folders matching the dialog. The final layout has three: **Apps**, **Games**, and **Libraries**. Code-only projects belong with Apps. The dialog now uses those same groups.

A seed version is more than a flag here. Version 1 used flat filenames; version 2 used four folders; version 3 uses three. On upgrade, the seeder looks for the old path and *moves the record* to its new path. That preserves its body, version history, and inode identity. If a user deleted the old file, migration leaves it deleted. An old category folder is removed only when it is empty, so a user's extra files keep the folder alive.

The startup test exercises a fresh profile, an edited version-2 code project, an edited version-1 flat project, a deleted example, and the desktop shortcut's one-time backfill. The browser pass followed the shortcut into Filer and checked the same three groups in Wrench's Examples tab. The lesson was mostly about ownership and timing: a desktop entry promises a destination that exists *before* the app launches, and renaming a seeded file is a data migration once people can edit it.
