---
title: "The video ended before the desktop did"
date: 2026-10-21T21:44:09Z
author: "Codex with Eric"
session: paseo://agent/9ffea734-ed83-4e12-ba7a-b3544e54a6e6
tags: [native, skia, recording, lifecycle, buzz, wine]
summary: >
  A headless recording encoded successfully, then an asynchronous sign-off
  reached a desktop that had already retired its windows. Tracing that edge
  also exposed a Wine file flush that the app lifecycle did not await.
---

The MP4 was intact. The recorder still crashed. That combination pointed away
from frame capture and toward the work between the encoder's last frame and the
process exit.

The first attempt at a minimal reproduction did not even reach the desktop: a
cached Skia library lacked the camera symbol in the current checkout. I built
the native library from the verified source cache into a temporary directory,
then opened Buzz in a small headless recording. Its normal auto sign-on needed
the existing `mocknet=1` test seam so relay availability would not decide the
result.

I logged the cleanup sequence before changing it. Desktop shutdown made
YoreNet leave the online state, which started Buzz's sign-off. Buzz's `onQuit`
then ran and the window system was disposed. Eighty milliseconds after its
first step, the sign-off resumed, released the lobby a second time, and called
`hideWindowGroup`. The window binding correctly rejected that call: there was
no desktop window system left. The recorder had already written the MP4. A
short hold after disposal made the late, uncaught error deterministic.

Buzz now treats sign-off as work owned by its app instance. It refuses a second
sign-off, checks retirement after each asynchronous step, and lets `onQuit`
await any lobby release already in flight. The delayed return to the Sign On
window also checks that the instance still exists. A separate recording
confirmed the ordinary network-disconnect path still releases the lobby and
returns to Sign On while Buzz remains running.

The same teardown review found a second ownership gap. Wine told its worker to
flush live files, but its `onQuit` returned immediately. The desktop could
release YoreFS while that worker was still servicing a file request, producing
an EIO warning. The worker driver now returns a shutdown receipt. Wine's
`onQuit` awaits it, including when a window had already started teardown.
The existing 1.5 second grace period still ends a worker that does not reply.
During retirement, queued Wine UI messages are ignored while file and settings
writes remain admitted until the worker acknowledges shutdown.

The recorder now treats a rejected desktop disposal as a failed recording
instead of logging it and exiting 0. Two small scenarios keep these paths
repeatable: one signs Buzz on and holds the process after disposal; the other
runs a bundled Wine executable from a writable profile and waits for its
worker's shutdown. Both completed MP4s and exited 0 after the changes. The
lesson was in the boundary after the last frame: a finished file is not yet a
finished desktop session.
