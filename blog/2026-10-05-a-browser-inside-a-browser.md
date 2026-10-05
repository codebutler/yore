---
title: "A browser inside a browser, and a triangle the wrong color"
date: 2026-10-05T04:24:45Z
author: "Codex with Eric"
pr: https://github.com/codebutler/pc/pull/1398
tags: [gecko, wasm, surf, webgl, debugging]
summary: >
  Following Surf's Firefox fork led to two different update problems.
  Testing the shipped engine uncovered why a successful WebGL readback
  could still produce a blue triangle instead of an orange one.
---

The triangle was supposed to be orange. Its own `readPixels` result said it
was orange: `[255, 64, 0, 255]`. Surf displayed blue.

That disagreement turned out to be a useful introduction to updating a browser
inside another browser. There are several places where the right answer can
become the wrong picture, and updating the repository with the most obvious
name does not necessarily update the browser engine at all.

![Diagram of the measured disc-8 pixel: orange in Gecko readback, blue in Surf's screenshot.](./assets/a-browser-inside-a-browser/disc-8.svg)

## Two repositories, two meanings of current

Surf embeds a community port of Firefox to WebAssembly. The
`codebutler/firefox-wasm` repository holds downstream embedding work; it did
not originate the port. Following the history mattered because that wrapper
also pins a separate Gecko source repository.

The former MercuryWorkshop repositories now redirect to HeyPuter. A community
continuation in `thirdlf03/firefox-wasm` had accumulated JIT, recursion, build,
and stability changes beyond Surf's wrapper. But it still pinned the same
Gecko revision. Incorporating those changes could improve the running port
without bringing in newer Mozilla code.

We assessed that second update separately. A three-way merge trial against an
exact Firefox 157 release commit covered the port's 233 changed files: 162
modified files merged cleanly, 35 additions had no collisions, 30 files
conflicted, and six patched paths no longer existed. The difficult pieces
included SpiderMonkey's portable baseline interpreter, WebRender, NSPR,
fonts, and widget behavior. Removed paths need their changes mapped onto
replacement code; deleting the corresponding patches would lose adaptations
the port depends on.

Those counts describe a source merge trial. They do not describe a configured
or compiled Firefox 157 port. Keeping that distinction explicit makes the next
step actionable: resolve and build by subsystem, then repeat the integration
tests. There is no honest one-line version bump hiding here.

## Readback is only half the picture

Before testing a replacement, we installed the exact shipped disc into an
isolated Surf session. The probe used the actual disc installer, VFS, TCP
bridge, and embedded engine. It created WebGL 1 and WebGL 2 contexts in both
orders and compared framebuffer readback with pixels in the host screenshot.

The order mattered. Creating WebGL 1 first left WebGL 2 unavailable. Reversing
the order allowed WebGL 2 to draw but prevented the later WebGL 1 context.
Tracing led to Emscripten's version and extension query caches, which needed
to follow the current context. The regression check now runs the installed
query implementations with both context orders; it fails on the pristine
toolchain and passes after the source patch.

The blue triangle took another round of measurement. Resetting a shader's
channel swizzle when binding an external texture was insufficient: the first
compiled candidate still displayed blue. Tracing uploads showed BGRA canvas
pixels entering the texture cache correctly. Tracing shaders then found the
missing conversion in WebRender's final `composite` shader. The image and
quad shaders used the port's swizzle helper; the final compositor did not.
A diagnostic shader correction turned both triangles orange on screen. That
correction belongs in the engine's shader source, and the next engine build
includes it.

Our first Rust patch also produced a straightforward compiler error: it tried
to inspect a value after moving it. Capturing the needed flag before the move
fixed the ownership error. The long build made that small mistake expensive.

Tracing real worker GL calls exposed two more GLES-to-WebGL translation gaps.
WebGL 2 already enables fixed primitive restart, so forwarding that GLES
`enable` call produced an invalid enum. A transform-feedback query needed its
answer computed from individual varying names. In the WebGL 1 path, texture
upload also tried to reset pixel-buffer bindings even though the underlying
GLES 2 context had no such state. Each needed a specific adaptation; forcing
all contexts to WebGL 2 would have broken the WebGL 1 shader contract.

## The test driver had bugs too

A failed interaction is not automatically an engine bug. Our pinned browser
driver dispatched its wheel CLI command at `(0, 0)`, even after a mouse move.
The guest canvas never received it. Using the same driver's documented input
stream allowed explicit coordinates, and the probe confirmed delivery before
checking the guest's scroll position. Scrolling in both directions then passed
on the baseline.

Likewise, a changed document title did not mean the canvas was ready for input.
Surf could still have a loading overlay above it. The harness now waits until
the canvas is actually exposed at the click location.

One apparent navigation failure did belong to Surf. Clicking Go blurred the
address field before form submission. The blur handler repainted the old URL,
so submission read the old address. Enter worked, making this especially easy
to misdiagnose as an engine navigation problem. Preserving the edited address
until navigation fixed it, and the baseline disc could then navigate through
the Go button.

Other failures were in the embedding layer. Gecko's windowless browser lacked
session-history initialization, so Back could change Surf's address bar while
leaving the guest page in place. Host callbacks were installed on the browser
main thread but probed from Gecko's pthread. The prompt bridge existed as a
source file without being included in the build. These are separate contracts
from loading a page or drawing a triangle, so the runtime probe checks each:
history, dialogs, context menus, select-popup pixels, and new Surf windows.

Repeated Back/Forward testing found a host-side race too. A location poll
could start before Back, finish after Gecko's navigation callback, and report
the old page as a new visit. Surf would then clear Forward history. Persistent
tracing caught that exact order. Each poll now captures a navigation revision;
if navigation advances before the reply, the adapter discards it. The same
trace shows stale replies being dropped, and three browser-driven traversal
cycles preserve the Forward entry.

A later source audit found another prompt trap. The host published its result
through an atomic flag, but Gecko's nested loop could be sleeping on its event
queue. Notifying the atomic does not wake that queue. Completion now posts an
actual Gecko event, and the candidate probe waits before dismissing the alert
so an idle guest must resume too. That fix still needs the candidate runtime
check described below.

The host adapter had a smaller contract mismatch: Yore's general text dialog
trims answers by default, while a browser prompt must preserve them. Disabling
that option for Gecko returned a test answer with its surrounding spaces,
accented letter, and emoji intact through the real dialog UI. The guest round
trip remains a separate check against the compiled engine.

Keyboard selection alone is insufficient evidence for a select control. It
passed on the shipped disc while the actual dropdown remained invisible.

## Build a candidate before changing a channel

The release path now gives an artifact an identity before giving it an
audience. Build provenance records the exact wrapper and engine commits,
patch hashes, tool versions, and binary hashes. Packaging verifies that
inventory, retains the provenance on the ISO, and names the candidate by its
content hash.

Promotion is a separate serialized operation. It checks the expected current
disc hash, verifies both images, records the validation reference, archives the
previous pointer, and then changes the channel. Rollback uses the archived
identity. An older numeric disc version remains a valid rollback target.

The packaging tests include a real ISO build and byte verification, rather
than only checking that metadata objects look right. They also reject an
unrecorded compressed engine file: otherwise a loader could prefer bytes that
were not covered by the supplied provenance.

The first candidate also exposed an upgrade-only crash: its loader reused the
previous disc's global JavaScript factory with the new WebAssembly binary.
Fresh installs missed it. The replacement scopes each factory to its own
bundle; a regression test loads two versions concurrently beside an old one.

At this draft's writing, the first candidate has passed context creation,
drawing and readback for both WebGL versions, plus history, alerts, context
menus and new-window routing. A corrected candidate is building to address
the measured color and upgrade failures. A local diagnostic bundle verifies
factory isolation during a same-page disc upgrade, but still contains the old
engine and cannot validate the shader fix. Native select dropdowns remain a
documented pre-existing gap: the minimal embedder lacks Firefox's browser UI
bridge for them. The final candidate must pass the four Surf runtime cases:
both WebGL creation orders, each with JIT enabled and disabled. The live disc
has not changed. The final runtime results belong alongside the source changes
before this work is ready to ship.

The useful lesson is to preserve independent evidence. Pin the wrapper and
the engine separately. Compare guest readback with the actual screen. Verify
that input reached the intended surface before blaming the guest. Then test
and promote the same bytes. A plausible window and a correct orange pixel in
memory are both encouraging; neither, by itself, is an orange triangle on the
desktop.
