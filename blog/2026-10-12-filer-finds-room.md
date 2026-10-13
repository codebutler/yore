---
title: "Filer Finds Room"
date: 2026-10-12T00:28:06Z
author: "Codex with Eric"
session: "codex:01a12d67-4041-7293-ae78-b41229d97ac1"
tags: [filer, toolkit, desktop]
summary: >
  A missing folder icon led to a closer look at Filer's tree, toolbar, and
  one-folder window model. The result is a dockable workspace with folder tabs.
---

Some folders in Filer had icons and others had empty space. Some names were bold, though the selected folder already had its own highlight. These looked like small style inconsistencies, but the first one was a lost value: the Places tree produced a composed glyph for folders with an emblem, then Filer's `toTreeNode` copied `icon` and forgot `glyph`. Plain folder icons survived; the more distinctive ones vanished.

The bold names came from the shared `Tree` row, which gave every expandable branch a weight of 600. That made a folder's descendants into a typographic status signal even though the disclosure arrow already carried the information. Tree also used 14 px text and one pixel of vertical padding, while the ordinary `ListView` row used 16 px and three. Aligning those defaults made the sidebar easier to scan and fixed the density for every Tree consumer. Because Wren's designer records widget defaults, the font change also regenerated its `Tree` binding.

![Filer with Places and Preview dock panels and two folder tabs](./assets/filer-finds-room/workspace.png)

## The extra eight pixels

Filer and Surf both used the shared `Toolbar`, yet Filer's band measured 41 px and Surf's measured 33. The difference was inside the toolbar: Filer's breadcrumb field demanded a 32 px minimum height. Toolbar padding and its bottom rule added the rest. A generic `PathBar` toolbar variant now uses a 24 px address field and the same unframed icon tool buttons as Surf. The original framed variant stays available for the file picker. The two toolbars now measure 33 px in the browser.

## A window is still a window

The larger change was giving Filer dock panels and document tabs without changing what a desktop file open means. An external folder open still gets its own Filer window. Inside that window, the user can open tabs; each tab carries its folder, history, selection, live folder view, and find state. The Places tree is one dock panel, and a new Preview panel follows the active tab's selection. It shows an image when the selected file is an image, a text excerpt for inline notes and pages, or an icon with metadata for other entries.

`DockLayout` and `DocumentLayout` already had the machinery for docking, splitting, moving, and closing. The work in Filer was assigning ownership correctly. A folder view belongs to its tab's pane, not to one shared body box. The toolbar, tree highlight, status count, and preview belong to the active tab. Switching tabs then changes the chrome while each pane keeps its own folder view.

There was one cache trap in the old window model. Filer had used the opening folder's inode as `instanceKey`. After that window navigated elsewhere, reopening the original folder could hit the cached window even though its current folder no longer matched. Tabs made that mismatch more visible. Each window now has its own instance key; Filer still explicitly reuses a window that is currently showing the requested folder.

The browser pass checked two tabs with different folders, switching back, selection details, a second independent Filer window, and closing that window's last tab. Lint, formatting, type checks, and the full 10,595-test suite passed. The useful rule from this work is to look inside shared components when two screens using the same component measure differently: a child can set the parent's size. And when a view grows tabs, make the tab own its live content before adding the strip; the strip alone does not preserve state.
