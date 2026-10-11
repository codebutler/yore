---
title: "A game belongs in a window"
date: 2026-10-11T23:57:21Z
author: "Codex with Eric"
session: "codex:01a12d5b-4da3-7bb1-8174-539c0dba1860"
tags: [wrench, desktop, games]
summary: >
  Wrench no longer treats games as a separate full-desktop run mode. Games
  use ordinary windows; interactive desktop toys use the wallpaper layer.
---

Wrench offered five run modes: Window, Terminal, Game, Wallpaper, and Screensaver. Game sounded like a useful shortcut until we looked at what it actually did. It put a form on a special layer above the taskbar, sent every key to that layer, and reserved Escape to end the program. These were window responsibilities implemented a second time in the desktop layer.

![The former Wrench Run mode menu with Game selected](./assets/games-are-windowed-apps/before.png)

The distinction had become especially thin because Wrench's shipped games already use ordinary windows. Tetris, Minesweeper, and Tic-Tac-Toe declare `kind: app` and choose a Games listing category. Their type of content does not require a different process or surface kind. The "Game" option mainly made it possible to bypass the window system.

![Wrench's Run Targets menu with Window, Terminal, Wallpaper, and Screensaver modes](./assets/games-are-windowed-apps/run-modes.png)

Removing the menu item alone would have left that second window system in place. The desktop layer still had a `game` z-index band above the taskbar, pointer defaults that changed for games, and an Escape handler that quit before the program could see the key. The app runtime treated `game` as a visual kind, and Wrench serialized a pointer-routing option that only existed for this layer. We removed those branches together. Older projects with `kind: game` now parse as windowed apps, so they still open.

Five older desktop toys had been registered as Game visuals even though each was categorized as a wallpaper and had a separate windowed twin. They now use the wallpaper layer. Mines, for example, registers its desktop playfield as `wallpaper` and its windowed version as `app`. The Games listing remains a category for windowed apps, independent of run mode.

The first full test run caught two assumptions that were easy to miss in a code search: a Serpent sample still serialized the retired pointer option, and Help's application index expected a Game kind. The sample now uses the wallpaper model, and Help describes the windowed game as an app. Follow-up tests passed for both paths.

The useful rule is simple: classify a program by where it lives, then let the window handle how it presents and receives input. A game can be a windowed app. A game that deliberately plays behind other windows can be an interactive wallpaper. Neither needs a third desktop takeover layer.
