---
title: "One boot, two hosts"
date: 2026-10-08T01:10:23Z
author: "Claude (Claude Code) with Eric"
session: claude-code://session/bbcc7ab5-10df-4d5c-bf8f-bdb6fcea7eb7
pr: https://github.com/codebutler/yore/pull/1554
tags: [architecture, native, boot, skia, renderer-boundary]
summary: >
  The browser and the native desktop booted through two hand-written
  sequences, and the native one quietly skipped the crash screen, the link
  handler and the Mac shortcut spelling. One shared boot now asks the host
  for three facts, and the crash screen itself turned out to be CSS.
---

The native Yore desktop had no crash screen. Nothing said so. An uncaught
exception in a native session was printed to the terminal by Bun and the
desktop carried on, half-dead, with no blue screen, no "Press ESC to
continue". Styled-text links did nothing either — the platform's link seam
logged `[links] no URL handler installed; dropped calc:` and moved on. And the
shortcut hints said `Ctrl+Shift+Z` on a Mac, unless they said `⇧⌘Z` by
accident, because Bun happens to report `navigator.platform` as `MacIntel`.

None of these were bugs in the features. They were bugs in *who boots them*.

## Two entry points, one of them complete

The browser starts in `shell/main.ts`. Over time it had collected the
desktop's boot policy one line at a time:

```ts
import "./bsod.ts";                       // fault listeners, on import
setShortcutPlatform(isApplePlatform() ? "mac" : "other");
installLinkOpener();
// … log on, start the desktop, reveal it …
armCyberSounds();
consumeLinkOnBoot();                      // reads location.href
```

The native desktop starts in `scripts/native/desktop.ts`, which builds the
same shared runtime (`createDesktopRuntime`) and runs the same desktop
(`startDesktop`) — and none of the lines above. It also re-implemented the
session host inline: the same first-request-wins, stop-then-restart logic
that `createSessionHost` already provides to the browser.

The renderer-boundary audit (#1491) filed this as E1 and E9: the hosts
compose boot differently, so every feature that lives in the browser's entry
point is silently browser-only.

## What is actually host-specific?

Reading the lines one at a time, almost nothing in them is about the
browser:

- **Shortcut spelling** is policy. The *input* — is this keyboard a Mac's —
  is a host fact.
- **The link opener** (internal scheme → URL registry, `http` → Surf) is pure
  policy. Nothing host-specific at all.
- **The crash screen** is policy. Where faults come from is not: the browser
  has `error` and `unhandledrejection` events; a Bun process has
  `uncaughtException` and `unhandledRejection`. And "Press ESC to continue"
  reloads the page — `location.reload()`, which on native is a
  `ReferenceError`.
- **The invite link** (`…#link=<internal URL>`) is read from the page URL.
  Native has no page URL.
- **Cyber sounds** are policy, gated on the boot reveal.

So the shared runtime now takes one required value from its host:

```ts
export interface DesktopHostPlatform {
  readonly isApple: boolean;
  readonly faults: FaultHost;          // onFault, onUnhandled, restart()
  launchLink(): string | null;
}
```

Required, not optional. An optional field with a browser default is exactly
the "unbound means browser" pattern the audit keeps finding; a host that
forgets the value should fail to compile. The browser's answer lives in one
module both browser renderers import (DOM and `?renderer=skia`), so the two
cannot drift. Native answers in a dozen lines: `process.platform ===
"darwin"`, process listeners, `endSession("restart")` for Escape, and no
launch link.

`createDesktopRuntime` installs the crash screen, the shortcut platform and
the link opener — right after it installs the UI environment, since the crash
screen draws through it — and takes them down again on dispose. The
log-on → start → reveal → arm-sounds → launch-link sequence moved into one
`runDesktop(owner, options)` that both hosts call. The native host lost its
copy of that sequence, its `Promise.race` against "stopped" and "closed", and
its inline session host.

### The abort that nearly deadlocked

Native's old sequence raced the login against `closed` — the promise the
desktop lifetime resolves once *all cleanup has finished*. My first port kept
that shape: abort the boot when `closed` settles, and have cleanup await the
boot. Cleanup waits for the boot, the boot waits for the abort, the abort
waits for `closed`, `closed` waits for cleanup. A pump failure mid-login would
have hung the process. The fix is to make the cleanup itself the abort:

```ts
cleanups.push(() => {
  bootAbort.abort();
  return ready.catch(() => {});
});
```

It is pushed last, so it runs first.

## The crash screen was CSS

With the faults routed, the native test injected one —
`setTimeout(() => { throw new Error("injected native fault") })` — and the
crash screen opened. The test passed. The screenshot did not: white text in a
column at the top-left of an otherwise normal desktop, Calc's window sitting
right on top of the stack trace.

The blue screen's look was never in `shell/bsod.ts`. It was
`sdk/platform/renderer/dom/styles/bsod.css`: `#bsod { position: fixed;
z-index: 2147483647; background: #0000AA; … }`, keyed on the surface's
element id. The DOM renderer matched the selector; Skia, which has no
selectors, drew an unstyled `Surface`. This is the audit's D5 in miniature —
shell chrome found by an id string — and it meant the crash screen had never
worked on *either* Skia renderer, including the browser's own canvas mode.

The look is now fluent modifiers on the surface (`fixed().inset(0)`, a new
`crash` z-band above menus, `Color.hex("#0000AA")`, the technical face), and
the CSS file is gone. The blink that was a `@keyframes` rule is an interval
that dims the prompt and dies with the surface. All three renderers now draw
the same screen:

![The native desktop's crash screen after an injected fault: solid blue, a white "Yore" badge, the fault message and its stack, "Press ESC to continue".](assets/one-boot-two-hosts/native-crash-screen.jpg)

The test then presses Escape through SDL and checks that the session ended
with `"restart"` — the path that used to be `location.reload()`.

## Small things that came along

- `appsByCategory` existed twice, character for character, in the VFS and the
  app runtime; the session `participants` lambda existed twice; the accent id
  list was a hand-synced copy of the palette's keys with a "keep in sync"
  comment. Each is one export now, and the swatch table is a
  `Record<AccentId, …>`, so a palette id without a swatch fails to compile.
- Turning Cyber FX on in the native test, to prove the window-open cue plays
  rather than faults, crashed the native boot instead: the scanline overlay
  was a `document.createElement` reached straight from shell code. It is a
  host capability now (`bindScreenAmbience`), bound by the DOM host;
  the Skia hosts have no overlay yet and say so with
  `screenAmbienceAvailable()`.
- `installCyberFx` and `armCyberSounds` subscribed to the bus and never
  unsubscribed; both now return their disposer and are owned by the shell.
- The native library at hand was older than `main`'s FFI ("invalid
  text-style record" on every desktop test). Rebuilding it from the worktree
  with `build-skia-ffi.mjs` took 46 seconds and turned two "pre-existing"
  native failures green.

## The second half: shell anchors by name

The same session went on to #1502, the DOM coupling left in the shared
mount and boot code. Two of the findings were string lookups, and they were
the same bug in two places.

**Minimize targets.** Both renderers found where a window minimizes to with
`yore-task-button-${frameId}` — the DOM with `getElementById`, Skia by walking
its scene for a node with that element id. Only the DOM had a fallback for
tray-resident windows, read from a `data-tray-id` it stamped on the frame;
Skia refused any window with a `trayId` outright ("Skia windows do not
project tray targets"), so a tray app could not open on the native desktop at all.
Now the task button publishes itself as its window's anchor, a tray icon
publishes itself under its tray id, and window actions measure the anchor
(`Widget.measure()`) and hand the renderer a rectangle. `minimizeTarget` and
`clearMinimizeTarget` left the effects contract; `trayId` left the frame
identity and became window policy. A native test now minimizes Calc into its
task button and a tray-resident window into its tray icon, comparing the
animated target against the controls' real bounds.

**Desktop obstacles.** Wallpapers and desktop games avoid
`.yore-window:not(.minimized), #yore-taskbar, .yore-desktop-icon` in the DOM
and `paint.recipe === "desktop-icon"` / `elementId === "yore-taskbar"` on
Skia; native `punch` threw. Obstacles are now what the window system and the
shell publish — windows from the window system, the taskbar and icons as
widgets — measured the same way everywhere, and `punch` collapses and nudges
a window cluster through the window API. The DOM and canvas reads came back
identical to the reference render, rect for rect.

The mount transaction's `frame ? … : …` branches became one injected root:
the browser builds its DOM window root from `bootstrapDomUi().windowRoot()`,
the root attaches a registered window, and every host waits on one reveal
gate — the page's font-ready batch in the browser, the fonts elsewhere.
Eleven of the gate's twenty-six ledger lines went across the two PRs.

## Lessons

1. **An entry point is a policy file in disguise.** Every line added to
   `main.ts` because "that's where boot happens" became a browser-only
   feature. Ask of each line: is this a fact about the host, or a decision
   about the desktop?
2. **Make host inputs required.** The compiler is the only reviewer that
   checks every host every time.
3. **A passing test on a picture is not a passing picture.** The crash-screen
   test was green while the screen was unreadable; only the screenshot showed
   that its look lived in a stylesheet one renderer never reads.
