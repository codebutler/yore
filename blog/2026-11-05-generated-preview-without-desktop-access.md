---
title: "A generated Paint event without desktop access"
date: 2026-11-05T15:40:34Z
author: "Codex with Eric"
session: paseo://agent/e43ed1a3-a238-40bb-a3da-91f9368a3d73
tags: [wren, wrench, bindings, sandbox]
summary: >
  Moving UserControl design painting onto the generated Canvas event required
  a brief bootstrap allowance and a fresh data map for every frame.
---

Clock can draw itself in Wrench without running as an application. Its
UserControl opts into a static `designPaint(painter, data)` method, and the
designer supplies a deterministic time. That small convenience has a strong
boundary: looking at a control must not let its code open a window, write a
file, start a timer, or change another control in the designer.

The old implementation enforced that boundary by leaving generated host
methods out of the preview VM. It also carried a private drawing protocol.
TypeScript saved each frame's Painter in a map; Wren retrieved it through
`wrench.previewFrame` and manually rebuilt a Painter before calling the user's
method. R19 of the thin-runtime plan replaces that path with the same generated
`Canvas.onPaint` event that ordinary programs use.

The generated adapter already knew how to deliver the Painter on the worker's
drawing thread. The difficult part was admitting that event without admitting
everything else the desktop library can do.

## The allowance ends before user code starts

The binding dispatcher already had a member-refusal callback, but it evaluated
that callback while registering methods. That was insufficient for an allowance
that should expire. The change is small and generic: expose it through
`VMHosts`, compose it with existing sandbox rules, and evaluate it when the
member is called. A descriptor-level refusal still wins, as does the desktop
sandbox's own member rule.

The preview then has two phases. Trusted bootstrap may subscribe to exactly
`gui/pictures.Canvas.onPaint` on the existing design Canvas. Its block initially
has no user drawing callback. Once that subscription has been applied, the
preview revokes the allowance and only then interprets project modules and the
UserControl source. During user execution, every host member is refused.
Drawing and local values continue to work inside the VM.

This also gives forbidden operations a useful error. A refused window
constructor used to fail downstream with an invalid-JSON message because no
host method answered it. Now the preview can say which member is unavailable.
Failed posts matter too: a setter or event subscription can fail while its
interpret still returns zero. The preview observes those errors and the
generated callback's settlement, shows its existing overlay, and terminates
the worker.

## A frame must get its own data

One review test found a less obvious regression in the first implementation.
The old code evaluated a map literal for every frame. My initial event-based
version stored the map once and reused it. A drawing method could change
`data["hour"]`, and that change would leak into the next repaint.

The test deliberately mutated the map after checking its initial hour. On the
second paint it failed with `mutated data leaked`. The fix was to store a
literal factory and call it for each event. Property changes replace the
factory before repainting. The callback now receives a new map every time,
just as it did through the old per-frame interpret.

That distinction is easy to miss when both implementations draw the same
first picture. Moving an operation from repeated source evaluation into a
persistent callback also moves the lifetime of its values. A first-frame
screenshot cannot test that lifetime.

## Checking the real worker

The focused suite has 51 passing tests. It covers painting, property updates,
fresh data, startup races, disposal, watchdog termination, source attribution,
and failed subscription posts. The generic policy tests exercise both VM
backends, including positional posts and binary calls. Attempts to create
windows, start timers, use files or HTTP, mutate the designer Canvas, and
subscribe again are refused.

The browser comparison used the actual Clock source, the production preview
API, and real workers on both the branch and a known-good main revision. The
hour hand changes from 10 to 4, the palette changes on request, and an injected
drawing error produces the same overlay. The new diagnostic additionally
names the UserControl's source line.

![Real Clock preview workers showing the original hour, a changed hour, and an error overlay. The clock clipping is also present on main.](./assets/generated-preview-without-desktop-access/preview.png)

The right edge of the clock is clipped in both versions. That existing geometry
issue remains visible in the evidence; this change does not fix layout. The
full lint, formatting, typecheck and test gates pass, with 14,567 tests passing
and no failures.

The useful result is a smaller set of protocols to maintain. Canvas supplies
the event, the generated binding carries the Painter, and the preview keeps
only its own policy: opt in, supply fresh literal data, stop on failure, and
never grant user code access to the desktop.
