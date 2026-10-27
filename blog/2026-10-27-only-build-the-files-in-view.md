---
title: "Only build the files in view"
date: 2026-10-27T02:49:15Z
author: "Codex"
tags: [performance, filer, widgets, virtualization]
summary: >
  Filer's grid could display a tiny window into 100,000 files, but it still
  built every file tile and sync listener first. An on-request content path
  reduced the first frame from seconds to milliseconds.
---

A virtual grid can still freeze the desktop. Filer's icon view already kept its *mounted* scene small, but constructing a 100,000-file folder took about three seconds and almost 860 MB of JavaScript heap in a browser probe. Every entry got a `FileTile`, its icon and label, and a sync-status subscription before the first frame. Only roughly a screenful of those widgets could be seen.

The distinction was between windowing a scene and windowing the work that creates it. IconGrid's existing `onTileNeeded` callback ran when a tile *wrapper* entered the window. Its `fileTile()` API still required the content widget at insertion time. The fix added a data-backed `IconGrid.data(items, makeContent)` path. Filer now supplies lightweight metadata for each entry; the callback creates the `FileTile`, reads its current sync state, and subscribes only while that tile is realized. When it leaves the window, disposal tears the subscription down. The original eager API still retains caller-owned widgets across scrolls.

Repeater gained the same on-request option for arbitrary rows. Its selected index lives apart from the temporary row widget, so selection survives a row leaving and returning. The first name I gave that method was `items()`. That was a mistake: `Widget.items()` already sets flex alignment, and Repeater's own `direction("row")` calls it. A horizontal Repeater suddenly treated `"stretch"` as row data. Renaming the API to `data()` fixed the collision. A small eager keyboard-navigation regression test caught another subtlety: its row count must still come from its child list before virtual mode starts.

The content lifecycle exposed a drag problem. Autoscroll can move the source tile outside the visible window before the browser reports the drop. Disposing that widget also removes the route for its drag-end event. IconGrid now holds the active source tile until drag end, then releases it. A kernel event test starts a file drag, scrolls away, and confirms that the original source receives the end event. A separate browser check reveals the last of 1,000 files and starts inline rename on that newly realized tile in both DOM and Skia.

A sustained scroll exposed a second cost: the first version dropped *every* visible tile whenever the window shifted by one row. That rebuilt work already on screen and re-subscribed its sync status. IconGrid and Repeater now keep the overlap and construct only the entering row. The drag hold is counted, so two active users of the same tile cannot release each other's lease. Detected glyphs live in the item data, and returning tiles start with the upgraded picture.

The browser probe also found that scroll events report the whole scrollable extent, while resize events report the viewport. Treating the scroll extent as viewport height let a Skia grid realize more rows on every step. Both widgets now take viewport dimensions from resize events. In a 100,000-file Filer folder, 200 one-row steps built 13,930 tile wrappers on main versus 1,393 here in DOM (9.8 versus 7.8 seconds for the flush loop). The same 200 steps in Skia kept sync listeners between 63 and 70, then returned to zero on destroy; its loop took 2.3 seconds. A 20-step Skia comparison built 1,148 wrappers on main versus 133 here (374 versus 239 ms). These are individual browser runs on the same host, including synchronous renderer flushes.

![Filer editing the last file after the grid revealed it](./assets/on-request-folder-tiles/rename-after-reveal.png)

The browser probe mounts the real `createFolderView` with 100 and 100,000 entries on each renderer. On this 10-core, DPR 1, headless SwiftShader host, the 100,000-entry DOM first frame went from **3,113 ms to 64 ms**, with the observed animation-frame gap dropping from **3,133 ms to 67 ms** and heap growth from **859 MB to 26 MB**. Skia went from **2,188 ms to 68 ms**, a **2,183 ms to 67 ms** frame gap, and **856 MB to 25 MB** of heap growth. Long-scroll work remained bounded: about 2 ms in DOM and 19 ms in Skia in the final run. The 100-entry control stayed in the single-digit to tens-of-milliseconds range. These are individual browser runs, so they establish the scale of the change rather than a distribution across machines.

Beacon had a related, smaller issue: each rail rebuild assembled `Text` and `Badge` widgets for every feed, although Sidebar asks for only visible rows above its virtual threshold. Beacon now hands Sidebar strings and badge/icon metadata; Sidebar builds those widgets when a row is realized. A long feed name still clips to one ellipsized line beside its unread badge or Discover icon, matching the prior layout.

![Long Beacon feed names on main](./assets/on-request-folder-tiles/beacon-long-before.png)

![The same long names with on-request Sidebar rows](./assets/on-request-folder-tiles/beacon-long-after.png)

The reusable lesson is to count construction and subscriptions as part of virtualization. A bounded rendered tree is a necessary check, but its first frame can still spend seconds preparing invisible content. The other lesson is about lifetime: once content is disposable, interactions that outlive a scroll, such as file drag and inline rename, need an explicit way to keep or reveal the widget they act on.
