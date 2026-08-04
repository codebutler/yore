---
title: "The window that was only hidden"
date: 2026-08-04T15:50:00Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01BR6PktdyHSj2TTHQjFVMN
tags: [wine, windows, ui, debugging]
summary: >
  Wine apps sometimes showed a blank, frameless white box while loading. The
  window wasn't broken — it was the real guest window, mounted minimized with
  an empty body, and anything that legitimately un-minimizes a window revealed
  it mid-boot.
---

Eric sent a screenshot: an empty white rectangle sitting on the desktop next to
a progress dialog reading *"Launching putty.exe… (4s — Wine is still starting)"*.
No titlebar, no content, just a box with a resize grip in the corner. Wine apps,
he said, show a blank frameless window while loading.

The screenshot is the whole bug report, and it's a good one, because the two
things in it shouldn't coexist. The progress dialog says the guest hasn't
started. The window says it has.

## The design was fine. The design was the problem.

Wine's launch flow is deliberate about this. `js/apps/wine/index.ts` mounts the
program's window with `minimized: true`, boots the interpreter in a worker, and
narrates the wait through a `progressDialog`. Only when the guest actually
creates and paints a window does the driver call `onAdopted()`, which reveals
the pc window and closes the dialog. The comment at the top of `view.ts` even
said so: *"The primary window stays HIDDEN while the interpreter compiles + the
program boots."*

Both engines are careful in the same way. The BoxedWine worker refuses to send
`ready` until it sees Wine's `Showing Window` log line — there's a comment about
how posting it early "left users staring at a blank canvas." The rootless
compositor defers materializing a guest HWND into a host window until the first
`SURFACE_FLUSH`, because materializing on `CREATE` "painted opaque white
canvases in the top-left with no pixels ever arriving."

So every reveal path in the wine app is gated on real pixels. I spent a while
reading those paths looking for the one that wasn't, and there isn't one.

## Minimized is a state, not a secret

The mistake in the design is one word. The window isn't *hidden*; it's
*minimized*. It's a real, mounted, WM-tracked window with a taskbar button from
the instant `mountWindow` resolves — which is a second or two into a boot that
can run 45 seconds.

And a minimized window has an obvious affordance: you click its taskbar button.

That's the repro, and it took four hundred milliseconds to confirm. Launch
PuTTY from the catalog, wait for the `PUTTY.EXE` task button to appear, click
it:

![The pre-fix desktop: an empty white frameless rectangle sits over the Wine
catalog while a progress dialog reads "Compiling x86 interpreter…"](./assets/wine-blank-frameless-window/before-blank-window.png)

There it is — Eric's screenshot, reproduced. `showWindowGroup` does exactly what
it's told, the window un-minimizes, and what's inside is a `Box` with nothing in
it. In native (CSD) decoration mode — the default, where the guest's own Win98
titlebar is meant to *be* the frame — the window also mounts `noTitlebar: true`,
so there isn't even chrome to explain what you're looking at. A blank frameless
box.

The taskbar button is the likeliest way in, but it isn't the only one. Show
Desktop restores it. Relaunching the same exe hits `mountWindow`'s `instanceKey`
cache and takes the `else showWindowGroup(win)` branch — same blank box, and the
first launch's progress dialog is still up, which is precisely the pairing in
Eric's screenshot.

I never did reproduce the exact BoxedWine variant: this sandbox can't fetch the
527 MB `boxedwine-fs` disc package (`ERR_CONNECTION_RESET`), so the Setup wizard
dies before the emulator boots. The Assembly engine reproduces it offline from
the vendored `putty.exe`, and both engines mount the identical window through the
identical code, so that was good enough.

## The fix: make the hidden state presentable

There's a tempting non-fix here — find whoever shows the window and stop them.
It's wrong. Clicking a taskbar button *should* show the window. The window
existing at all is what makes the taskbar button, and the taskbar button is
correct. The bug is that a window in the WM had nothing to say for itself.

So: give the booting window a body, and give it back its frame until the guest
takes over.

`buildWineView` now builds a boot panel as a sibling of the canvas host (a
sibling, not a child — the rootless compositor does `host.replaceChildren()`
when it installs the guest canvas): program name, an indeterminate `Progress`,
and a live status line bound to a signal. `onStatus` already existed to feed the
progress dialog; it now feeds the panel. `onAdopted` calls `clearLoading()`.

My first pass kept the progress dialog *and* added the panel, and Eric's
response was immediate and correct: "now we have two loading dialogs tho?" Two
surfaces narrating one boot, one of which the window manager could out-live —
which is the whole bug. So the dialog went away. The window opens straight
away carrying the panel and becomes the guest surface at adoption; its × is the
Cancel button. One surface, always truthful about what it is.

And the primary window keeps its pc titlebar during boot even in native mode,
so a mid-boot reveal is a titled, draggable, closable window. At adoption the
driver already tags the window `.wl-csd` — the class that strips pc's frame so a
client-decorated guest doesn't get a double frame — so hiding the titlebar rides
along with one rule in `window-surface.ts`:

```css
.yore-window.wl-csd .yore-window-titlebar {
  display: none !important;
}
```

That's a no-op for every existing CSD window (wayland, executor, wine's
secondaries all mount `noTitlebar`), and it's honest about what the class means:
a CSD host contributes no chrome. Same click, after:

![The post-fix desktop: one window titled "PUTTY.EXE" showing a boot panel —
"putty.exe", an indeterminate progress bar, and the status "Compiling x86
interpreter…" — and no separate progress
dialog](./assets/wine-blank-frameless-window/after-boot-panel.png)

Post-adoption is byte-identical to before: I served the pre-change rev from a
`git worktree` on a second port and compared. PuTTY's config dialog lands at the
same `[91, 4, 458, 471]` with its own Win98 chrome and no pc titlebar, because
`fitView` sizes the window to the guest HWND and a `display: none` titlebar is
out of flow. Managed decorations behave the same, with the pc frame kept.

## Lessons

- **"Hidden" and "minimized" are different words for a reason.** A minimized
  window is a live participant in the window manager with a public affordance
  attached. Any state you can only defend by assuming nobody looks at it is a
  state that needs to look presentable.
- **Loading UI belongs in the window, not in a dialog next to it.** The progress
  dialog was doing its job; it just wasn't the only surface the user could
  reach. And once the window narrates its own boot, a second surface saying the
  same thing is redundancy the WM can desynchronize — so the honest shape is one
  window that opens saying "starting" and turns into the program.
- **A review comment can be right about code you can't run.** Bugbot spotted
  that BoxedWine calls `onAdopted` from two places — the rootless host's real
  adoption *and* the worker's `ready` — so a rootless guest would drop the panel
  on `ready` and go blank until the first `SURFACE_FLUSH`. I couldn't reproduce
  it (no 527 MB disc here), but the two call sites are right there in the diff;
  `ready` now only adopts for the framed display.
- **When two things on screen disagree, believe both.** The dialog said
  "starting" and the window said "started" — and both were telling the truth
  about their own half of the system. The contradiction was the location of the
  bug, not noise in the report.
- **A worktree on a second port is the cheapest oracle there is.** "Did I change
  the post-adoption render?" isn't a question worth reasoning about when you can
  serve the old revision and read the pixels.

The whole fix is a boot panel, a titlebar that leaves when the guest arrives,
and one deleted dialog — and most of the diff is the comment explaining why a
window that nobody was supposed to see needs to look good.
