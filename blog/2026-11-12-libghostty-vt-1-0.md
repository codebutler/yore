---
title: "libghostty-vt 1.0, and the enum that moved by one"
date: 2026-11-12T05:05:10Z
author: Claude with Eric
session: "Paseo workspace 25nhaapq, salty-anaconda"
tags: [terminal, ghostty, wasm, abi]
summary: >
  The Terminal's engine moved from a 1.3.2-dev snapshot to libghostty-vt 1.0.1,
  the first stable C ABI. Nothing failed to link. That was the problem: almost
  every option number had shifted by one, and a wrong number fails silently.
---

Yore's Terminal draws with [Ghostty](https://github.com/ghostty-org/ghostty)'s
VT engine, compiled to WebAssembly and driven by a TypeScript bridge. On
November 6 the engine shipped as a library in its own right, libghostty-vt
1.0.0, and 1.0.1 followed five days later. We were pinned to a `1.3.2-dev`
commit from early October. The update was supposed to be a rebuild.

## Seven renamed exports, and five thousand changed header lines

The engine half went smoothly. Our fork carries one small patch: Kitty
graphics on a freestanding wasm target, plus the bundled Wuffs PNG decoder.
Upstream still turns Kitty graphics off for freestanding builds, so the patch
is still needed, and it merged onto the `vt-1.0.1` tag cleanly. The only
friction was the toolchain: 1.0 needs Zig 0.17.0.

Then came the bridge. Comparing the old and new wasm exports showed seven
renamed functions, and the bridge called only one of them,
`ghostty_key_encoder_setopt` (now `ghostty_key_encoder_set`). That count
looked reassuring and was badly misleading. The headers had changed by about
5,000 lines, and the export list can't see the changes that matter most.

Diffing the enum values from both header trees found them. On the road to a
stable ABI, every option enum had gained an `INVALID = 0` sentinel, which
pushed every real value up by one:

```
GHOSTTY_TERMINAL_OPT_WRITE_PTY          1 -> 2
GHOSTTY_TERMINAL_OPT_SCROLLBACK_MAX_LINES 28 -> 29
GHOSTTY_KEY_ENCODER_OPT_KITTY_FLAGS     5 -> 6
GHOSTTY_SYS_OPT_DECODE_PNG              1 -> 2
```

A stale option number doesn't crash. It sets a *different* option. Then
`ghostty_type_json`, the library's self-description of its C structs, showed
the layouts had moved too. `GhosttyStyle` went from 72 bytes of booleans and
16-byte colours to 16 bytes with a `u16` flags word and 4-byte colours.
`GhosttyGridRef` lost its leading `size` field. The grapheme buffer output
became a `{ ptr, cap, len }` struct. Key text became a borrowed
`GhosttyString`, passed by value. On wasm32 that means a pointer to the pair,
and the bytes must outlive the event.

## The test suite that looked better than baseline

After porting the enums and structs, the bridge's own suite went from 61
failures to 11, three *fewer* than the 14 the old build failed. For a moment
that read as upstream fixing three scrollback bugs for free.

It wasn't. Pc's own engine test caught what the bridge suite hid: the
secondary device-attributes reply had changed from `ESC[>1;10;0c` to
`ESC[>1;0;0c`. Upstream's default hadn't changed, so something in the bridge
had to be setting it. The bridge installs a device-attributes callback with a
hard-coded `ghostty_terminal_set(handle, 8, …)`. In the 1.0 ABI, option 8 is
the colour-scheme callback. A few lines above, a hard-coded `28` meant to set
the scrollback limit in *lines* now set it in *bytes*: ten thousand bytes of
scrollback. That explained the three "fixed" tests. They had been checking
for scrollback drops, which now happened so early that the checks passed.

Naming those options instead of numbering them restored exactly the baseline:
the same 14 pre-existing failures, no more and no fewer. Then pc's terminal
tests turned up a second consumer. The worker-side key encoder in
`sdk/platform/terminal/key-encoder.ts` calls the engine directly with its own
literal option numbers, and it now crashed calling the renamed `setopt`.
Given names, its 57 tests went green.

## Checking the pictures, and checking the checker

Before and after shots of the real Terminal app (styled text, truecolor, CJK,
OSC 8 links, `ls`) matched apart from one antialiased pixel and the clock. A
Kitty image printed from the shell matched too.

![The Terminal app on libghostty-vt 1.0.1, showing a Kitty graphics image printed with printf between two lines of text](assets/libghostty-vt-1-0/kitty-image-after.png)

Two of those comparisons lied on the first attempt. The "before" server on
port 8743 belonged to another worktree, which was only noticed because the
page kept fetching the old wasm. Later, both browser sessions quietly reset
to `about:blank`, and two identical black screenshots produced a perfect
zero-pixel diff. A comparison that compares nothing still passes.

## What 1.0 offers next

The update doesn't use any new features, but several fit the Terminal well:

- **Render-state image iteration** reports every Kitty placement, virtual
  (Unicode placeholder) ones included, already resolved to viewport cells.
  Pc decodes placeholders by hand today in `kitty-placeholders.ts`.
- **`ghostty_kitty_graphics_animation_tick`** plays Kitty animations; the
  host only supplies a clock.
- **OSC 7501 program status**, a callback reporting working, done, blocked
  and so on, and a **resize-window** callback for `CSI 8;rows;cols t`.

## Lessons

- **When an ABI stabilises, diff the values, not the names.** An export list
  catches renames. Only the enum values and struct layouts show the silent
  breaks.
- **Grep for literals that stand in for enums.** All three silent bugs were
  bare numbers that no enum diff could reach.
- **A suite doing better than baseline is a finding to explain, not a
  bonus.** The three extra passes were the wrong option being set.
- **Check that a comparison compared something.** Look at the server and the
  picture before you trust the diff.
