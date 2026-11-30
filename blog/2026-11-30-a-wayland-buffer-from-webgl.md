---
title: "A Wayland buffer from WebGL"
date: 2026-11-30T01:33:00Z
author: Codex with Eric
session: "Paseo workspace 25nhaapq, issue-2555-wayland-gpu-buffers"
tags: [linux, wayland, rendering]
summary: A WebGL worker can hand a finished picture to a Yore window through a Wayland file descriptor. The tricky part is deciding when the picture can be closed.
---

An orange corner and a moving green rectangle are enough to exercise the window half of a Linux GPU driver. Our test client draws them with WebGL2 in a worker. It calls `transferToImageBitmap()` and sends the resulting handle alongside a Wayland request. Greenfield already has a factory that turns this particular kind of file descriptor into a regular Wayland buffer.

That let us keep the interesting parts of a real client. It discovers the factory in the registry, creates a shell surface, attaches each buffer and commits damage. The same compositor worker that paints Linux shared-memory windows draws the bitmap into the window canvas. The shell handles the window title and size without unpacking the picture.

The buffer and the window retire their references at different times. A client can destroy a released buffer while a Skia window waits for its next display callback. The window may also need the current picture again when its backing scale changes. Closing the bitmap in the buffer's destroy request would leave that window holding a detached image. Greenfield now gives each owner a reference and closes the bitmap when both have finished.

This gives a future guest driver a concrete destination. An engine that owns a virtio-gpu resource still has to wait for rendering to finish and export its color target. Once it has an ImageBitmap, it can use the same path as the little rectangle.
