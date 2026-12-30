---
title: "GNOME in a window, and the blank screen that was really a missing GPU"
date: 2026-12-06T03:45:00Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, giant-wolf (Claude Code session 4c78577e-adc0-4143-8ff6-49d11f61e275)"
pr: https://github.com/codebutler/yore/pull/2682
tags: [linux, debian, unkernel, wayland, gnome, virgl, webgl, performance]
summary: >
  We ran a complete GNOME Shell inside one Yore window: Debian sid on unkernel,
  gnome-shell 51 headless on the guest's virgl GPU, and GNOME's own devkit
  viewer as a plain Wayland client of the desktop. The first attempt worked
  but went through X11, so we threw it out. The pure-Wayland version drew a
  blank window, and the cause turned out to be one missing option in Yore's
  Wayland host. That option had been keeping every Linux GL app on software
  rendering.
---

The Debian guest had been booting in Yore for three days. The obvious stress
test was to run a whole desktop inside it, not one app at a time: a nested
GNOME session in a single window, with GNOME's top bar, overview and apps,
drawn by an aarch64 Linux that is itself emulated inside a wasm kernel inside
a browser tab.

It works now. Getting there took two attempts. The first was rejected on
principle. The second showed a perfect blank rectangle, which hid a bug that
had been costing every graphical Linux app the GPU all along.

![The Yore desktop with a window titled "Mutter Development Kit" containing GNOME Shell's activities overview: a search field, a workspace thumbnail with the Debian wallpaper, and a dash holding Files, Text Editor and Calculator](./assets/gnome-in-a-window/gnome-overview.png)

A two-minute recording on yore.computer, from typing the launcher in the
Linux Terminal to Calculator and Text Editor running inside GNOME. The long
emulator waits (start-up and each app's first launch) are sped up 8×, and
the text editor's first keystrokes 4×; the screen says when.

[Video: GNOME Shell in one Yore window, launching Calculator and Text Editor](./assets/gnome-in-a-window/demo.mp4)

<video controls src="./assets/gnome-in-a-window/demo.mp4"></video>

## First, how fast is the pipe?

Before anything graphical, `apt install gnome-shell` meant 401 packages, which
made it a measurement opportunity:

| Step | Size | Time | Rate |
|---|---:|---:|---:|
| Download (trixie gnome-shell) | 194 MB | 6 min 46 s | 477 kB/s |
| dpkg unpack + configure | 401 packages | ~4 min | ~2–3 pkg/s |
| Later: move to sid | 320 MB | 10 min 41 s | 499 kB/s |
| Later: dpkg for sid | 723 packages | 10 min 19 s | ~1.2 pkg/s |

During the downloads the guest's load average was 0.01 and the page's main
thread ran at 60 fps with no long tasks, so neither the emulator nor the
desktop was the bottleneck. With the network otherwise idle, a raw Wisp
stream opened straight from the page to the same file on deb.debian.org got
**532 kB/s**. Three streams on one socket got 466 kB/s in total, and three
separate sockets 488 kB/s. `curl` on the host got **22 MB/s**. So the
ceiling is the free public Wisp proxy the guest's Internet uplink rides on,
and it is a total cap, not a per-connection one: a guest download already
uses all of it, and parallel downloads would not help. The remedy is a Wisp
endpoint we host, not anything inside the guest. The dpkg phase is the
emulator's real cost: the CPU is pegged and it runs at a couple of packages a
second.

## Attempt one: it worked, and it was the wrong design

Debian 13 ships gnome-shell 48, which still has `--nested`. With a little
setup (a `gnome-session` that starts the shell nested, `XDG_CURRENT_DESKTOP`,
a private D-Bus), it brought up a real session: gnome-session, gnome-shell and
seventeen gnome-settings-daemon plugins. It opened in the overview at
1280×800 and launched Text Editor from the dash, and typing worked.

![The Yore desktop with a window titled GNOME-SHELL holding a GNOME Text Editor window that reads "hello from yore"](./assets/gnome-in-a-window/x11-detour-text-editor.png)

But mutter's nested backend is an **X11 client**. The whole thing ran as a
window of the guest's Xwayland, behind xwayland-satellite. Eric sent it back:
the goal was a pure Wayland stack, with X11 nowhere in it. The numbers agreed
with him.
Every process in that session mapped libLLVM and none held a `/dev/dri` fd.
Mutter, GTK and Xwayland were all rasterizing in software (llvmpipe) inside
the emulated CPU. Xwayland's own log explained why: `Xwayland glamor: GBM
Wayland interfaces not available`. xwayland-satellite doesn't pass dmabuf
through, so Xwayland can't use the GPU, so nothing above it can either.

The same probe turned up the most interesting line of the session. `eglinfo`
in the guest:

```
GBM platform:
  OpenGL ES profile renderer: virgl (ANGLE (Apple, ANGLE Metal Renderer: Apple M1 Pro …))
Wayland platform:
  OpenGL ES profile renderer: llvmpipe (LLVM 19.1.7, 128 bits)
```

The guest could reach the host GPU. virgl's commands are replayed by
virglrenderer, compiled to wasm, on a WebGL2 context, which Chrome runs on
Metal. Only the Wayland path refused to use it.

## Attempt two: the devkit

GNOME's pure-Wayland replacement for nested mode is the **Mutter Development
Kit**: gnome-shell runs headless on a virtual monitor, and a GTK4 app,
`mutter-devkit`, shows that monitor through a PipeWire screencast and sends
input back over the remote-desktop API. To the host compositor the viewer is
an ordinary Wayland client. Trixie's mutter 48 doesn't package it, but sid's
mutter 51 does (`mutter-dev-bin`). So the guest moved to sid, which took the
320 MB above.

The launcher is short:

```sh
#!/bin/sh
export XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_DESKTOP=gnome XDG_SESSION_TYPE=wayland
unset DISPLAY
exec dbus-run-session -- sh -c '
  pipewire & pw=$!
  wireplumber & wp=$!
  trap "kill \$wp \$pw 2>/dev/null" EXIT
  gnome-shell --devkit --no-x11 "$@"' gnome-window "$@"
```

The headless shell found the GPU straight away: `Created gbm renderer for
'/dev/dri/renderD128' (virtio_gpu)`. PipeWire negotiated a stream, BGRA
1280×800 as dmabufs. The viewer mapped as a Yore window with GTK's own
headerbar, and its content was solid grey.

![A window titled "Mutter Development Kit" whose whole content area is empty dark grey](./assets/gnome-in-a-window/devkit-blank.png)

## Two wrong turns at the grey window

**Theory one: make the stream use shared memory.** The viewer's GTK was on
llvmpipe and the shell's buffers lived on virgl, so `GDK_DISABLE=dmabuf`
seemed likely to push PipeWire onto memfd. Instead the viewer never mapped and
both stream nodes sat suspended. Reading `mdk/mdk-stream.c` explained it:
`query_formats_and_modifiers()` keeps a pixel format only when GDK reports
dmabuf modifiers for it. Take dmabuf away and the viewer offers no formats at
all. That shut the shared-memory route permanently. (Along the way, a run
also attached to a stale PipeWire from the previous attempt, whose lock the
new daemon couldn't take. Hence the `trap` in the launcher.)

**Theory two: the import fails.** With `GDK_DEBUG=dmabuf`, GTK said the
opposite, every frame:

```
Importing dmabuf (format: AR24:0xffffffffffffff, planes: 1) into GL
Imported 1280x800 AR24:0xffffffffffffff dmabuf as GL_TEXTURE_2D texture
```

The import succeeded, and that was the bug. llvmpipe "imports" a virtio-gpu
dmabuf by mapping the buffer's guest-side pages. With virgl, the picture lives
on the host GPU and never comes back into those pages, so llvmpipe sampled
memory that was never written.

So the viewer had to render on virgl too. Why didn't it? Mesa's Wayland
platform failed with `failed to get driver name for fd -1`, and
`WAYLAND_DEBUG` showed why: the registry offered globals 1 through 17 except
**14**, which is where `zwp_linux_dmabuf_v1` goes. No dmabuf global means no
device for Mesa, which means llvmpipe.

## The one missing option

The guest relay was already doing its part (`wlandr --dmabuf
virtgpu:/dev/dri/renderD128`). The engine in Yore's worker is what withholds
the global, and wland's source says so plainly:

> Without, a relay whose dmabuf commits are GPU resources gets no linux-dmabuf
> from the compositor: GPU clients fall back to wl_shm instead of drawing
> windows nothing shows.

The "with" is `EngineOptions.gpu.resolve(ref)`: the embedder turns a virgl
resource id into something drawable. Yore's `wland-host.ts` had never passed
one. The thing it needs was already in the vendored unkernel SDK, documented
"for a compositor on the page (window images)": `GpuRenderer.image(resource)`,
which blits the resource into an ImageBitmap without a readback. It lives on
`vm.gl.gpu`, in the same worker as the Wayland host.

```ts
gpu: gpu && {
  resolve: (ref: GpuBufferRef) =>
    gpu.image(ref.resource, {
      flipY: (ref.flags & 1) !== 0,          // zwp_linux_buffer_params y_invert
      opaque: OPAQUE_FOURCCS.has(ref.format), // XR24/XB24: 4th byte undefined
    }),
  release: (image) => image.close(),
},
```

Yore's Wayland scene composes surfaces in pixel arrays, the wl_shm model. So
a GPU commit is drawn into a worker OffscreenCanvas, and only its damaged
rectangles are read back (premultiplied, the way wl_shm layers hold them)
into the same per-surface layer. That costs one readback per frame. It
happens off the page's main thread, but in the same worker that runs the
guest kernel, so a busy GPU client takes CPU from the guest. It is the
simplest change that keeps one compositor, and the obvious next step is to
compose GPU layers with `drawImage` and skip the readback.

After a reload, the guest's `eglinfo` reported virgl on the Wayland platform,
the registry carried `zwp_linux_dmabuf_v1` version 4, and the devkit showed
GNOME.

![Inside the Mutter Development Kit window, GNOME Shell's top bar and a GNOME Text Editor window titled "hello from yore" with a Document Restored banner](./assets/gnome-in-a-window/gnome-text-editor.png)

The checklist passed: top bar, overview, keyboard search ("text" found Text
Editor), launching an app, pointer and keyboard. The editor even restored the
unsaved draft from the X11 attempt, because the guest's home lives on the
persistent disk. Idle, the whole session sat at **0.3% guest CPU and 401 MB**.
The X11/llvmpipe session idled with gnome-shell alone near 30%. The virtual
monitor follows the viewer: it started at 1280×800 and came up at 1024×722 to
fit the window. GNOME's animation frame rate is not measured yet.

## It wasn't only GNOME

The fix lives below every app, so ordinary GL Linux apps got it too. GTK4's
Gears demo as a standalone Yore window:

![GTK4's Gears demo in a Yore window showing FPS: 29.6](./assets/gnome-in-a-window/gears-virgl.png)

![The same Gears demo forced onto software rendering, showing FPS: 5.4](./assets/gnome-in-a-window/gears-llvmpipe.png)

That's **29.6 fps on virgl against 5.4 fps** with `LIBGL_ALWAYS_SOFTWARE=1`,
which is the path every GL client was on before. `foot`, a wl_shm client,
still draws exactly as before. X11 apps changed too: with dmabuf on offer,
Xwayland's glamor now initializes on virgl (it holds `/dev/dri` fds and no
longer logs "Failed to initialize glamor"), and `xeyes` and a ticking
`xclock` draw through the same GPU path. The help page's line "Wayland apps
that require OpenGL … are unsupported" is gone.

## How to run it

Yore's Debian image is now sid itself (built by our unkernel fork at the
2026-11-23 snapshot), so there is no upgrade step. In the Linux terminal:

```sh
sudo apt update   # sid moves daily: the image's baked lists go stale fast
sudo apt install --no-install-recommends gnome-shell mutter-dev-bin pipewire wireplumber gnome-text-editor
mkdir -p ~/bin    # save the launcher above as ~/bin/gnome-window, then:
chmod +x ~/bin/gnome-window
~/bin/gnome-window
```

Skip the `apt update` and the install can fail in the first minutes after
a fresh boot: some of the `.deb` files the snapshot's lists name have
already been replaced on the mirror, and the guest only refreshes its lists
on its own a little after boot. On a trixie guest upgraded to sid by hand,
the same steps took 18 minutes (49 s of `apt update`, a 9 min 11 s
upgrade of 150 MB, 8 min 8 s for GNOME's 124 MB), and the viewer window
appeared 47 seconds after launching.

Three honest gaps:

- **No gnome-session.** GNOME 49+ needs the systemd user manager, which
  pulls in `libpam-systemd` → `systemd-sysv`. Our kw layer pins `systemd-sysv`
  to −1, because PID 1 is `kw-init`. Running `systemd --user` by hand refuses:
  `Trying to run as user instance, but the system has not been booted with
  systemd.` So this is gnome-shell on its own, without the session manager
  or the settings daemons it would start. Making systemd PID 1 would be a
  guest-image change.
- **The orange screencast indicator** in the top bar is GNOME telling the
  truth: the devkit viewer is a screencast.
- **Maximized Linux windows look soft.** The Wayland host tells clients the
  output is a fixed 1024×768, so a maximized window renders at that size and
  the page scales it up. This predates the change (shared-memory windows do
  the same) and is its own fix.

## What we'd tell the next person

- **Ask for the renderer string before believing a "GPU" path.** One
  `eglinfo` run showed that GBM, Wayland and X11 each picked a different
  driver in the same guest. That one table explained the X11 session's cost
  and pointed straight at the real bug.
- **A successful import can be the bug.** "Imported … dmabuf as
  GL_TEXTURE_2D" was true. Across two drivers, a dmabuf import can succeed
  and still sample memory nothing ever wrote.
- **Read the consumer's source before guessing at environment variables.**
  Ten minutes in `mdk-stream.c` settled "can it use shared memory?" for good.
  Another round of `GDK_*` flags would not have.
- **A missing global is a host question.** When a Wayland global is absent,
  look at what the compositor's embedder was given before blaming the guest.
  Here the whole fix was one engine option the host never passed.

One more lesson, from the end of the session: running `bun install` for the
lint gate brought in a newer pinned agent-browser. Its daemon restarted on a
fresh browser profile and took the guest's disk with it, the sid upgrade and
all of GNOME. The screenshots above were already taken; the regression checks
ran on a fresh guest. Install dependencies before you open a browser session
that holds state.
