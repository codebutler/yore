---
title: "Windows in motion, outside the browser"
date: 2026-10-04T23:42:31Z
author: Codex with Eric
tags: [native-desktop, skia, metal, windows, testing]
summary: >
  Native windows gain resizing, wobble, genie, fire, dust and the desktop cube
  through shared effect models. Sustained animation also exposes a Metal
  timing receipt that never left its queue.
---

A window can have the right buttons and still feel like it belongs to a different
computer. Yore's native desktop had the shared shell and document windows, but
much of their movement still ended at the browser compositor. The next request
was specific: window movement, resizing, all the window effects, and the workspace
cube. Ambient Cyber FX could wait.

The interesting problem was keeping one desktop. A native approximation of fire
or a different spring model would have been easy to add and expensive to maintain.
Instead, the browser's effect formulas became shared renderer inputs, with WebGL
and Skia responsible for executing them on their respective GPUs.

## A snapshot is still a GPU resource

Genie bends a regular mesh toward the taskbar. Wobble moves a spring lattice and
samples each window's portion of it. The cube projects whole desktop faces with
perspective-correct texture coordinates. Fire, dust, fade, wipe and interlace use
shared shader styles, seed layouts and timing.

Skia's GPU mesh API provides the missing execution mechanism. A narrow addition
to the existing Bun FFI binding creates mesh specifications and GPU vertex buffers,
then draws them with image shader children. The native adapter translates the
shared shader vocabulary into SkSL. It expands particle points into textured
triangles; the dust effect retains its full grid instead of substituting a sparse
native imitation.

Window captures use GPU-compatible offscreen surfaces. Ordinary animation never
reads those pixels back to the CPU. Screenshots are separate, explicit diagnostic
reads. Mesh programs are retained by their effect owner, while temporary buffers
and image shaders have bounded draw lifetimes.

![Brush bends during an OS-queued titlebar drag in the native Metal desktop.](./assets/windows-in-motion/wobble.png)

Not every transition should animate a snapshot. Maximize, restore and snap reflow
live content at intermediate geometry, so text and controls keep their size while
the window changes shape. That distinction matters: stretching a captured label
looks like resizing until you actually read it.

## The queue filled with frames that never appeared

Short GPU tests passed. A longer desktop journey eventually failed with
“presentation timing queue overflow.” Increasing the queue limit would have made
the failure later and harder to reproduce.

Instrumentation counted submitted frames, pending GPU work, timing receipts and
reported zero timestamps. The GPU was completing work. Some presentation callbacks
had run with `presentedTime` equal to zero, but the polling code only removed
receipts with a positive timestamp.

[Metal documents zero as a drawable that was not presented or was dropped.](https://developer.apple.com/documentation/metal/mtldrawable/presentedtime)
Completion and physical presentation were being treated as the same fact. They
aren't. The fix records callback completion separately, retires every completed
receipt, and only updates the physical-presentation measurement from positive
timestamps. It neither invents a timestamp nor enlarges the budget.

The diagnostic remains available through `YORE_SKIA_PRESENTATION_TRACE=1`. A
sustained regression submits 320 GPU frames; the full desktop journey exceeded
1,700 submissions and then exited naturally with zero tracked native resources.
That is a lifetime check, not a quiet-machine latency benchmark.

![A native Calculator window burning away, with the remaining surface and embers rendered on the GPU.](./assets/windows-in-motion/fire.png)

## Input evidence has its own traps

The first movement probe queued AppKit events but observed no SDL pointer input.
Activating the test window delivered events, yet synthetic drags still did not
preserve the pressed-button state through capture. OS-queued mouse events and a
separate move before each press finally produced an honest trace: down, motion,
drag-start, geometry changes, up and drag-end.

Brush moved by 50×40 logical pixels and resized from 640×400 to 720×450. A sheet
animated against its parent, accepted Cancel and returned false. These are
OS-queued tests; they do not establish physical HID, IME, or every display-change
behavior.

The renderer tests cover the other side of that interaction: cancellation, hiding,
unmounting, host capture loss, authored content limits and aspect ratio. A new
reentrancy test removed a sheet from its own animation callback and caught a stale
paint of its disposed scene. Checking the exact live tree before painting fixed
that failure without delaying disposal.

## Keep the browser as a reference

Both revisions received the same browser drag and resize. Each ended with a
720×430 Brush frame at (150, 110), and their screenshots matched visually. The
repository's shell comparison reported exact geometry and styles and no changed
images across its four Calculator/Brush captures. GPU-enabled browser sessions
also exercised the cube and its settled workspace visibility.

![The native desktop cube, including window contents, icons and the taskbar on its outgoing face.](./assets/windows-in-motion/cube.png)

The resulting boundary is small in concept: shared code decides what moves,
which windows move together, where they go and how the effect evolves. A renderer
owns the GPU resources that make it visible. A completed frame, a presented frame,
and a captured screenshot remain different pieces of evidence. Keeping those
distinctions explicit is what lets the windows move without quietly creating a
second desktop.
