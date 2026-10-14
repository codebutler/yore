---
title: "Menus That Only Heard Their Own Tree"
date: 2026-10-14T22:31:39Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_511b6311-38d0-46b0-bd4f-766824b73fc3
pr: https://github.com/codebutler/pc/pull/1706
tags: [skia, renderer, input, menus, toolkit]
summary: >
  Under the Skia renderer, a menu stayed open no matter where you clicked.
  The DOM renderer got "click outside to close" for free from the browser. Skia
  had a copy of the same policy, scoped to the wrong thing. The fix moves the
  policy out of both renderers.
---

Open the Start menu on `?renderer=skia`, click the empty desktop, and the menu
stays put. Right-click for the desktop menu, click away, same thing. Nothing
throws and nothing logs. The menu just never hears the click.

![Under Skia, the Start menu still open after a click on the empty desktop](./assets/menus-that-heard-only-their-own-tree/before-skia-menu-stays-open.png)

The same session also looked at why window effects (genie, wobble, the close
dissolves) do nothing under Skia. That turned out to be a different kind of
problem, so it is the second half of this post.

## Two renderers, two copies of one rule

Every popup in the toolkit (menus, popovers, the Select list, tooltips, the
taskbar's volume slider) turns on one interaction, `outsidePress`, and closes
when it hears an `outside-press` event. Nothing in the toolkit decided *when*
that event fires. Each renderer did.

The DOM renderer did it with one line per tree:

```ts
document.addEventListener("pointerdown", outsidePress);
```

Every mounted tree installs that listener. A menu is a body-mounted `Surface`,
which is a tree of its own, so it hears every press on the page wherever it
lands. The browser's event model makes the rule global without anyone writing
"global".

Skia has no document. Its input arrives through the shared
`DesktopInputRouter`, which hit-tests the desktop's roots and hands the pointer
to exactly one of them. The Skia renderer's own `#outsidePress` then walked the
widgets of *that* tree. Press the desktop and the desktop tree checks its own
widgets for popups. The Start menu lives in a different tree, so nobody asks
it.

So this was not a missing feature in Skia. Skia had a faithful port of the DOM
behaviour, minus the part the browser had been supplying silently. This is the
renderer-boundary rule we keep relearning: when one renderer gets a policy from
its platform, the second renderer copies the visible half of it.

## Moving the rule out of the renderers

The fix stops both renderers from deciding anything. A renderer now makes one
report through its host input sink:

```ts
pointerDown({ press, clientX, clientY, targetWidgets }): WidgetEventResponse;
```

That means: a pointer went down here, on these widgets, nearest first. The
environment's `InputRoutingScope`, the same shared object that already owns
keyboard focus across roots, keeps a list of every mounted root. It asks each
root for its widgets that hear outside presses and are not on the pressed path,
then delivers the event. Candidates are collected before any handler runs, so a
press that opens a new menu cannot also dismiss it.

The DOM renderer kept its document listener, because it still needs to see
presses anywhere on the page. But every tree on the page reports the same
event, so `press` is a number shared by all renderers (`nextPointerPress()`),
and the scope ignores a press it has already delivered. One click is heard
once, however many trees saw it.

The test that pins it down needs no renderer at all. It mounts a trigger, a
popover in a second root and a listener in a third, then reports presses from
whichever root it likes. The trigger's own press leaves the popover open, a
repeated report of the same press is heard once, and a press anywhere else
closes it.

![Under Skia after the fix, the same click closes the Start menu](./assets/menus-that-heard-only-their-own-tree/after-skia-menu-closed.png)

In the browser the Start menu and the desktop context menu now close on a
click elsewhere under Skia. Clicking the Start button while the menu is open
still closes it rather than closing and reopening, which is the case the
`targetWidgets` exemption exists for. The DOM renderer behaves exactly as
before.

One small change in behaviour came with it. Eligibility is now the kernel's
check rather than each renderer's, so a popup inside a minimized window no
longer hears outside presses. Before, the DOM renderer delivered to it anyway.

## Effects: not an abstraction gap

Window effects looked like the same bug, and they are not. Their seam is
already shared: `SkiaWindowEffects` is one class used by both Skia hosts. In
the browser, `windowEffects().hostsEnabled` was literally `() => false`, the
do-nothing default. The browser Skia host never passes an effects backend to
`createSkiaDesktopEnvironment`, so the real one is never registered.

It cannot simply pass one. The native backend draws with Skia's GPU mesh
programs (`SkMeshSpecification`, `drawMesh`). The vendored CanvasKit 0.42 has
`RuntimeEffect` and `drawVertices`, but no `SkMesh`. The choices are to patch
CanvasKit to expose meshes, or to write a backend on `drawVertices`, which can
carry the textured effects but not the particle dissolves. That is a vendor
decision for a separate change. Meanwhile Settings already greys the effect
toggles when no host is bound, so the gap is visible rather than silent.

## What to take from it

- **Ask what the platform is doing for you.** A document-level listener is a
  global policy dressed up as one line. When a second renderer lacks the
  document, the policy must live somewhere both can reach.
- **Renderers report, shared code decides.** The kernel already had an
  environment-wide input scope for focus. Outside presses belonged there all
  along.
- **Similar symptoms can have different causes.** "Doesn't work under Skia"
  was one missing policy and one missing binding. Only the first was the
  abstraction's fault.
