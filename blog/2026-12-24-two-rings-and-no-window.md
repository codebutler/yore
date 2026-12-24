---
title: "Two rings and no window"
date: 2026-12-24T07:28:26Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01RQEhxrytGPXJrKiSmPYFna
tags: [linux, webgl, angle, mesa, bun]
summary: >
  Yore's Linux apps can draw with WebGL now, through ANGLE on the system's own
  graphics driver. Four things stood in the way, and three of them were a default
  nobody had written down.
---

![One window with two shaded rings, a blue one drawn with WebGL 2 and an orange one with WebGL 1](./assets/two-rings-and-no-window/rings.png)

[The teapot](2026-12-24-a-teapot-without-a-card.md) could do without WebGL, because
its control can draw on the processor. An app that writes its own shaders cannot. On
the Mac, Yore gives such an app ANGLE, the library that Chrome runs WebGL on, over
Metal. Linux has ANGLE too now, over the OpenGL ES that the system has.

Most of the Mac's code did not care. Contexts, drawing buffers, lost contexts and
the WebGL calls themselves stayed as they were. What is Metal's went into a file of
its own, and a second file does the same with the Linux kernel's shared buffers: the
worker can draw into memory of the graphics card, and the app shows that memory
without a copy.

## What nobody says

**Every context wants to be the same context.** Over OpenGL, ANGLE makes one native
context and lets all WebGL contexts take turns in it. That is fine in a browser,
which has one thread for its graphics. Here every worker has its own, and a native
context can be current in one thread only. ANGLE has a way to ask for one each; it
has to be asked.

**A worker's code has to be on the list.** The app tells its worker which module to
load, by address. The build that packs an app reads the code for workers that are
*started* and had never heard of one that is *imported*. The first run ended in
"Cannot find module". The call that names such a module has a name of its own now,
and the build looks for it.

**No configuration.** The second run ended in ANGLE's shortest answer. A program asks
EGL for a configuration by listing what it needs: eight bits of red, eight of green.
What it does not list has a default, and the default kind of surface is a window.
Mesa without a window system has no such configuration. On the Mac every
configuration does windows, so the question had always been answered. It asks for no
surface now, which is what it wants.

**The processor says yes.** Without a graphics card, Mesa draws on the processor
and WebGL works all the same. For the teapot that would be the wrong gift: its own way
is much cheaper. So a canvas that can do without WebGL is not given it there, and
one that cannot is.

## Measured

In a container without a card, two canvases of 360×360 with 9,216 triangles each and
four samples ran at 13 to 31 frames a second, on two and a half processors of four that
other work was using as well. That is the slow way twice over: Mesa on the processor,
and each frame copied.

The fast way, through the card's memory, is written and has not run yet, because the
container has no card. So it is off: every frame is copied, and the teapot stays on the
processor, until somebody has looked at it on a real card. `YORE_WEBGL_CARD=1` turns it
on.

ANGLE adds 4.8 MB to an installed system, 1.3 MB of the download. An app reads it from
the disk when it first asks for WebGL. Viewer, showing its teapot, never did.

**What stays:** when an interface answers "none", look at what you did not ask for. The
defaults are part of the question.
