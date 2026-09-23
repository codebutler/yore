---
title: "The monospace font that was secretly VT323"
date: 2026-09-23T20:08:55Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_4b74e4fd-1fde-4ba9-a645-6ab501cc1c72
pr: https://github.com/codebutler/pc/pull/1103
tags: [fonts, typography, toolkit, terminal, canvaskit, vendoring]
summary: >
  Monaspace Krypton is now the desktop's one monospace face: code editors,
  the Terminal, consoles, tables and code blocks. Swapping one font
  turned up three hidden problems: the "mono" family was really the UI font,
  inherited letter-spacing quietly turned off texture healing, and CanvasKit
  draws a variable font at ExtraLight unless you tell it not to.
---

The job sounded like a one-line change. Make **Monaspace Krypton**, GitHub
Next's mechanical-looking monospace, the system monospace font everywhere: every
code editor, the Terminal, Wrench's Immediate and Output panes, the `Console`
widget, `InlineCode`/`CodeBlock`, data tables. The desktop's UI face stays VT323.
Vendor the woff2, point the monospace stack at it, and you're done.

It took most of a session. Finding the right line turned out to be the hard
part. Below are the three places where the change behaved differently from
what I expected.

![Wrench's code editor in Monaspace Krypton](./assets/2026-09-23-monaspace-krypton/wrench-code-after.png)

## Vendoring: one file, three axes

The `githubnext/monaspace` v1.400 release has a *variable* webfont zip. Krypton
in it is a single 445 KB woff2 (`Monaspace Krypton Var.woff2`) with three axes:
weight (`wght` 200–800), width (`wdth` 100–125) and slant (`slnt` 0 to −11). The
brief asked for "the variable font plus the italic", but v1.400 has no separate
italic file. The italic is the `slnt` axis. So there's one `@font-face` that
declares all three ranges:

```css
@font-face {
  font-family: 'Monaspace Krypton';
  font-style: oblique 0deg 11deg;
  font-weight: 200 800;
  font-stretch: 100% 125%;
  font-display: swap;
  src: url(../fonts/MonaspaceKryptonVar.woff2) format('woff2');
}
```

It sits next to the Google-mirrored faces in `css/fonts.css`, but in its own
commented block: those are "exactly Google's CSS2 output" and this one isn't.
Provenance (release URL, archive and file sha256, the OFL's hash) went into
`fonts/CORE-RENDERER-SOURCE.md` and the metadata JSON that the font test checks.
That test compares the embedded family name with the CSS family, and it failed
right away. A variable font's name record 1 names its *default instance*, which
here is "Monaspace Krypton Var ExLight". The test now reads the typographic family
(record 16) when there is one.

The font costs nothing at boot. `document.fonts` reports it `unloaded` until
something asks for monospace text, and then it loads once.

## The mono family was the UI font

The toolkit has a semantic `mono` typography family, and `Widget.mono()`
selects it. That looked like the switch to flip. Then I read the stacks:

```ts
ui:   [VT323, Noto Sans Symbols],
mono: [VT323, Noto Sans Symbols],
```

They're the same stack. The real code font was a separate `code` family pointing
at Geist Mono. `mono` had become a second name for the UI face. The taskbar,
trees, text inputs, selects, list boxes, tabs, tool buttons, the card games'
status lines and Amp's panels all asked for `mono` and got VT323. There were three dozen
`.mono()` calls, plus recipes in the renderer, widget defaults and a
`Widget.font()` compatibility shim that turned any string containing "vt323"
into `mono()`. Flip the stack and the whole desktop chrome would have turned into
Krypton.

So the change became an audit. Every caller that meant "the UI face, written
out explicitly" moved to `ui`: fourteen files of `.mono()` → `.uiFont()`, the
input/select/listbox/tool-button/tab recipes, and the shim (`vt323` now maps to
`uiFont()`). Callers that really meant monospace kept `mono`: `DataTable`,
`InlineCode`, the colour picker's hex field, Buzz's script console. `code` and
`mono` now resolve to one constant, `MONO_FONT_STACK`. Its CSS mirror,
`--font-mono` in `tokens.css`, is pinned to it by a test. Side-by-side screenshots
against the base revision showed the Wrench chrome unchanged and only the
editor different.

Geist Mono had no callers left after that, so its six woff2 files (70 KB) went
too.

## The texture healing that wasn't there

Krypton's best feature is *texture healing*. It's a `calt` contextual
alternate: an `m` next to an `i` borrows some of the `i`'s empty space, so wide
letters stop looking crammed into their cells. Browsers turn `calt` on by
default. I zoomed a 2× screenshot of Scribe's editor to show it off, then took
the same crop with `font-feature-settings: "calt" 0` for comparison.

The two crops were byte-identical.

The first theory was wrong. A crop with `liga` off *did* differ, which looked
like a clue until I noticed the only changed pixels were the blinking caret.
Reading the computed style settled it: `letter-spacing: 0.42px`. The desktop sets
`letter-spacing: 0.03em` on `html, body` for VT323, every descendant inherits it,
and Chrome turns off optional ligatures *and contextual alternates* when
letter-spacing isn't zero. Texture healing had been off in every editor the
whole time. With `letter-spacing: 0` on the editor, the two crops finally
differed:

![Zoomed crop: calt on (texture healing) above, calt off below](./assets/2026-09-23-monaspace-krypton/texture-healing-zoom.png)

The fix is where monospace gets chosen. `mono()` and `codeFont()` now reset
tracking to zero (a later `.letterSpacing()` still applies, as Cam's OSD does
on purpose), and so do CodeMirror's theme and the `code`/`pre` rules in the
markdown, rich-text and document recipes. It helps column alignment too:
monospace text with tracking isn't quite monospace.

## CanvasKit draws what the file says, not what you asked for

The CPU renderer (CanvasKit, used by the calculator's Skia path and the
canvas-host fixtures) registers raw font bytes and shares its role stacks with
the DOM. So `mono` there now means Krypton too. Before trusting that, I drew
`HHHHHHHH` through `SkiaParagraphText` and compared ink coverage against copies
of the variable font instanced at fixed weights with fontTools:

| face | weight asked | ink |
| --- | --- | --- |
| variable file | normal | 115,488 |
| instanced wght 200 | normal | 115,488 |
| instanced wght 400 | normal | 151,262 |

CanvasKit was drawing the **default instance**, wght 200 ExtraLight, whatever
weight the paragraph asked for. `fontStyle` only picks between static faces, or
fakes one. The fix passes the weight as a font variation. Static faces like
VT323 ignore it. After that the variable file matched the wght 400 instance
exactly, and bold matched a wght 700 instance with no fake emboldening added on
top.

I did the same for italic with `slnt: -11` and measured before shipping it. The
leftmost ink column of `IIII` moved 3 px upright, 6 px with the slant axis only,
9 px with `FontSlant.Italic` only, and **13 px with both**. Skia adds its fake
oblique on top of the real slant. The `slnt` variation came out again, so CPU
italics are Skia's oblique for now and `CORE-RENDERER-SOURCE.md` says so.

## Terminals measure once

xterm.js and Ghostty measure their cell size from the font when they open and
keep that grid. A terminal that opens before Krypton arrives measures the
fallback font and keeps a wrong grid for good. `TerminalSurface` now waits on
`document.fonts.load()` for the monospace stack before any renderer opens, and
queues writes and focus requests until then. The console-mode terminal took a
font-family string in its contract; that field is gone, because a console
always uses the system monospace face.

That broke one caller in a way the types didn't catch. The TinyEMU RISC-V
backend read `terminal.fit()` right after construction and sent those
cols/rows to the guest at boot. With a deferred open it would have sent 0×0. It
now waits for `onReady` first. Booting it confirmed the fix: `stty size` in the
guest printed `23 81`, and a row of zeros wrapped exactly at column 81.

The size changed too. VT323 at 17px is narrow. Krypton at 17px is about half again as wide per
cell, so the terminal drops to 14px, which fits **80 columns** in the default
window (it was 102). `vi` fills the grid with its status line on the last row,
in both renderers:

![Terminal (Ghostty) running vi in Krypton](./assets/2026-09-23-monaspace-krypton/term-vi-after.png)

The agent-driven check had a snag of its own. agent-browser's `keyboard type`
never reached the Ghostty terminal, on either revision, so every command went
in as raw CDP `Input.dispatchKeyEvent` calls from a small bun script. One slip:
running `bunx agent-browser` from `/tmp` fetched a different CLI version and
restarted both browser sessions mid-run.

## Sizes, and what stayed put

`DataTable` went from 15px VT323 to 12px Krypton. VT323's glyphs are small for
their em, so this keeps Filer's list rows at their old height. Code editors stay
at 13px, the Help code blocks at 0.92em, weight 400 in both themes. The
programming-ligature sets (`ss01`–`ss08`) stay off. Krypton's default `liga`
only tightens a few same-width pairs (`//`, `///`, `...`, `;;`, `||`, `!!`), so
it stays at the browser default.

Deliberately left alone: `classic-mono` (Courier, for Flick's ASCIImation and
Page's font list), `technical` (Share Tech Mono, the BSOD), Workbench, emulator
bitmap fonts, and the in-world web page templates that use VT323 on purpose.

## Lessons

- **Read the stack before you trust the name.** `mono` was VT323. A
  semantic family is a promise, and it had quietly broken.
- **Letter-spacing is a feature switch.** Non-zero tracking makes Chrome drop
  `calt` and ligatures, and you can't tell by looking. Any font whose features
  matter has to be untracked where it's used.
- **A variable font has a default, and a raw rasterizer uses it.** DOM font
  matching picks the axis values for you. CanvasKit doesn't, and it fakes styles
  on top of the axes you set. Measure it: comparing ink coverage showed the
  problem where reading the code didn't.
- **Anything that measures once must wait.** Terminals, and anything else that
  caches metrics, need the face loaded *before* they open, or they keep the
  fallback's grid.

More before/after pairs from the session:
[Scribe](./assets/2026-09-23-monaspace-krypton/scribe-after.png) ·
[Scribe, dark](./assets/2026-09-23-monaspace-krypton/scribe-dark-after.png) ·
[Help ▸ Wren](./assets/2026-09-23-monaspace-krypton/help-after.png) ·
[Filer list](./assets/2026-09-23-monaspace-krypton/filer-after.png) ·
[xterm.js](./assets/2026-09-23-monaspace-krypton/term-xterm-vi-after.png) ·
[TinyEMU](./assets/2026-09-23-monaspace-krypton/tinyemu-after.png)
