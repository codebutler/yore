---
title: "Games on Retro's shelf"
date: 2026-10-12T14:13:40Z
author: "Codex with Eric"
session: https://chatgpt.com/codex/tasks/01a13068-6e75-7e22-bff2-0687af0ec917
pr: https://github.com/codebutler/yore/pull/1645
tags: [retro, games, gallery, files, toolkit]
summary: >
  Retro traded its drop-down menus and empty launch screen for an icon toolbar
  and a gallery that follows the games in Home/Games. A fresh-browser test
  exposed a race between launching the app and seeding the bundled ROMs.
---

Retro shipped five homebrew ROMs, but opening Retro showed an empty emulator
stage. The games were in `/Home/Games`; the app simply made people find them in
Filer or open a file picker. WASM-4 already had the better opening move: show
the cartridges as a gallery and let a click start one.

The first pass replaced File, Emulation, and Help menus with direct toolbar
actions. It built gallery cards from `Files.list("/Home/Games")`, using the
existing game titles and system labels. Clicking a card passed the same file
entry to the existing EmulatorJS loader, so ROM detection and the fresh iframe
per game stayed in one place. The controls became compact icons with tooltips
and accessible names; Pause changes its icon and name to Resume, and Mute to
Unmute.

![Retro's icon toolbar and five bundled games in its gallery](./assets/retro-games-on-the-shelf/gallery.png)

## The empty gallery on a new desktop

The first browser session looked right. A second, clean session opened Retro
while the desktop was still seeding `/Home/Games` and showed no cards. The
folder filled moments later, but the gallery had already taken its one
snapshot. The earlier browser run had hidden the timing problem by reusing an
already seeded home.

The fix uses `roms/manifest.json` while the games seed has not completed. That
lets the shipped games appear immediately, and a card can load its bundled ROM
asset if the VFS entry is still on its way. Once seeding is complete, the
folder is the source of truth. Removing a game from `/Home/Games` then removes
its card instead of having the manifest put it back on screen.

Retro also keeps a `Files.watch("/Home/Games", …)` subscription for its window
lifetime. A refresh reads the folder again and rebuilds the cards; a revision
counter discards older reads that finish after a newer change. The watch is
cancelled when Retro quits. In the browser, copying a ROM into the folder
added a sixth card without reopening the app, and removing it brought the
gallery back to five.

The useful lesson was in the order of testing. A populated profile proved
the card layout and launch path, but only a fresh profile exposed the seed
race. For an app that presents a seeded folder, both states are part of the
feature.
