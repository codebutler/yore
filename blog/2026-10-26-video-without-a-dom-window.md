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

The CanvasKit declaration said it owned its texture source. That was not the
whole story. Review checked the pinned JavaScript bundle and found that its
cleanup callback closes a VideoFrame, but does nothing for an ImageBitmap.
My first test double had repeated the declaration's assumption, making image
deletion close the fake bitmap automatically. It therefore proved the wrong
thing. The surface now retains each bitmap beside its image and closes it
explicitly on replacement, source change, and disposal. A test against the
actual vendored CanvasKit locks in that ownership behavior; the fake no longer
hides it.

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
it. One lookahead frame callback can mark the picture dirty while presentation
is pending; it never captures another bitmap. That avoids dropping every other
frame when source video and display both run at 60 Hz. A minimized or clipped
player cannot keep accumulating undrawn snapshots.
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
future reproductions. A separate window-budget sample charged 114.8 ms to the
video window over six seconds of playback, including 94.0 ms of paint; the
paused control cost 0.2 ms. The largest observed window slice was 3.4 ms.

The review follow-up used a looping 60 fps clip for a two-minute sample. It
captured 7,168 frames in 119.54 seconds: 59.96 fps. Instrumenting the real bitmap
close calls showed one live bitmap during playback, at most two during
replacement, and zero after disposal; all 14,771 captures were closed by the
end of the longer browser session. Browser process-tree RSS was 1,259 MiB at
30 seconds and 1,301 MiB at 120 seconds, with garbage-collection drops along
the way. That short sample does not establish a long-term memory plateau, but
it verifies that bitmap ownership is bounded instead of leaking every frame.

Tests inspect real CanvasKit pixels for contain, cover, and stretch fitting,
check that fullscreen adoption preserves one decoder, and complete captures
after replacement and disposal to verify their resources are closed. Browser
checks exercise play, pause, seek, fullscreen, and Escape against a known-good
DOM revision. The controls needed no second fullscreen implementation.

The follow-up retired VideoPlayer’s last huge-input exemption. Its host fixture
receives each hostile source unchanged and supplies a small decoded frame; the
real CanvasKit painter must sample that image and produce the expected pixel
on both the first and scrolled pass. All four sources, including a 100K-character
line and 10 MB text, stay at one scene node and zero shaped characters. With
video covered, the gate no longer needs any recording-only host fallback.

A manual GPU-loss check also kept a paused frame intact. I paused the generated
clip at 5.5 seconds, called `WEBGL_lose_context`, and cleared the visible canvas
so an old presentation could not masquerade as recovery. Restoring the context
repainted the frame without resuming playback: all 727,040 bytes in the sampled
video region matched. That was Chromium on ANGLE Metal on the same M1 Pro, not
a promise about every GPU backend.

The useful boundary was already there: media widgets own meaning, the browser
owns decoding, and Skia owns presentation. The work was connecting their
lifetimes without giving any one of them a second clock.
