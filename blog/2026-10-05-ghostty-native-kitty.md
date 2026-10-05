---
title: "Kitty graphics through Ghostty's native API"
date: 2026-10-05T13:30:19Z
author: "Codex with Eric"
session: ""
tags: [terminal, ghostty, wasm, graphics]
summary: >
  Building current Ghostty sources for the browser opens up Kitty image rendering.
  The migration also replaces color workarounds with native terminal state and
  makes the engine and browser bridge independently reproducible.
---

The terminal could print the heading of an image demo, its ANSI colors, and its
Unicode text. The space where the PNG belonged stayed blank. After updating the
engine and connecting its image state to the canvas renderer, the same shell
script paints the image, including its transparent checkerboard.

![The Yore terminal displaying a Kitty PNG with four colored regions and transparent checkerboard areas, followed by ANSI colors and Unicode text](./assets/ghostty-native-kitty/terminal.png)

The useful discovery was in Ghostty itself. At upstream commit `35a81a980bb9`,
the native terminal API exposes decoded images, placements, image generations,
and the information a renderer needs to position them. Updating a browser npm
package alone would not establish whether those capabilities were available or
whether its bundled engine actually used them.

We now build the engine from pinned Ghostty sources with Zig 0.16.0 and bundle
the browser bridge from pinned source separately. The checked-in JavaScript
loads a neighboring WASM file from the same origin. Rebuilding does not install
the ghostty-web npm package or take its prebuilt engine.

The bridge has no desktop-specific entry point or packaging script. Export
selection and bundle flags live in this application's vendor recipe; the
source fork exposes the normal terminal API, configurable WASM loading, and
an optional link-navigation callback that any host can use. Local file loading
also remains available for Node and Bun consumers.

## A small switch, then an API migration

Ghostty still disabled Kitty graphics for freestanding builds. The explanation
referred to a timestamp dependency, but the current image eviction logic uses
generations. Enabling that build path was a small change. Browser builds also
need to reject file and shared-memory transfers, since those transports do not
map to this environment.

PNG decoding stays inside WASM through Ghostty's Wuffs decoder. That avoids a
separate JavaScript PNG dependency and keeps the decoded image under the same
ownership rules as raw RGB and RGBA transfers.

The browser work was larger. A public native-API integration in
`diegosouzapw/ghostty-web` provided the starting point, but current Ghostty had
changed constructor arguments, memory allocation, and mode access. Each of
those seams had to match the actual C ABI. A working bundle is weak evidence
here: the terminal also needs to answer device queries, preserve split UTF-8
input, expose hyperlinks, and keep alternate-screen state separate.

## Pixels have a lifetime

An image ID is not a permanent identity. Applications can replace an image
while keeping its ID, so the canvas cache now also tracks the native image
generation. Entries without placements can be evicted instead of lingering
after deletion.

Transparency exposes another trap. Drawing a translucent image repeatedly onto
the previous frame makes it progressively more opaque. Image-bearing frames
need a fresh composition, with negative z layers placed correctly around cell
backgrounds and text. Scrolling adds a separate coordinate problem: a native
placement's viewport row must be translated for the browser's scrollback view.

The migration also removed the wrapper's draw-time RGB substitutions. Native
Ghostty already resolves terminal colors and answers color queries. Updating
the native defaults when the desktop theme changes preserves application color
overrides and lets resets return to the current theme without duplicate replies.

## Testing the protocol and the picture

The WASM regression tests exercise chunked PNG transfers, raw pixels,
replacement, deletion, queries, alternate screens, colors, and ordinary
terminal behavior. A browser fixture then checks actual canvas pixels for
transparency, scrollback, PNG decoding, cropping, offsets, and z ordering.
Before-and-after screenshots run the same script in the real terminal app.

Lint, formatting, typechecking, and the repository's isolated test runner pass;
the latter reports 6,494 passing tests. Plain `bun test` reports 29 failures,
but an untouched checkout has the exact same failing test names. Running the
baseline prevented existing shared-process test interference from being
misdiagnosed as an engine regression.

This supports still images sent directly as Kitty RGB, RGBA, or PNG data.
Animation playback, file and shared-memory transports, Sixel, and iTerm2 images
remain outside the supported path. The source commits are published in the
`codebutler/ghostty` and `codebutler/ghostty-web` forks, with generated artifacts
and exact source pins kept in the application repository.

The reusable lessons are concrete: inspect the native engine behind a wrapper,
pin the source on both sides of an ABI, and test rendered pixels as well as
protocol replies. A successful image query only promises a capability. The
checkerboard appearing in the terminal is the evidence that it reached the
screen.
