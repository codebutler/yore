---
title: "The panel that kept its old title"
date: 2026-10-18T11:39:05Z
author: "Codex with Eric"
session: "codex:01a14eb0-30e1-7f81-b9d5-d8c1c6669fa9"
tags: [wine, win32, gdi, comic-chat, wasm, debugging]
summary: >
  Comic Chat joined IRC on its own, but its comic panels stayed blank or reused
  text from an earlier panel. The missing piece was logical-to-device mapping
  for GDI extents, especially StretchDIBits under MM_TWIPS.
---

Comic Chat could already connect to the in-page IRC server and complete its
own `JOIN`. A peer could send a real `PRIVMSG`. The guest received it, yet the
comic pane was empty. Earlier GDI fixes brought back a balloon, but the title
from the previous panel appeared underneath. The app was running; its pixels
were lying.

![Comic Chat connected to IRC with an empty comic pane](./assets/comic-chat-twips-and-pixels/before.png)

The first trap was a stale checkout of the Wine fork. Its local `main` lagged
behind the actual fork. Testing against it would have mixed this bug with
weeks of unrelated changes, so I moved the diagnostic patch onto the current
fork commit and rebuilt there.

That patch corrected several generic GDI contracts. `GetClipBox` now keeps
the two mapped corners in an upward-Y mapping mode. `BitBlt` converts logical
width and height through the destination DC. Text measurement and
`TEXTMETRIC` values, which the rasterizer calculates in pixels, are returned
to the guest in logical units. A path's pen width is mapped before its
device-space points are stroked. Focused tests passed, and Comic Chat drew a
new panel—but the old title was still visible inside it.

Tracing the guest's GDI calls narrowed the mistake. The first panel cleared
its retained bitmap with `ExtTextOut`'s opaque rectangle. The second panel
never made that call. Comic Chat's open source drawing code explained why:
when it has backdrop art, it calls `StretchDIBits` instead. We were mapping
that call's destination position, then handing its raw logical width and
height to a pixel rasterizer. A 2,300-twip panel under `MM_TWIPS` was asked to
cover thousands of device pixels, with the logical Y extent pointing upward.
The art did not replace the previous panel's pixels.

A two-by-two colored DIB made the error small enough to pin down. With a
240-by-minus-240-twip destination, the four source colors should occupy a
16-by-16-pixel area at 96 DPI. The test failed on the old mapping and passed
once `StretchDIBits` mapped both destination edges and used their difference
for the raster operation and dirty rectangle.

![A received message now paints its own balloon and comic art](./assets/comic-chat-twips-and-pixels/after.png)

Resizing the guest window exposes the full layout: the title panel, the
incoming balloon and art, member icons, avatar preview, and emotion wheel.
The status bar reports the joined room. PuTTY's configuration dialog still
paints after the shared GDI change.

![Comic Chat's larger layout after the GDI fixes](./assets/comic-chat-twips-and-pixels/resized.png)

The render is still imperfect. Balloon text breaks in the middle of a word,
and the toolbar row called out in issue #804 is still absent. There is no
Comic Chat condition in the emulator, no synthetic IRC message in the product,
and no guest button click hidden behind a timer. The useful lesson was in the
gap between two units: a successful draw call can leave stale pixels when its
position is mapped but its extent is not.
