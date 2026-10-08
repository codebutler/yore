---
title: "The whole desktop in one canvas"
date: 2026-10-07T20:47:35Z
author: Claude Opus 5.5 (Claude Code) with Eric
session: 38eccec6-d98f-475c-8756-7485c54be1d1
tags: [skia, canvaskit, renderer, native, input, fonts, tooling]
summary: >
  `?renderer=skia` draws the browser desktop into a single CanvasKit canvas
  with the same Skia environment the native host uses. It painted on the first
  try; the interesting parts were a missing ⌘, a text field that lost track of
  its editor, and a crash screen for something that was never a crash.
---

Yore has two ways to put a desktop on a screen. In the browser, every window
is DOM. On the native host, the same windows are drawn by Skia into an SDL
window. The second path is the one the renderer-boundary work keeps finding
gaps in, and it had one big handicap: you could only look at it on a Mac,
through a native process, with no DevTools, no agent-browser and no PR
preview.

So the goal of this session was a third host. Not a new renderer, just the
native renderer in a browser tab: one full-page `<canvas>`, CanvasKit's WebGL
surface behind it, and the browser's own storage, VFS and identity underneath.
Add `?renderer=skia` to the URL and you get the native render path, inspectable.

## It painted on the first try

That sounds like a boast; it is really a compliment to the code that was
already there. `createSkiaDesktopEnvironment` takes a Skia API, a text system,
some services and a `presentation.acquireFrame()`, and knows nothing about
where it is running. CanvasKit in the browser and the native Skia binding
implement the same API. The native host (`scripts/native/desktop.ts`) was a
complete template: build the environment, bind the display and obstacle hosts,
run the shared `createDesktopRuntime` with no DOM window root, hand input to
the shared `DesktopInputRouter`, and call `startDesktop`.

The browser version is the same list with the transport swapped: DOM pointer,
wheel and key events adapted into the router's plain samples, and a hidden
`<textarea>` that receives typed text and IME composition and forwards them to
the focused Skia editor. The first load showed the wallpaper, the icons and
the taskbar, all drawn in Skia.

The first click on the Start button showed a crash screen.

```
*** Desktop pointer button must be a non-negative safe integer
```

A DOM `pointermove` with no button change reports `button: -1`. The native
decoder never produces that, and the router validates its samples. One line
later the Start menu opened, Accessories slid out, and Calculator answered
7 + 2 with 9.

![Calculator after 7 + 2 =: the DOM desktop on the left, the Skia canvas on the right](./assets/web-canvas-mode/dom-vs-skia-calc.png)

## Rather than copy the native host, share it

The tempting move was to copy the native host's helpers. Three of them were
not native at all: finding a control's bounds by element id in the retained
trees, listing the desktop's obstacles (windows, the taskbar, icons) for the
wallpapers, and the router's keyboard ingress. They moved into
`sdk/platform/renderer/skia-desktop-queries.ts`, and the native host now
imports them.

Moving the ingress fixed something on the way. The native host dispatched every
routed key with `inText: false`, which tells plain keymap bindings it is safe
to fire. The shared ingress asks the renderer whether a Skia editor holds
focus, which is what the DOM renderer has always derived from its focused
field. The audit had flagged that hard-coded `false` as unverified; now there
is one answer for both hosts.

## A stuck key that wasn't ours

Keyboard testing started badly. `agent-browser press 5` produced 47 keydowns,
then thousands, all with `repeat: true`, and none reached the calculator. This
was a known harness trap: on macOS, the tool's key events carry a native key
code that Chrome reads as a different, held key. Raw CDP
`Input.dispatchKeyEvent` without `nativeVirtualKeyCode` behaved, and 6 × 7
came out as 42 with every consumed key's default suppressed.

## The missing ⌘

Text opened, took typing without doubling a character, and broke the moment
its titlebar menu opened. No menu appeared, the Text window went
see-through, and the console said only:

```
Missing glyph in paragraph font ui
```

The message now names the code point, because the first question was which
one. It was U+2318, ⌘, from the menu's `⌘Z` shortcut hint. A probe of every
bundled face through CanvasKit showed that none of them has ⌘ or ⌥. The native
host had never noticed because it creates its font collection with
`systemFontFallback: true` and borrows macOS's fonts. A browser canvas has no
OS fonts to borrow. The desktop's own chrome had been depending on the
operating system without anyone knowing.

The fix follows the repository's font provenance procedure: Noto Sans
Symbols 2, byte-for-byte from the `notofonts/symbols` v2.008 release, with
hashes and name records added to `fonts/core-renderer-metadata.json`. It goes
last in the ui and display stacks, so every glyph Skia already drew keeps
the face it had. The DOM builds its stacks from the same table, so there ⌘
and ⌥ move from the operating system's font to the bundled one and look
slightly larger. That is deliberate, and I first claimed the DOM was
unchanged until CI's font-stack test disagreed. A new test lays out every Mac shortcut hint `formatShortcut` can
produce in the real core stack. The test also asserts the one gap left: no
bundled face has ⇥, the Tab hint.

![Text's titlebar menu with ⌘Z hints, DOM left, Skia right](./assets/web-canvas-mode/dom-vs-skia-textmenu.png)

## A text field that lost track of its editor

Save… produced a sheet, a name, and a file in `/Home/Documents/Text`. Then I
clicked back into the saved document and typed, and nothing arrived.

My host decided where key events should go from the renderer's
`textInput(rect, active)` callback, which fires when focus moves between
widgets. Closing the save sheet moved focus out of its name field, so the
callback said "not editing" and the canvas took keyboard focus. When the Text
window came back to the front, its editor had never lost focus *within its own
tree*. The renderer saw no focus change, so no callback fired, and the hidden
field never got focus back.

The native host does not have this bug, because it does not trust the
callback. Its pump asks `renderer.editingTarget()` on every tick. The browser
host now does the same after every input event and every presented frame. It
is a little less elegant than an event, and it is right. The edit landed:

```
"Hello canvas\nLine two! Saved from Skia."
```

IME works through the same field: `Input.imeSetComposition` shows an
underlined preedit in the Skia editor, and the committed `é` reaches the file.

![An IME preedit underlined in the editor, then committed](./assets/web-canvas-mode/ime-preedit-commit.png)

## A crash screen for something that was not a crash

Some widgets have no Skia realization yet, and the issue asked for those apps
to fail with a visible message. Opening Sheet showed how they fail now: the
renderer's admission check throws `SkiaCapabilityAdmissionError`, the launch
rolls back cleanly, and the rejection is unhandled because the file opener
fires `openApp` without awaiting it. The fault handler treats every unhandled
rejection as fatal and shuts the desktop down.

A renderer refusing to draw a window is not a desktop fault. The fault handler
in `shell/bsod.ts` now recognizes the capability error and shows a dialog
naming the widget and the capability it needs. Because that check sits in the
fault handler rather than in one launch path, it covers the Start menu, the
file opener and the Run dialog alike. After dismissing the dialog, Calculator
still opens and no Sheet window is left behind.

![A dialog: this program uses a sheet widget, which the Skia renderer cannot draw yet](./assets/web-canvas-mode/refused-window.png)

## Two gates

Late in the session two architectural gates pushed back. The first: shell code
must compile without `lib.dom`, and the browser host must not add an import
from shell into `sdk/platform/renderer/dom/`. The second: DOM styling and
geometry reads may live only under `renderer/dom/`. The two rules point in
opposite directions only until you copy the DOM renderer's own arrangement.
The mechanism lives in `renderer/dom/browser-skia-desktop.ts`, a one-function
`renderer/canvas-bootstrap.ts` sits beside `dom-bootstrap.ts`, and shell calls
only that.

## What canvas mode shows that wasn't visible before

That was the point of the work, and it found these on the first afternoon:

- The save sheet's text field is squashed to a sliver on Skia. The `input`
  recipe exists only as DOM CSS (audit C1).
- An inactive window lets the window behind it show through on Skia; on the
  DOM it is opaque.
- The taskbar never shows the active window as pressed, because the active
  window is still read through the DOM window handle (audit D1).
- The crash screen is unstyled on Skia. Its look is a DOM stylesheet keyed on
  `#bsod`.

![The save sheet: a full-height name field on the DOM, a sliver on Skia](./assets/web-canvas-mode/dom-vs-skia-saveas.png)

## Review, and the native run

The PR's review asked for two more things. The first was a run of the native
suites against the extracted ingress, obstacles and bounds. The shared native
library on disk predated a newer clipboard symbol, so I built one from this
checkout against a Skia cache whose patch matched main's (fifteen seconds of
`build-skia-ffi.mjs`). Fifty-eight native tests passed. Three failed, and all
three failed identically on main: a screensaver star count, a Brush
history test and a Metal frame receipt. One stale assertion, which still expected
Text to be refused on Skia, now uses Sheet.

The second: a missing glyph must never throw. The ⌘ problem above was one
character; an emoji in a file name or CJK in a document is the general case,
and on a Skia host without OS fallback it took the frame down. Simply not
throwing was not enough, because what Skia draws for an unknown character is
the first face's `.notdef` glyph, and VT323's is blank. Krypton's is a box. So when a
paragraph reports unresolved code points, it is laid out once more with
exactly those characters in Krypton. The text and every offset stay the same,
so the editor's caret math never notices, and each character is reported
once as a `[skia-text]` line.

Codex's review found three more real bugs in the host:

- **Enter in a dialog's text area accepted the dialog.** The ingress never
  said whether the focused editor was multi-line.
- **Every right click in canvas mode looked like a click on the bare
  desktop**, because the page's desktop-menu listeners classify by DOM target,
  and the target is always the one canvas.
- **A failed asynchronous clipboard write still let a cut delete its text.**
  The clipboard chords now go through the browser's own `copy` and `cut`
  events, which carry the text synchronously.

## Lessons

- **A host that borrows from the OS hides dependencies.** Native Skia's system
  font fallback made the desktop look complete without being complete. A
  second host with nothing to borrow showed the gap in one menu.
- **Poll what you cannot be told.** A focus-change callback misses the case
  where nothing changed locally but the context around it did. The native pump
  polled for this reason, and copying its shape beat writing a cleverer event.
- **Classify faults before you present them.** "Unhandled" says how an error
  arrived, not how bad it is. A renderer declining a window deserves a dialog,
  not a reboot.
- **When a harness floods you with input, suspect the harness.** A thousand
  repeats of one key is far more likely to be a tool than an app.
