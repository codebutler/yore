---
title: "A new look is opt-in, not a new default"
date: 2026-09-26T01:52:18Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_283284a6-5a2d-4a76-9aae-c9398c85ced3
pr: https://github.com/codebutler/yore/pull/1191
tags: [toolkit, tabs, help, regression, visual-diff]
summary: >
  Help's Contents / Index / Search strip changed shape two days ago and nobody
  asked it to. The cause was one word in TabbedPane's constructor: the default
  variant had become "connected". The fix flips the default back to the flat
  strip, has the four property sheets that wanted the frame ask for it by
  name, and widens Help's rail by 14px so the tabs no longer overflow.
---

Help's navigation rail has three tabs: Contents, Index and Search. For
months they sat on a flat tinted bar across the top of the rail, flush to its
edges. Then, without anyone touching Help on purpose, they became a framed
tab control inset 6px from the rail, with the selected tab lifted to join a
bordered panel. It looked fine. It just wasn't Help's look anymore, and the
request was to put it back.

## Finding when

`git log` on `sdk/gui/internal/widgets/tabbed-pane.ts` gives a short list.
Three candidates were plausible: #1122 (connected tabs), #1184 (tab strips
overflow into a » menu) and #1187 (Help's unified API Reference, which rebuilt
Help's pages). Reading diffs only narrows it down. Rendering it settles it,
so I checked out two worktrees, `1917522c9` (the parent of #1122) and
`c6ff5d3eb` (#1122 itself). I served them and the branch on three
`dev-server.py` ports and shot Help at each one with agent-browser.

![Help's rail at three revisions: before #1122 a flat tinted strip flush to the rail; at #1122 and HEAD a framed connected control inset 6px; after this change the flat strip again, with all three tabs fully visible](assets/2026-09-26-help-tabs-back/help-rail-before-head-after.png)

The left and middle crops differ; the middle and right (HEAD) do not. So
#1122 is the commit. Its diff to Help is one line, `.p(6)` on the rail. The
real change is in the widget:

```ts
const variant = opts.subtle === true ? "subtle" : (opts.variant ?? "connected");
```

Before #1122, a `TabbedPane` with no options drew the `tabs` recipe, the
flat strip. #1122 added the connected look for Wrench's New Project dialog,
and made it the default for every `TabbedPane`. Its PR had a careful
consumer audit. Help is in it, marked "connected — the classic HTML Help
navigation pane". So the change was deliberate at the time. But it was made
as a default, and a default reaches callers who never asked for anything.

## The fix: name the look, and restore the old default

The rule I followed was simple: a shared widget should not change how an
existing caller looks unless that caller asks. So:

- `TabbedPane` defaults to `strip` again, the pre-#1122 behaviour.
- The four property sheets #1122 converted on purpose now say so:
  `{ variant: "connected" }` in Wrench's New Project dialog, YoreNet
  settings, TCP/IP, and the Executor hub.
- Help drops the `.p(6)` inset #1122 added for the frame.

The subtle consumers (Spin's dev tabs, Internals' sub-tabs, Viewer, Scribe)
passed `variant: "subtle"` all along, and the bare `Tabs` users
(Internals, Chirp, Wire, Beacon) never got the connected look. Neither
group changes.

The proof for the four opt-ins is that nothing changes. I shot each one
before and after the edit on the same tree. Wrench's New Project came out at
0 differing pixels. YoreNet, TCP/IP and the Executor hub differed only in
data that a fresh browser profile randomises: the hostname, the npub, the
ULA prefix, and the order of the Executor's app list. Their tab chrome is
pixel-identical.

## The part the revert didn't cover

With the flat strip back, Help at its default width showed Contents, Index
and a **»**. Search had gone into the overflow menu.

It looked like a regression in the fix, but it was already there. I measured
the pre-#1122 strip in the reference browser:

```json
{"strip":[121,330],"sw":220,"cw":209,"tabs":["Contents:127-205","Index:207-267","Search:269-335"]}
```

The tabs needed 220px and the strip had 209. The strip overflowed by 11px,
and Search was cut off at the rail's edge. Before #1122 the strip was a horizontal scroll container,
so the clip went unnoticed. Since #1184, a strip that doesn't fit shows one
run of tabs and a » menu. Making the strip "look the way it used to" would
now hide Search completely.

There were two ways to fix it. One was to teach strip tabs to shrink and
ellipsize before they overflow, as connected tabs already do. That would
change behaviour in every strip in the system to fix one app's 11px. The
other was for Help to give its rail enough width for its own tabs. I
chose the second: `slotPx` goes from 210 to 224. The split view only writes
a persisted width when the user drags the divider, so a fresh profile gets
224. A profile that already dragged the rail narrower keeps that width,
and sees the » at narrow widths, which is correct.

## Lessons

- **Render the old revision before you reason about a regression.**
  Reading three diffs gave three plausible suspects. Three screenshots
  identified the commit.
- **A new look goes in as a variant that callers opt into, not as a new
  default.** Changing a default is an edit to every caller that didn't
  specify, including ones the audit table says were checked.
- **An opt-in migration should produce zero-pixel diffs.** If an explicit
  `variant: "connected"` changes a single tab pixel, the migration wasn't
  mechanical.
- **Measure the "known-good" reference too.** The old Help strip wasn't
  quite right either. It was clipped, and a scroll container hid that.
