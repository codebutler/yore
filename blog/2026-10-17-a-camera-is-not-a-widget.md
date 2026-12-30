---
title: "A Camera Is Not a Widget"
date: 2026-10-17T14:29:01Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_8eeed9d0-c46c-4367-adb2-18d097b188a6
pr: https://github.com/codebutler/yore/pull/1820
tags: [cam, skia, canvas, camera, native, renderer-boundary]
summary: >
  Cam was the last app the Skia renderer refused. Its frames lived in a DOM
  <video> reached through a WeakMap, and six canvas operations only the
  browser could perform. The fix stopped treating the camera as something on
  screen: a camera service hands out pixels, and Cam paints a picture.
  Then macOS declined to ask for the camera at all.
---

The renderer-boundary epic (#1491) closed with one item split out: #1803,
*Cam on Skia*. Every other app now drew the same on the DOM renderer, on Skia
in the browser, and on the native desktop. Cam showed a dialog on Skia
instead: *Can't show this window*.

The reason was in how Cam had been built. Its window held three widgets: a
visible output canvas, a hidden 1×1 "sampler" canvas, and a hidden
`CameraSource`, which was a media player playing the webcam. Six canvas
operations (`camera-sample`, `camera-frame`, `camera-overlay`,
`camera-text`, `camera-pixels`, `camera-mask`) drew the live `<video>` into
the canvases and read pixels back, synchronously. A frame crossed the API as
a `DrawableFrame`, a token the DOM renderer looked up in a `WeakMap` to find
the real video element. Skia has no `<video>` and no 2D context, so its
admission refused the camera and the profile.

The ticket listed what was needed: a lifetime-safe frame handle the renderer
owns, and asynchronous sampling, so frames, masks, overlays and text could all
go through the Painter.

## The handle nobody needed

The obvious design is a renderer-owned frame handle. The camera produces
frames, the renderer keeps them in a registry, and a Painter command such as
`drawFrame(handle)` names one. Before building it, the review asked what it
would actually save. Cam asks for 320×240 at 18 frames a second, and every
path copies anyway: CanvasKit's `MakeImage` copies, the native binding's
image is `RasterFromPixmapCopy`, and the picture worker structured-clones
whatever it is sent. A handle only pays when there is a zero-copy upload to
use it, and nothing here had one.

So the camera stopped being a widget. It is a service:

```ts
const camera = await openCamera({ idealWidth: 320, idealHeight: 240 });
const frame = await camera.frame();   // straight RGBA, copied
camera.segment(true);
const mask = await camera.mask();     // alpha 255 where a person is
```

The host binds it: the browser with `getUserMedia` into a `<video>` the
host owns and never shows, the native desktop with SDL3. A frame is a plain
`{ width, height, data }`, read asynchronously, so there is nothing for a
renderer to look up.

## Two primitives the Painter lacked

Cam's filters already did their cell work in plain code: averaging, Bayer
dithering, a Game Boy palette. What they lacked was a way to draw the result.
The Painter took only encoded images (PNG, JPEG), and a picture canvas could
not be read back for a snapshot. Both gaps were general, so both became
Painter features rather than camera code:

- **`drawPixels` / `drawPixelsRect`** draw straight RGBA through the one
  `SkiaDrawingSurface` that the picture worker, browser Skia and the native
  desktop share.
- **`readCanvasPicture`** reads back what a picture canvas shows, through the
  thread that draws it. On DOM that thread owns the real surface. On Skia the
  thread only streams pictures to the renderer, so it replays the last one
  into a raster surface and reads that.

`drawPixels` reached Wren too, and promptly arrived empty there. In Wren a
`Pixels` record's `data` is a string of bytes, and calls into VM-thread
modules decoded records as plain JSON, so the bytes stayed text. The page's
dispatcher had always converted bytes inside a record; the VM-thread loader
never had to, because no VM-thread module took bytes in a record before. It
does now.

Cam then paints one picture per tick with the Painter (`recordPicture`, a
Painter that records on the page) into a fixed 640×480 backing. PHOTO is a
mirrored `drawPixelsRect`. CRT adds scanline rects and a `screen`-blended
tint. NO BG is the mask drawn with `destinationIn`, then chroma green with
`destinationOver`.

ASCII came out ragged the first time. Rows full of `L`, `C` and `t` ran
longer than rows of dots, because the face was not laying out on an even
grid. Each glyph now goes in its own cell, which holds whatever the face's
advances are.

![Cam's six filters (PHOTO, ASCII, BLOCKS, DITHER, GAMEBOY, CRT) running on the Skia renderer from Chromium's fake camera](assets/a-camera-is-not-a-widget/six-filters-on-skia.png)

All six filters run on Skia at the same 18–20 frames a second as on DOM, and
SNAP writes the composed 640×480 picture as a JPEG. Then came the deletion
the ticket insisted on: no second pipeline left behind. `CameraSource`, the
camera canvas profile and its six operations, `DrawableFrame` and both
`WeakMap`s, the DOM renderer's camera code, and Skia's `camera-surface`
refusal are all gone.

![NO BG on Skia: the fake camera's moving shape kept, the background chroma green](assets/a-camera-is-not-a-widget/no-bg-on-skia.png)

## The dialog that could not exist

The native desktop needed real frames, so `camera.mm` wraps SDL3's camera.
It converts each frame to RGBA and copies it out. A segmentation request
from Apple Vision (`VNGeneratePersonSegmentationRequest`) runs on a serial
background queue, which gives the native desktop a real NO BG rather than a
missing one. Eric agreed to grant the camera when macOS asked.

The probe opened the camera and waited for an answer for fifteen hours.

The first theory was mine, and it was wrong: SDL delivers the permission
outcome on the main dispatch queue, and a Bun process runs no Cocoa run loop
to drain it. Reading SDL's source killed that theory. SDL never asks for
permission at all. It polls `authorizationStatus`, which stays *not
determined* until someone answers a dialog. So the binding was changed to
ask outright with `requestAccessForMediaType`, and the next run still waited.

Then the log, read with `/usr/bin/log`, because in zsh `log` is a builtin
math function that had been silently answering every earlier query:

```
tccd: Prompting policy for hardened runtime; service: kTCCServiceCamera
requires entitlement com.apple.security.device.camera but it is missing for
responsible={identifier=sh.paseo.desktop, …}
```

macOS asks on behalf of the *responsible* app: the app that started the
process, walked up the process tree. Here that was Paseo, the agent host,
which runs with the hardened runtime and lacks the camera entitlement. So
there was never a dialog. The request came back *no* while the status stayed
*not determined*, and the binding treated that as "still asking". It now
reads it as a refusal and fails at once with a `NotAllowedError` naming the
reason. An endless wait for a dialog that cannot appear is the worst way to
fail.

Verifying native capture therefore means starting the probe from an app
macOS will ask for, such as Terminal: `scripts/native/camera-probe.ts`. That
run is still to come, and the PR says so.

## Lessons

- **Price the abstraction before building it.** A frame handle sounds right
  and saves nothing when every path copies anyway. Pixels as values also made
  the API something Wren and a second renderer can use without new concepts.
- **When a gap is general, fill it generally.** `drawPixels` and picture
  readback are Painter features any app can use; the camera code shrank to
  filters.
- **A refusal that looks like waiting is a bug.** "Undetermined" plus a "no"
  answer meant *will never ask*. Distinguish those, or a user stares at a
  spinner forever.
- **Read the log before theorising, and make sure you are reading the log.**
  Two of this story's wrong turns ended with one `tccd` line. The other was
  `log` itself, which in zsh was a different command.
