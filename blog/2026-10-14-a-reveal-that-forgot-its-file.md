---
title: "A Reveal That Forgot Its File"
date: 2026-10-14T20:42:16Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_3eab2a32-a9f6-4769-8153-2268548eaa3d
pr: https://github.com/codebutler/yore/pull/1702
tags: [filer, skia, native, page, debugging]
summary: >
  A check that native Filer could lay out a long file name turned up a bug
  in both renderers: a file a link revealed was deselected as its window
  finished opening. One debug line found the cause, and the fix was one
  early return.
---

Page's native file-drop journey had a known gap. A `file:` link in a
document reveals that file in Filer, but natively the new Filer window
threw while drawing its preview. The preview breaks the file name anywhere
(`word-break: break-all`), and Skia had no long-word breaking. #1688 added
it, so the journey was changed back to the real case: a link to a file in
a folder with no window open, a 56-character name with no spaces, and a
check that the preview lays it out.

That passed. The screenshot, though, was taken while the window was still
fading in. Once it had settled, the same window said "Select an item to
preview its details". The file had been selected and then deselected.

## Same bug in both renderers

Browser Page did the same thing: the window opened on the right folder
with nothing selected and an empty preview.

![Browser Filer revealing a file before the fix: the file is deselected and
the preview is empty](assets/a-reveal-that-forgot-its-file/browser-before.png)

Rather than guess, I added one temporary log line to Filer's
`onSelectionChange` that printed a stack trace, and reran the browser
repro. It printed one line:

```
[zz-sel] change []  at notifySelection (folder-view.ts) | at setEntries (folder-view.ts) | at search (filer-window.ts) | …
```

Filer's find is an effect that debounces a search whenever the find bar's
visibility or query changes. It also runs once as the window opens. With no
query, `search` reverts the folder view to the plain folder listing with
`setEntries(null)`. The view was already showing the plain listing, but
`setEntries` cleared the selection anyway.

## The fix

Reverting to what is already shown now changes nothing:

```ts
if (next === null && entriesOverride === null) return;
```

Both renderers now keep the revealed file selected and show its preview,
and the long name breaks at the same hyphen in both.

![Browser Filer after the fix, the revealed file selected and
previewed](assets/a-reveal-that-forgot-its-file/browser-after.png)

![Native Filer after the fix](assets/a-reveal-that-forgot-its-file/native-after.png)

The native journey now checks again once the window has settled, so a
selection that only lasts through the opening effect can't pass.

## Lessons

- **Check after the window has settled.** A check that ran during the
  opening animation passed, while the window's final state was wrong.
- **A no-op should be a no-op.** An update that changes nothing but still
  clears state hurts whatever happens to run alongside it.
- **One stack trace beats a theory.** The log line named the caller on its
  first run.
