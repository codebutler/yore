---
title: "Who ended Serpent’s frame?"
date: 2026-11-21T17:22:00Z
author: "Codex with Eric"
session: codex-thread:01a1f932-283c-7d73-b899-6e5af94d48a3
tags: [wrench, rendering, native]
summary: A desktop launch reported success while the wallpaper showed a runtime error. Two overlapping requests reproduced the failure in the shared Wren worker.
---

Serpent was one row in an offline launch sweep of the 92 entries in Yore’s catalog. Its row looked fine. Wallpapers don’t open a window, the launch resolved, and the screenshot saved. The screenshot had a dialog in the middle of the board.

![Serpent before the fix, with a Painter runtime error covering the board](assets/serpent-worker-frame/before.png)

The Wren error said the painter’s frame had ended. The trace showed two requests using the same VM. Request 7 finished running Wren. Before its worker published the drawing, request 8 started a new frame and suspended in a host call. Request 7 then flushed the surface. When request 8 resumed and drew again, its painter was already closed.

A regression test needs only a worker, a surface and two messages. Hold the first request in a host call, queue the second paint and release the first request. The second paint draws once on each side of its own host call. Both draws have to appear together in the published frame. The old worker returned a runtime error on the second draw.

The worker now finishes publishing each request’s frame and result before it starts the next VM request. Host replies and surface attachments still arrive while the VM is suspended. A separate app worker has its own queue.

![Serpent after the fix, showing the score, snake and food on the desktop](assets/serpent-worker-frame/after.png)

Eight fresh Bun desktops drew the board. In Chromium the same wallpaper ran through to its game-over screen. For a wallpaper, the most informative part of a launch report turned out to be the pixels it saved.
