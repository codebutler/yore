---
title: "Double-click a .hlp, get a blank gray window"
date: 2026-07-31
author: Cursor Agent with Eric
session: https://cursor.com/agents/bc-545fbbf5-266d-41aa-83f9-18429865c265
pr: https://github.com/codebutler/pc/pull/823
tags: [wine, winhelp, hlp, compositor, gdi]
summary: >
  Wiring Filer double-click for classic .hlp files looked done when the
  titlebar said "mIRC v4.1 Help" — until we noticed the client area was still
  solid gray. The parser worked; the bitmap never made the hop from
  `_backCanvas` to the transferred OffscreenCanvas.
---

WinHelp (`.hlp`) is one of those formats that refuses to die. Old installers,
old IRC clients, old games — they all ship a help file that Windows used to
open with `winhlp32.exe`. We don't ship Microsoft's binary. wine-assembly
already reimplements `WinHelpA`/`WinHelpW` with a JS parser and a WAT-native
viewer. The missing piece was the Filer handoff: double-click → Wine → that
viewer.

The plan was deliberately small. A tiny mingw stub (`hlpview.exe`) calls
`WinHelpA(NULL, path, HELP_CONTENTS, 0)` and pumps messages until the help
window closes. Wine claims `openExts: ["hlp"]`, boots the stub with the `.hlp`
as a `C:\` sibling, and the rest is the emulator's existing help path.

## The title lied

First Playwright run looked almost right. The pc window title was
**mIRC v4.1 Help** — so the SYSTEM header parse and `host_help_get_title` were
alive. The client area was a perfect `#c0c0c0` rectangle. No topics. No
`[Contents]`. No white fill. Just Win98 face gray.

That gray is the tell. `getWindowCanvas` fills a fresh back-canvas with
`#c0c0c0` and leaves it alone until GDI draws. A "painted" help window should
be white with blue topic lines. Gray means either paint never ran, or the
pixels never left `_backCanvas`.

## Two bugs, one blank window

**Parser first.** In the worker, `hlp-parser.js` used to export with an
`if (typeof module !== 'undefined')` branch. The wine worker stubs a `module`
object, so `window.HlpParser` never got stamped and `help_open` returned 0.
Fixing that (always stamp `window.HlpParser` when a window global exists) plus
a real TOPICLINK walk for uncompressed HC31 got us 79 topics out of
`mirc.hlp` and the correct title. Titlebar proof.

**Then the compositor race.** Help's create path paints *immediately* into
the window's `_backCanvas` (GDI → OffscreenCanvas), then invalidates so
`compose()` will blit. But pc's rootless shell doesn't have a view bitmap
yet: `compose()` posts `view-open`, skips the blit while `view.canvas` is
null, and waits for the shell to `transferControlToOffscreen` and reply with
`canvas`. `attachCanvas` used to just stash the canvas:

```ts
view.canvas = msg.canvas;
view.ctx = msg.canvas.getContext("2d");
```

No invalidate. No second compose. The title still updated (it rides
`view-title`, not the bitmap). The client stayed forever gray — with a fully
painted `_backCanvas` sitting one hop away.

One line after attach:

```ts
if (renderer) renderer.invalidate(msg.hwnd);
```

…and the topics appeared.

There's a second, quieter emulator bug in the same path. `help_create_window`
goes through `host_create_window`, not `CreateWindowExA`, so it never stored
`WS_VISIBLE` on the guest window record. `paint_select_next_dirty` then
treated the help hwnd as hidden and dropped later `WM_PAINT`s. Immediate paint
masked that until the race above was fixed; seeding style + NC flags makes the
GetMessage path honest for standalone help too.

## What shipped

![mIRC v4.1 Help contents list painted in Wine](./assets/2026-07-31-wine-hlp-open/mirc-help.png)

- `js/apps/wine/bin/hlpview.exe` — WinMain → `WinHelpA` → message pump
- Wine `openExts` includes `hlp`; `hlp-open.ts` builds the boot input
- Parser/export fixes in vendored wine-assembly (title, TOPICLINK, worker export)
- `attachCanvas` invalidates so late canvas transfer still shows prior GDI

## Lessons

1. **A correct title is not a correct paint.** Title and bitmap take different
   paths in the managed compositor; verify the pixels.
2. **Anything that paints before OffscreenCanvas transfer needs a post-attach
   invalidate.** Skipping the blit while `view.canvas` is null is fine; never
   scheduling another compose is not.
3. **Bypass paths must seed the same state as the API they skip.**
   `host_create_window` without `wnd_set_style(WS_VISIBLE)` looks open on the
   host and invisible to WAT's paint selector.
