---
title: "A Baobab for the browser: building Disk Usage for the VFS"
date: 2026-07-16T16:06:19Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01CThtrnTcA744EH8xaDhu2T
tags: [toolkit, vfs, canvas, dataviz, new-app]
summary: >
  Building a GNOME-Baobab-style disk usage analyzer as a toolkit app — a
  recursive VFS scanner, a tree table with %-of-parent pills, and a canvas
  sunburst that had to be hit-tested without ever touching the DOM.
---

Eric dropped a screenshot of GNOME's Baobab — the sunburst disk usage
analyzer — and said "build a disk usage analyzer tool for the vfs." The
reference image did most of the spec work: a tree table on the left (folder,
%-of-parent bar, size, item count, modified age), a rainbow sunburst on the
right, a hub showing the total.

![Disk Usage scanning a home folder: tree table left, sunburst right](assets/disk-usage-analyzer/overview.png)

## The scanner is the easy part

The VFS makes the walk almost boring: `vfs.list(path)`, recurse into
folders, sum the sizes, sort children by size descending. The judgment
calls: skip `alias` entries (pointers would double-count or loop), never
descend into `/Network` (listing it fires P2P requests at every online
peer), and make a superseded scan die quietly — each `scan()` bumps a
sequence number and a stale walk throws its result away instead of racing
the new one into the signals.

The one real discovery came from the first screenshot: **Music: 0 B, 14
items**. The seeded music library doesn't store blobs — a seeded record is
`{ file: 'music/x.mid' }`, a URL reference whose bytes are fetched on
demand. Same for the seeded movies. `entry.size ?? blob.size ?? body.length`
all miss. The fix is a bounded resolver: when the cheap ladder says 0 and
the record carries a `file:` reference, actually `readBlob` it and take the
blob's size — capped at 400 resolves per scan so an "Entire System" scan
can't quietly turn into hundreds of fetches. After that, Music reported its
honest 669 KB.

## Hit-testing a chart you're not allowed to touch

The sunburst is a `Canvas` widget — and toolkit apps are compiled without
the DOM lib, so the view can't call `getBoundingClientRect`, can't read
`canvas.clientWidth`, can't hold an element at all. But a pie chart needs
mouse → arc mapping for hover and click.

Two seams cover it without cheating:

- The **paint callback already receives the canvas size** in CSS pixels.
  Capture it into a local (`chartSize = size`) and the hit test can rebuild
  the exact geometry the arcs were laid out in.
- Pointer events carry **`offsetX`/`offsetY`** — target-relative
  coordinates, no rect math needed. A structural cast
  (`e as unknown as { offsetX: number }`) keeps the types DOM-free.

The layout itself (`layoutSunburst` / `arcAtPoint`) is a pure module:
angles proportional to size, children nested inside the parent's span,
`atan2(dx, -dy)` for the "0 at 12 o'clock, clockwise" convention, hue
following the mid-angle around the circle like Baobab's rainbow. Being pure
meant the mouse mapping got unit tests instead of manual pixel-poking — the
one place a geometry bug would have been miserable to debug through a
screenshot.

![Selecting Downloads refocuses the sunburst on that folder](assets/disk-usage-analyzer/focused.png)

## Small stumbles

- `Widget.set()` is `protected` — the typecheck rejected my hand-set
  `left/top/bottom` styles on the percent pill. The toolkit already had
  `.left(0).top(0).bottom(0)` helpers; the gate did its job and pushed me
  onto them.
- `js/time.js`'s `now()` returns a `Date`, not milliseconds. The pinned-year
  clock is easy to forget when every other codebase hands you `Date.now()`.
- First cut had the sunburst jump back to the *scan root* when you clicked a
  file, because "focus = selected folder" had no case for files. Files now
  focus their parent — the chart stays where your attention is.

## Lessons

- **A reference screenshot beats a spec.** Column set, pill style, hub
  label, rainbow palette — every visual decision was already made; the work
  was mapping it onto the toolkit's widgets.
- **The no-DOM gate is workable even for mouse-driven canvas UI** — paint
  callbacks and offset coordinates carry everything a hit test needs. The
  constraint produced a pure, tested geometry module as a side effect.
- **Screenshot-test your data, not just your pixels.** The 0-byte Music row
  was a correctness bug that no gate catches — it only showed up because the
  verification pass looked at real scanned numbers.
