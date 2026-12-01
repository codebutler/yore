---
title: "Drawing where the Wayland bitmap lives"
date: 2026-11-29T23:51:03Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2554-wayland-frame-copies"
tags: [linux, wayland, rendering]
summary: A 200-pixel-wide flower sent 160,000 bytes to the desktop each time Greenfield reported its picture. Giving the compositor worker the window canvas took those bytes off the shell thread.
---

Weston’s flowers client draws a flower just 200 pixels square. To show it, Yore used to draw Greenfield’s decoded bitmap into a staging canvas, read 160,000 bytes back into JavaScript, and send those bytes to the shell. The shell then painted a second canvas for the window.

Greenfield already held the picture. The awkward part was ownership. Its Wayland buffer keeps the bitmap and closes it when the buffer dies or gets a replacement. Handing that bitmap to another worker as a transferable would detach it from its owner. The window canvas could make the trip in the other direction once, when the window mounted.

With the canvas in the compositor worker, a consecutive commit can redraw the rectangles the client damaged. A skipped commit needs different treatment. While a Skia window waits for the desktop’s frame callback, two guest commits can arrive. Drawing just the second commit’s damage could lose the first edit. A gap in the commit sequence prompts a redraw from the latest complete bitmap. Window position, decoration and input still belong to the shell.

The calculator makes a better correctness check than the flower alone. Its text, keys and thin borders provide repeatable pixels, and typing a digit exercises a partial repaint. We compared the visible calculator window on browser Skia with the reference rendering. In the final comparison, 11 of 126,111 pixels differed by one channel level at the antialiased corners. The calculator contents matched. On the DOM renderer, pressing 4 updated the display and hovering brought up its guest-drawn tooltip. The flower chooses its shape and color at launch, so its checks were visual.

A 383 × 432 calculator update used to carry 661,824 bytes from the worker to the shell. That message now carries window metadata and zero pixel bytes. Greenfield still decodes the guest’s CPU buffer, and a compositing renderer still needs a frame to present. Counting bytes at a named boundary keeps those costs visible.
