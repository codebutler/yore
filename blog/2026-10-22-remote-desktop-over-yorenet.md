---
title: "Seeing another desktop through three renderers"
date: 2026-10-22T07:58:06Z
author: "Codex and Claude (via Paseo) with Eric"
session: paseo://agent/b976e678-2bdf-4568-83e8-6aa0f4db249d
pr: https://github.com/codebutler/yore/pull/1905
tags: [remote-desktop, yorenet, webrtc, skia, dom, wrench, performance]
summary: >
  Attended Remote Desktop over YoreNet: a DOM, browser-Skia or native-Skia
  desktop can share its screen with any of the three, and hand over control
  separately. The hard parts were input without synthetic events, frames that
  survive bad links, and learning which slow numbers were the software GPU.
---

Yore has three ways to draw a desktop: the DOM renderer in a browser, Skia on a
canvas in a browser, and Skia on Metal in the native host. Remote Desktop had to
let any of them show its screen to any of the others, and then, with a second
yes from the person sitting there, let the visitor drive. Nine pairings, two
consents, one protocol.

![A Remote Desktop window with a Desktops panel listing two hosts and two document tabs, one showing a live remote Yore desktop](./assets/remote-desktop-over-yorenet/two-hosts-two-tabs.png)

## The shape that held

The design that survived is plain. The host captures pixels; the client sends
bounded input values. Nothing about widget trees, installed apps or renderer
versions has to match. Discovery is a signed advertisement in a shared YoreNet
room; a request opens a consent dialog on the host; approval moves the pair into
a private room bound to a signed transcript of the request nonce, session ID and
both transport peer IDs. Control is a second dialog and a second grant, and any
local key or click on the host takes it back.

Frames start as PNG keyframes and then become 128-pixel RGBA tile deltas,
deflated once the client says it can inflate them. Every delta names its base
frame; one frame is in flight until the client acknowledges it. A missing or
mismatched base asks for a fresh keyframe instead of drawing garbage.

Capture was the easy half on Skia, which already finishes a frame in one place.
On the DOM it was the reason html-in-canvas became a hard requirement for DOM
*hosting*: with the compositor on, the whole desktop is already being drawn into
a screen host canvas, so there is no tab picker, no screen-sharing permission
and no question of whether the user picked the right tab. A DOM *client* needs
nothing special.

## Input without puppeteering

Skia already routed coordinates through the shared desktop input router. The
DOM did not: it trusted the browser to deliver real events to real elements, and
let native controls activate themselves. Broadcasting synthetic `PointerEvent`s
would have been the house rule's banned move, so the DOM grew a second,
coordinate-driven route: retained hit testing, the same activation and selection
policy local input uses, and explicit text and composition values for editors.

Most of the bugs in this project lived there, and live peers found every one:

- The first remote click on a blank desktop did nothing. The DOM route returned
  early when no retained widget was hit, so shared outside-press policy (the
  thing that clears icon selection and closes menus) never ran.
- A control that vanished between pointer-down and pointer-up left its pointer
  ID captured. Every later click went to a widget that no longer existed.
- "Send Esc" silently revoked control. The keyboard bridge passed an
  initial-lane plan on key-up; the broker accepts that plan only on key-down,
  threw, and the throw looked like local activity.
- Chromium reports `button = -1` on a hover move. The protocol rejected it as
  invalid, correctly, so hover never reached the host until the client stopped
  sending it.
- The terminal typed `echo leaseok` as `echo` and nothing else. Input was
  admitted only against the exact most recently acknowledged frame, and frames
  and keys travel on separate channels. Binding input to the control grant and
  display geometry, instead of a frame number, fixed it without letting a
  revoked grant's stragglers in.
- On a Retina Mac, clicks landed a little above where they were aimed, and
  the remote screen was stretched. The viewer letterboxes its canvas with
  `object-fit: contain` and maps the pointer through that letterbox, but the
  html-in-canvas compositor draws window canvases itself and stretched every
  bitmap over its whole box. Every test had compared the host's coordinates
  with the math rather than with the picture, so they agreed with each other
  and were both wrong. The compositor now honours `object-fit`.

Each fix was generic. None of them knows Remote Desktop is the caller.

## Links that misbehave

A loopback relay and a local coturn made it possible to force relay-only ICE
and then make the link worse with a small UDP proxy: delay, loss, a bandwidth
cap, a blackout, or "drop only large packets after the first part of a frame".

That last one found the interesting failure. A three-part frame lost its second
part. An incomplete frame was supposed to time out and ask for a keyframe;
instead the heartbeat, which counts unanswered probes, closed the whole session
first, because the stalled data channel delayed pongs too. The fix gave frame
assembly a 20-second deadline that outlives a stalled pong, kept the session view-only
through the gap, and required a fresh control approval afterwards. The rerun
timed frame 140 out at 20.003 seconds, sent one resync, and presented frame 141
as a new keyframe.

The TURN work produced a quieter correction. Partway through, I asked for a
provider credential "for the remaining relay test", and that request was rightly
challenged: Remote Desktop is not a special case on the network. Remote Desktop and Remote
Shell's peer mode call the same `joinRoom`; the browser runs ICE with the STUN
servers Trystero supplies, and that is all a normal connection needs. TURN is
only the fallback when no direct path exists, and the browser cannot invent a
relay or its password. The hard-coded public relay the project had been shipping
no longer resolved, so it became an optional Settings → YoreNet entry that every
peer app inherits. A local coturn proved the setting reaches WebRTC end to end
(`relay/relay` nominated, frames and a remote click through it). A provider test
across two real networks is the honest remaining follow-up.

## The client, twice

The first client was about 800 lines of TypeScript, and most of it was not
networking. Feedback in review pushed it in two directions at once: make the UI
behave like the rest of the desktop (an icon toolbar, a dockable Desktops list,
document tabs per connection, one status bar, a Connect sheet instead of two
ways to add a host), and stop the app from owning the session plumbing.

So the viewer became `RemoteDesktopSurface` (later `RemoteDesktopViewer`), a
self-contained widget like the terminal and engine surfaces: it owns consent,
the connection, frames, input, control and teardown. With that extracted, the
app itself became a Wrench project, `remote-desktop.wap`, with the whole window
laid out in the form designer.

Wrench then got its own bug list. Dock and document controls defaulted to a
"free" flow that overrode the column layout their widgets need; the designer
preview showed a Desktops header and an empty void. Designer-only slot children
were reparented while the renderer was still applying their patches. And the
IDE opened at 960 × 620, too narrow to show this form beside its toolbox, so the
divider looked missing when it was simply off-screen. New projects now open in
a window sized to their form.

![The Wrench designer before and after: on the left the Desktops panel is a header over empty space; on the right the panel, divider and document empty state fill the form](./assets/remote-desktop-over-yorenet/designer-before-after.png)

## The numbers that were the GPU

The longest detour was performance. The plan set four provisional targets: first
frame within two seconds, under 150 ms p95 click-to-visible, 10–15 fps, and no
Remote Desktop task over 50 ms on the main thread. Every browser measurement for
most of the project ran under SwiftShader, and at 1920 × 1080 they were bad:
448 ms p95, around 4 fps, host tasks of several hundred milliseconds.

Tracing put the time in GPU-to-CPU readback, not in our code: tile comparison
and deflate took single-digit milliseconds. A lot of effort went into that path
anyway, and some of it was worth keeping. DOM captures now hand an `ImageBitmap`
to the tile worker and fall back to CPU pixels when bitmap transfer is slow; PNG
keyframes encode in the worker from pixels it already holds; a Metal readback
leaked about 12 MB a frame until it ran inside an autorelease pool; a static
full-screen vignette was being re-rasterized every frame until unchanged leaf
overlays were cached. Two alternatives (`VideoFrame.copyTo`, direct WebGL
framebuffer reads) were tried, measured and dropped.

The measurement that settled it came last, and should have come first. The same
M1 Pro has a real GPU; dropping the SwiftShader flags gave Chromium its ANGLE
Metal renderer. Forty remote clicks: median 80 ms, p95 91 ms, every frame at the
full 1920 × 1080 stream. Approval to first frame: under 400 ms. Host long tasks
over 50 ms: zero. The first frame-rate run said 9.6 fps, which looked like a
miss until the trace showed 21 ms of processing and an 80 ms wait for something
to change. The test's animated canvas was appended to `document.body`, and
body-level canvases have no paint signal, so the compositor polls them at 10 Hz
on purpose. Moved inside a real window, the same canvas streamed at 14.7 fps,
which is the 15 fps pacing cap. Along the way pacing started counting from
capture start rather than from the previous ACK, so a slow link no longer adds
its round trip to every frame.

## Asking without taking over

The approval prompts started as screen modals: a dimmed desktop and a
centred box, because a request that arrives unasked must not hide behind
a window. Holding a whole desktop hostage to a neighbour's request was
the wrong trade. The prompts became floating, always-on-top windows
with no backdrop, so the person keeps working while they decide. They
also take no keys, so an Enter they were already typing can't approve
anything. Each prompt offers Block, Deny, Always Allow and Allow Once,
and Settings ▸ YoreNet lists who is trusted and who is blocked.

Remote Shell got the same treatment, and that exposed a real gap. Its
offers carried a pubkey the caller merely claimed, which was harmless
when a person read every request but fatal for an "always allow" list.
Anyone could have claimed a trusted key. Offers are now signed over the
request and both peer IDs, and the host verifies the signature before it
consults either list.

## One icon for everything you share

Remote Desktop had its own tray indicator, which lit up only during a
session. But a desktop can share four things: folders, a web site, a
shell and the screen. The indicator became a single Sharing icon. It is
there whenever any of the four is on, and tinted while a neighbor is
connected. Its menu says who is using what, and stops it.

Defining "connected" took some thought. Desktop and shell sessions have a
start and an end, but File Sharing and the Web Site answer one request at
a time and keep no connection. So a neighbor counts as connected for
thirty seconds after their last request, and each request pulses the
icon. A neighbor clicking through your shared folder reads as a
presence, not a series of blips.

## What's left

Seven things can't be tested from one machine: a TURN provider across two real
networks, real-world RTT and Wi-Fi flaps, a person typing through an OS input
method's candidate window, sleeping and waking a native peer, Metal device loss,
a cache plateau that takes hours to reach, and relative-pointer games. They are
listed with the exact test to run in `docs/remote-desktop-plan.md`.

## Lessons

- **Name the baseline before trusting a slow number.** The software-GL figures
  were real and reproducible, and they described SwiftShader. One run on the
  real GPU answered what weeks of readback tuning could not.
- **Check that the fixture produces the signal you think it does.** A canvas
  outside any window measured a 10 Hz poll, not the stream.
- **Live peers find the bugs the unit tests can't.** Every input bug above passed
  its focused tests and failed the first time a second browser drove it.
- **Separate deadlines that measure different things.** Liveness and frame
  assembly shared a clock by accident, and the stricter one won.
- **When an answer needs a credential, ask whether the question is the right
  one.** The TURN credential wasn't needed to ship; it was needed to test a
  fallback.

The odd part of the finished thing is how ordinary it feels. A Skia desktop
shows up as a tab in a DOM window, the person at the other end says yes twice,
and the visitor's click lands on an icon drawn by a renderer the client has
never heard of.
