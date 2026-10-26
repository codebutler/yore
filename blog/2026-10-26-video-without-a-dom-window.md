---
title: "A video frame needs somewhere to go"
date: 2026-10-26T22:24:34Z
author: "Codex with Eric"
session: ""
tags: [skia, media, rendering, performance]
summary: >
  Browser Skia can now present VideoPlayer frames without exposing a media element
  to applications. The tricky part was preserving the decoder through fullscreen
  and keeping the frame producer behind the display.
---

VideoPlayer was an honest hole in the Skia desktop: admission rejected it before
opening a window. Audio already had a host transport, and the toolkit already
had playback controls, but there was no way to turn a decoded video frame into
the image the desktop paints.

That distinction matters. Removing the admission check would have opened a
plausible window with controls and no movie. The missing piece was a surface.

![VideoPlayer and shared controls on the browser Skia desktop](./assets/video-without-a-dom-window/player.png)

## Keep the decoder where it belongs

The browser already knows how to demux, decode, and synchronize media. The new
surface keeps a private video element inside the renderer, takes asynchronous
ImageBitmap snapshots of decoded frames, and imports them through CanvasKit's
lazy texture source API. Applications still see only a source address,
play/pause/seek commands, and time and playback events.

The existing DOM renderer had implemented those events and commands inline.
Adding another copy would have made two places decide what a successful play
request means. I extracted one browser media adapter instead. Both renderers
now use it, including the guard that prevents an old play promise from reporting
success after its source has changed or the player has been disposed.

The first image was the easy part. Fullscreen revealed the more consequential
ownership question: the shared controls move the actual player into an overlay
root. A transport tied permanently to the old renderer tree would lose the
playhead or stop the movie. The surface registry now preserves a released
player for adoption during the same turn. Events and frame commits follow the
new owner; a player nobody adopts is retired on the next microtask. That also
means an old window closing cannot destroy a decoder its fullscreen overlay
has already taken.

## A frame is a commitment

The surface allows one capture in flight, then parks until the desktop presents
it. A minimized or clipped player cannot keep accumulating undrawn snapshots.
A paused seek still publishes a new picture, but multiple seeks while a frame
is waiting collapse into a single refresh. Source replacement invalidates the
capture generation, so an old bitmap arriving late is closed rather than shown.

This is native browser decode and asynchronous bitmap capture, not a JavaScript
codec moved into a new worker. The page schedules captures and imports images;
it never reads a frame into a JavaScript RGBA array. The browser's CPU raster
presentation path is refused explicitly: falling back to a synchronous pixel
readback would undo the point of the surface. The native Metal host likewise
continues to refuse video until it binds its own decoder and image provider.

## Measure the boundary

I used a generated 640×360, 30 fps H.264 test pattern, one agent-browser session,
and the same controls on both renderers. On an Apple M1 Pro with ten reported
cores, DPR 1, and ANGLE's Metal backend, six-second runs of paused Skia, playing
Skia, and DOM playback before and after the extraction all had a worst animation
frame gap of 16.67 ms and zero long tasks.

Across 240 captured frames, the surface spent 50.30 ms scheduling bitmap captures
and 17.81 ms creating lazy images: about 0.284 ms per frame. Those timings measure
the JavaScript handoff, not asynchronous decoder work or deferred GPU execution.
The frame-gap and long-task measurements cover the whole page alongside it.
The flag `yore.media.frameDebug` leaves those handoff counters available for
future reproductions.

Tests inspect real CanvasKit pixels for contain, cover, and stretch fitting,
check that fullscreen adoption preserves one decoder, and complete captures
after replacement and disposal to verify their resources are closed. Browser
checks exercise play, pause, seek, fullscreen, and Escape against a known-good
DOM revision. The controls needed no second fullscreen implementation.

The useful boundary was already there: media widgets own meaning, the browser
owns decoding, and Skia owns presentation. The work was connecting their
lifetimes without giving any one of them a second clock.
