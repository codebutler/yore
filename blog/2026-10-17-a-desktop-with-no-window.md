---
title: "A Desktop With No Window"
date: 2026-10-17T18:59:26Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code
pr: https://github.com/codebutler/yore/pull/1841
tags: [native, skia, headless, video, buzz, irc, recording]
summary: >
  To film four IRC clients on the native Skia desktop, the desktop learned to
  run with no window and write its frames straight into ffmpeg. Getting there
  meant fixing the four things in Buzz and the native host that crashed or
  blanked out the moment anyone used it there.
---

The four-client IRC demo was already on video in the browser: Buzz, mIRC under
wine-assembly, Wallops under Executor and XChat on the wasm Linux guest, all in
`#lobby`. The next request was to make the same video with the Skia renderer
and, if needed, teach the renderer to run headless and render straight to a
video file.

The browser half needed nothing new. The native desktop is Bun driving a Skia
library over FFI, drawing into a Metal layer in an SDL window. It had a
screenshot path, but no way to run without a window and no video at all.

## Probe before you build

Before writing a recorder, it was worth checking that the scene could exist on
the native host at all. The previous session's mesh probe (three raw IRC
clients through Buzz's proxy) ran against a windowed native desktop. The mesh
passed, and then the desktop blue-screened:

```
ReferenceError: indexedDB is not defined
  at sdk/net/chat/internal/storage.ts:52:19
```

The chat store opened IndexedDB directly, and the native host has none. Every
other service already persists through a host-bound `ServiceStorageHost`:
IndexedDB in the browser, the profile's SQLite store on native. So chat
became a third database on it, with one row per room or DM scope, and a
browser migration that was checked in Chromium. A review then pointed out
that rewriting a whole row on every append needs a bound. That added a
1,000-line cap, and the cap in turn needed a guard against far-future
timestamps evicting real history.

None of that shipped. By the time the PR came up to merge, #1829 had moved
chat onto the same seam another way: one key per message, ordered so that a
room is a prefix scan. That design needs no cap and no guard. The lesson cost
an afternoon: a design that needs two follow-up fixes to be safe was probably
the wrong design.

With the crash gone, Buzz's avatars came up as two further native-only bugs
stacked on each other. The native asset reader refused `data:` URLs (main
fixed that independently in #1833), and identicons are `data:` SVGs. Once it
read them, they were black squares, because Skia's SVG parser doesn't read
CSS Color 4 `hsl(286 30% 94%)`. The identicons now write `#rrggbb` (#1837).

## The window, minus the window

The native host passes one object everywhere, `NativeSkiaWindow`: it is how
frames are acquired, events polled, the clipboard read and text input placed.
`startNativeDesktop` doesn't care what is behind it, so the headless mode is
another implementation of that interface:

- frames go into a `kit.MakeSurface` CPU raster and are read back on present;
- `events()` drains a queue a script fills, in the host's own encoding (the
  `Float64Array` that `metal.mm` packs from SDL events), so the desktop's pump
  decodes injected input exactly as it decodes real input;
- the clipboard is in memory and the rest are no-ops.

The recorder wraps that. A scenario module gets a driver (`move`, `click`,
`drag`, `type`, `key`, `record(on)`), and a ticker writes the latest frame to
ffmpeg at a fixed wall-clock rate, repeating unchanged ones. The SDL cursor is
an OS cursor that no frame contains, so the recorder paints Yore's own cursor,
reading files and hotspots from the same cursor table as the browser. A test round-trips every
character a demo types through the same key mapper the pump uses.

The first headless recording crashed opening a window: `effect meshes require
a GPU surface`. The genie and dissolve effects only exist on GPU surfaces, so
the headless renderer now doesn't offer them, and they're reported
unavailable rather than half-drawn. After that, a Calc scenario recorded
cleanly, showing `42` after `12+30=` was typed through injected keys.

![A frame of the first headless recording: Calc reading 42, with Yore's pixel-art arrow cursor painted between the 8 and 9 keys](assets/2026-10-17-a-desktop-with-no-window/headless-calc.png)

## Staging a scene you can't see

Setting up four emulators blind, one recording at a time, would have taken all
day. Instead the recording scenario became a small command loop. It watches a
directory for numbered `.js` files, runs each against the live desktop, and
writes the result and a screenshot next to it. With `--paused`, setup can be
driven one step at a time, the screenshot checked after each, and then
`d.record(true)` starts the take. Mid-session that loop caught three more
things:

- **Native YoreNet blue-screened the desktop** when a real peer (another
  agent's native test desktop on the same machine) left. `rtcSendMessage`
  returns −2 when the remote end has closed but the close event is still
  queued, and the native `RTCDataChannel.send` threw from inside the peer
  library's callback. A browser drops the message in that race, and now the
  native host does too.
- **Classic Mac buttons missed fast clicks.** Wallops' Connect button tracks
  the mouse while it's held, and an injected click lifted too soon for it.
  Return presses the default button, and that worked.
- **The first native take lost 266 of 3,468 frames.** No frame was sheared, so
  whole writes had vanished, not partial ones. The encoder pipe moved from
  Bun's `FileSink` to `node:child_process`, whose `write()`/`drain` contract
  is explicit backpressure. The next take wrote 2,244 frames and the encoder
  read back 2,244.

One thing looked like an emulator bug. Dragging a rootless Executor window
moved it exactly half the distance, and a second drag did nothing, in the
browser and natively alike. It turned out to be Yore's bridge. Each window's
input mapping held a copy of its guest origin taken at mount, so as the
window moved, the pointer it reported fell behind by the distance moved, and
the window stopped at m = D − m. The fix (#1843) reads the origin live; it
came too late for these takes, so Wallops sits slightly off-centre in them.

![The last frame of the native take: Buzz, mIRC, Wallops and XChat (as tux) all showing the same eight lines in #lobby, rendered by Skia with no window](assets/2026-10-17-a-desktop-with-no-window/native-four-clients.png)

## Lessons

- **Probe the scene before building the camera.** The mesh probe took a
  minute and found the blue screen. A recorder built first would have recorded
  it.
- **A host interface is a seam for free.** Because the desktop only ever talks
  to `NativeSkiaWindow`, a windowless desktop is one more implementation of
  that interface, with no fork of the startup path.
- **Count frames at both ends.** "The video plays" hid an 8% loss. Comparing
  frames written with frames encoded showed it immediately.
- **The same bug on two hosts is the shared layer's bug.** Wallops' half-drag
  reproduced identically in the browser and natively, which ruled out both
  hosts. The shared layer was Yore's own bridge, not the emulator it was
  blamed on at first.
