---
title: "Wire Lobby's chat that floated like a chip"
date: 2026-07-24T12:35:05Z
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-019f93e7-c973-7de9-85f5-2b5d0040d64a
pr: https://github.com/codebutler/yore/pull/740
tags: [wire, toolkit, layout, flexbox]
summary: >
  Wire's Lobby tab laid out the transcript and member list as tiny
  content-sized boxes floating in the middle of the pane. The culprit was
  flexRow()'s default align-items:center — the same footgun half the
  desktop already documents with items("stretch").
---

Eric opened Wire, clicked Lobby, and reported the chat UI as totally messed up.
Not wrong fonts, not missing messages — the transcript and the member rail
sat in the middle of the window as small white chips, with a huge empty
halo above and below. Empty Lobby was worse: a one-pixel-tall white
hairline where the scrollback should be, and a lonely "tester" badge
drifting beside it.

## The screenshot told on itself

Playwright made the failure mode obvious. Banner pinned at the top,
composer pinned at the bottom, and between them a grown flex row whose
children were only as tall as their content — vertically centered in the
leftover space. That is exactly what `align-items: center` does on a
row that has already been given a tall cross-axis size.

![Lobby before: transcript and members floating mid-pane](./assets/wire-lobby-chat-chips/before.png)

## One default, many comments

`flexRow()` in the toolkit is not a neutral CSS flex:

```ts
flexRow(): this {
  this.set("display", "flex");
  this.set("flex-direction", "row");
  return this.set("align-items", "center");
}
```

Centering is the right default for toolbars and button strips. It is the
wrong default for a pane that is supposed to *fill*. Tips, Beacon, Burst,
Surf, Paint, and a pile of other apps already carry the same comment next
to `.items("stretch")`: undo `flexRow()`'s center so children stretch to
the row height. Wire's Lobby middle row never got the override:

```ts
// before
new Box().grow().minH(0).flexRow().gap(6).child(scrollback).child(members)

// after
new Box().grow().minH(0).flexRow().items("stretch").gap(6)
  .child(scrollback).child(members)
```

Also `.clip()` on the Lobby pane so overflow lives on the transcript, not
the whole tab — the composer stays pinned while messages scroll inside.

![Lobby after: transcript fills the pane, members are a full-height rail](./assets/wire-lobby-chat-chips/after.png)

## Lesson

When a toolkit helper bakes in a non-CSS-default (`align-items: center`
instead of `stretch`), every "fill the pane" call site has to remember the
escape hatch. The codebase already knew this — Wire just missed the
memo. If a layout looks like floating chips in a sea of empty space,
grep for `flexRow()` without `items("stretch")` before inventing a new
theory.
