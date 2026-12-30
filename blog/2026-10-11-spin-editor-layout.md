---
title: "Spin gives preview a desk of its own"
date: 2026-10-11T22:09:24Z
author: "Codex with Eric"
session: "codex:01a12cf6-d9e0-74a2-b3d4-ec9cda8f2456"
pr: https://github.com/codebutler/yore/pull/1621
tags: [spin, toolkit, interface]
summary: >
  Spin now opens source and preview side by side as document tabs, while its
  pages and developer tools use the shared dock layout.
---

Spin used to put a page tree beside one source editor and a second split containing Preview, Store, Request, and Console tabs. The structure worked, but it made preview look like a developer tool. It also meant opening another page replaced the editor's contents instead of giving that page a place of its own.

The new layout uses `DocumentLayout` for open pages and Preview. The first page starts in a group on the left; Preview starts in a group on the right. Pages remains a dock panel, and Store, Request, and Console are available through Panels. Closing those developer panels by default gives the two document panes the height of the window. The layout can still be rearranged and restored through the shared document and dock systems.

![Spin with the source editor on the left and a full-height preview on the right](./assets/spin-editor-layout/after.png)

The first browser render exposed an easy trap. `WebView` already had `.grow()` and `.wFull()`, and the document layout gave it an absolutely positioned host with `inset: 0`. The iframe still rendered at its browser default height of 150 pixels, leaving a blank region below it. Measuring the live DOM showed a 373 pixel tab pane around a 150 pixel iframe. Giving the WebView `.fill()` made both measurements 373 pixels. A rendered pane was not proof that its content filled the pane.

Open pages now keep their own `CodeEditor` widgets. Switching tabs preserves each editor's state; saving the outgoing page before changing the active path keeps edits attached to the correct file. Rename and move operations remap open tabs to the new paths. Preview remains one document tab that renders whichever page is selected for editing.

The other lesson was about the toolkit's two kinds of movable surface. Dock panels suit Pages and inspection tools because they can close, auto-hide, or float. Source files and Preview belong in document groups because they can split the work area. Using the existing widgets made that distinction visible without creating another local tab or splitter implementation.
