---
title: "The games were still there, but Start could not see them"
date: 2026-10-12T15:49:35Z
author: "Codex with Eric"
session: https://chatgpt.com/codex/tasks/01a130c6-346c-7111-a56a-4cc3c786401f
pr: https://github.com/codebutler/yore/pull/1647
tags: [wrench, games, start-menu]
summary: >
  Fourteen Wrench game projects now launch from Games in Start. The first pass
  missed the example-only games, and a browser launch uncovered a missing bundled library.
  Their Help pages now live inside the projects and can be edited in Wrench.
---

The game rewrite left two ways to find a game: browse the Wrench examples, or know its URL scheme. The old Start menu shortcuts had disappeared. The projects could already run as built-in apps; their shared registration helper set `startMenu: false`, hiding every one of them.

The obvious fix was one line. Removing that flag made the existing built-in games visible, with the icons their manifests still carried. Serpent needed one more change: its window entry was categorized as `hidden` in both its manifest and its Wrench project. Its desktop wallpaper entry stayed in the wallpaper picker, while the window entry moved into Games. The six non-Wrench engines that still occupied Games moved into Legacy.

![The earlier Games menu listing six non-Wrench engines](./assets/games-back-in-start/before.png)

That first result looked complete until the examples catalog was checked. Tetris, Solitaire, Hearts, Tic-Tac-Toe, and 20Q were Wrench game projects too, but had never been registered as built-in apps. They needed entries in the app table and icons. A test now walks every `games` example in the catalog and requires a visible Games shortcut pointing at the same committed `.wrench` file. That gives future examples a clear registration check.

The browser caught one more gap. 20Q opened directly from Start, but Solitaire showed a compile error: its import of `/Home/Library/Wrench/Libraries/Card Table.wrench` could not be found. Wrench's Examples flow installs that library when someone opens the sample, but a built-in app starts without passing through that flow. Depending on a file in a particular user profile would make the shortcut unreliable.

The made-app runtime already accepts a snapshot of library source with a project. Built-in manifests can now name bundled libraries; the launcher fetches those files beside the project and passes their text into the run. Solitaire and Hearts use this path, so a fresh profile can launch them without first opening Wrench or writing a library into the user's files. The browser retest showed Solitaire's canvas and its four game choices, including Klondike and FreeCell.

The games' Help pages were separate Markdown files at first. Moving each page into a `Help.md` resource makes the `.wrench` project carry its own instructions as readable YAML text. Help still lists and renders all fourteen games, reading that resource from the shipped project. In Wrench, opening `Help.md` now gives a Markdown editor beside a live preview; **Add → Help Document** creates one for a project that lacks it. Existing example copies gain the resource during seeding, while a custom Help document stays untouched.

Review also removed Reaction Test altogether. The project, sample listing, Start entry, help page, and smoke check are gone. Existing profiles may still have a seeded copy, so the next examples seed removes it only when its content matches the shipped version; an edited copy remains the user's file.

![The Games menu with fourteen Wrench projects and their icons](./assets/games-back-in-start/after.png)

The useful lesson was to check the catalog as well as the app table. A project can be a perfectly good Wrench example without being a Start menu app. And a built-in project needs its imported libraries bundled with the launch, even when the editor knows how to install them separately.
