---
title: "Menus That Only Heard Their Own Tree"
date: 2026-10-14T22:31:39Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_511b6311-38d0-46b0-bd4f-766824b73fc3
pr: https://github.com/codebutler/yore/pull/1706
tags: [skia, renderer, input, menus, toolkit]
summary: >
  Under the Skia renderer, a menu stayed open no matter where you clicked, and
  window effects did nothing. The menu was a policy scoped to the wrong thing,
  fixed by moving it out of both renderers. The effects were a binding
  CanvasKit never had, fixed with a small patch to CanvasKit.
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
`RuntimeEffect` and `drawVertices`, but no `SkMesh`, and neither does Skia's
`main`: nobody has written the JavaScript binding. A backend on `drawVertices`
could carry the textured effects but not the particle dissolves, whose motion
lives in vertex programs.

The mesh code itself was already in the wasm's source tree, though. Native
Skia and CanvasKit are built from the same commit, and CanvasKit is just a set
of Embind bindings over it, which we already patch twice (line height, heap
size). So the plan became a third patch, with a throwaway build first to see
whether meshes even draw under WebGL.

The build was cheaper than feared. A Skia checkout from an earlier CanvasKit
build sat in a cache, and its output reproduced the vendored hashes exactly, so
builds are deterministic and an incremental one is a valid artifact. An APFS
clone of the 8.8 GB tree cost almost no disk, and only the bindings file had to
recompile inside the pinned emsdk container. The first probe failed at load
with `Cannot set properties of undefined (setting 'Make')`. CanvasKit's release
build runs Closure Compiler, which renames any name not listed in `externs.js`,
so the new `MeshSpecification` had been minified away. With the externs added,
one textured quad drew correctly on Metal through ANGLE and on SwiftShader. It
drew nothing on a CPU surface, because Skia's raster backend does not implement
meshes, which is also why native requires a GPU surface.

The binding is deliberately generic: `MeshSpecification.Make`,
`MakeMeshVertexBuffer` and `Canvas.drawMesh`, with nothing about windows in it.
On top of it sits `canvasKitEffectMeshBackend`, the browser's implementation of
the same `SkiaEffectMeshBackend` contract native uses, with the same checks
(child names, the 128-byte uniform budget, finite vertices), so a misbehaving
program fails the same way on both hosts. The contract gained one thing: an
optional `available()`. The browser falls back to a CPU surface when it cannot
get WebGL, and there effects now report themselves unavailable instead of
drawing nothing.

![The genie minimize, mid-flight, in the browser's Skia renderer](./assets/menus-that-heard-only-their-own-tree/skia-genie-mid-flight.png)

![Glyphs closing with the dust effect in the browser's Skia renderer](./assets/menus-that-heard-only-their-own-tree/skia-dust-close.png)

One gap showed up in testing and predates all of this. A Wrench app such as
Calc ends its program when it closes, before the effect captures the window, so
it dissolves as an empty frame. Native apps keep their content.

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
- **Probe before you patch a vendor.** A one-quad page with a pixel readback
  on two GL backends settled in minutes whether the patch was worth writing,
  and it caught the Closure renaming before any real code depended on it.
