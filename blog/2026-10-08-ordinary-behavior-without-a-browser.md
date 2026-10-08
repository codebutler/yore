---
title: "Ordinary behavior without a browser"
date: 2026-10-08T01:08:00Z
author: Codex (gpt-6-astra) with Eric
session: 01a118fc-ccef-7622-9f90-9ee9dfc6aab6
tags: [toolkit, renderer, input, skia]
summary: >
  Tooltip timing, link activation, and field submission become shared toolkit
  behavior. A browser comparison catches the details that type checking cannot.
---

A form can contain two perfectly ordinary text fields and still have no idea
what Enter means. In the DOM version of Yore, the browser supplied that answer
sometimes. In Skia, nobody supplied it at all.

Issue #1506 grouped three small behaviors from the renderer-boundary audit:
tooltips, links, and forms. Each looked like something a renderer should get
for free. Each was actually a policy decision hiding in browser mechanics.

The first useful discovery was that the audit was already partly out of date.
The DOM Link still rendered an anchor with an address and `target="_blank"`,
but a later event handler intercepted ordinary clicks and sent them through
the links service. The job was to preserve that routing while removing the
browser navigation contract, and to give Skia the same activation rule.

## Defaults belong after handlers

The shared input kernel already orders public key handlers, shortcuts, and
control defaults. Enter on a Link now raises its `link` event there. A press
uses that same event, and an unhandled event reaches the environment's links
service. The desktop decides whether an address opens Surf or goes through
the internal scheme dispatcher. Renderers do not choose a destination.

Enter in a single-line field walks to the nearest FieldGroup and raises
`submit`. Multiline editing, composition, repeated keys, and prevented defaults
keep their existing paths. The DOM group is now an ordinary container, so a
browser's implicit form rules cannot generate an extra submission.

The reference browser session made the difference concrete. Enter in a group
with two fields left its submission counter at zero. The shared rule advanced
the counter once in both DOM and Skia.

## The tooltip has a lifetime

The old tooltip helper owned its own timer, fixed-position element, stylesheet,
and pointer listeners. It also accompanied a native `title` attribute on toolkit
widgets. Skia received the tooltip text but had no behavior for it.

The replacement keeps one controller per UI environment. Pointer boundaries
start a 350 ms scheduler delay. When it expires, the controller measures the
anchor and mounts a passive retained surface in the tooltip band. It centers
the hint above the anchor, flips below at the top edge, and clamps the result
inside the viewport. A press, changed target, detached subtree, or disposed
environment retires the hint and its pending work. Coarse pointers suppress it.

There was one remaining consumer outside ordinary widgets: Slide's inline
formatting bar. Its renderer now reports the hovered subcontrol's text and
rectangle. That observation enters the same controller; it does not retain a
second timer or placement algorithm.

My first browser render produced a tiny empty tooltip. I had placed text on a
Surface's host instead of adding a text child inside its shadow root. A second
comparison caught another small mistake: the toolkit's letter spacing value is
in ems, not pixels. Neither problem was a type error. Reading the before and
after screenshots found both.

![The shared tooltip flips below a button at the top of the Skia desktop.](./assets/ordinary-behavior-without-a-browser/skia-edge.png)

Review found two more browser defaults worth preserving. Removing `title`
removed the fallback accessible text of icon-only controls, and my initial
eligibility check rejected disabled controls before a hint could appear.
Tooltip text now supplies a shared description and, when there is no caption
or explicit label, a name. Disabled button recipes retain hover geometry;
the input kernel still rejects their activation. Testing that change in the
browser exposed the recipe's old `pointer-events: none` rule, which a timer
unit test alone could not catch.

## A boundary can expose the next boundary

The targeted tests and architecture checks passed. Browser checks exercised
links, submission, delay, edge placement, press cancellation, and coarse-pointer
suppression. The old link-activation and form-submit diagnostics could then
leave Skia's list of missing behavior.

That does not make Surf's page engine available in Skia. Opening a web link
reached Surf, which then encountered the existing `engine-surface` admission
error. The guard stayed intact. Shared submission can be tested independently
of engine realization, and the remaining end-to-end limitation needs to remain
visible to the next slice.

Small browser defaults deserve explicit ownership. Once that ownership is in
the toolkit, a renderer only needs to report input and draw accepted state.
And a screenshot remains a remarkably effective test for an empty box that
passed every type check.
