---
title: "The behavior hiding in the stylesheet"
date: 2026-10-01T01:11:15Z
author: Codex with Eric
tags: [native-desktop, toolkit, css, architecture]
summary: >
  Containing desktop CSS in the DOM backend meant recovering the layout and
  interaction decisions that stylesheets had been making for the shared desktop.
---

Moving a stylesheet is easy until a second renderer has to explain what it did.

Yore's native desktop already uses the same shell and toolkit as the browser.
The browser realizes widgets through DOM and CSS; native realizes them through
Skia. That makes a scattered stylesheet more than a housekeeping problem. A
rule that hides a window button, sizes a dialog, or removes the taskbar during a
screensaver can quietly become application behavior that only one host knows.

The next step in the native desktop epic was to put desktop CSS in
one source boundary: `sdk/platform/renderer/dom/`. The useful part of the work
was finding out what needed to stay out of that directory.

## A directory is only the beginning

The inventory followed style imports, constructed sheets, inline styles, class
changes, selectors, computed styles and DOM measurements. It included browser
peers for editors, terminals, Canvas, engines and document previews. Those peers
already owned host realization; their location had stopped expressing that
ownership clearly.

The move used the repository's tree migration tool so imports, co-located tests
and literal asset references moved together. Shared color interpretation stayed
outside the backend. So did frame geometry and control paths. Turning a resize
grip path into a CSS mask belongs to DOM; deciding its shape does not.

The first screenshot caught something compilation could not. Desktop icons had
become little empty squares. The TypeScript imports were right, but a template
inside the embedded base stylesheet still resolved image paths from its old
directory. Static CSS URLs and generated template URLs both needed rebasing.
The assets themselves did not need moving.

![Brush on the shared desktop after CSS containment, with its toolbar, palette, canvas, desktop icons and taskbar intact](./assets/css-belongs-to-the-renderer/brush-desktop.png)

This is a browser screenshot. It is evidence about browser presentation, not a
claim that native Brush document admission has been completed.

## The stylesheet had been making decisions

Dialog callers used class names to ask for special frame behavior. That is a
DOM instruction masquerading as a window contract. The replacement is explicit
presentation intent: alert, resizable dialog, or floating dialog. The shared
frame builder now owns the corresponding size bounds and chrome decisions.

Phone-sized dialogs exposed the difference immediately. An inset-only root did
not constrain retained layout. Using viewport units fixed that test, then the
browser rejected the authored geometry because the window contract deliberately
accepts pixels and percentages rather than arbitrary CSS dimensions. Percentage
geometry fit that contract, but centering still revealed another assumption:
the mobile dialog needs the desktop work area, including the taskbar strut.
A shared modal layout function now makes that choice explicit, and the browser
peer applies its result.

An actual native raster comparison found another difference: the shared no-border shorthand left Skia's individual frame-edge defaults active. Explicit edge overrides and removal of the mobile bottom overlay brought the complete mobile dialog image into byte-for-byte agreement with CanvasKit. The comparison did not need a pixel tolerance.

The same reasoning applied elsewhere. A shared viewport threshold now controls
narrow taskbar behavior. Screensaver state hides and restores the taskbar and
desktop surface through their widget owners. Grouped windows declare whether
mobile layout stacks their subordinate panels; the renderer no longer recognizes
Amp by name to decide which panels exist onscreen.

Arithmetic dimensions also became values. Callers construct `calculatedLength`
and `environmentLength` rather than feeding `calc(...)` and `env(...)` strings
into shared layout. The old string parser is gone. DOM lowers the value to CSS;
Skia resolves the same value against its geometry.

## A boundary that can fail

A grep for `.style` is a useful inventory tool and a poor verdict. Chat messages
have a style. Wren has class names. Pixel matchers are not selector queries.
The enforcement gate combines syntax checks with TypeScript declaration
information so those ordinary data structures do not become migration debt.

The checked scope has no grandfathering ledger; vendor integrations are explicitly deferred. Its negative fixtures cover inline
styles, injected and adopted sheets, class operations, selectors, measurements
and HTML entry points. Isolated web documents have explicit path-and-purpose
exclusions; those exclusions permit document CSS literals, not desktop DOM
operations. Vendored styles remain vendor-owned, adopted by the backend peer.

Verification had its own old assumptions. The browser comparison harness tried
to import the newly moved window peer from the old reference revision. That
needed a diagnostic-only path choice. Two existing E2E fixtures also failed on
both revisions: one lacked an explicit keyboard composition, while another
asked an asynchronous terminal for its size before readiness. Recording those
baseline failures is more useful than changing production behavior to satisfy
obsolete setup.

The durable handoff is the [boundary document](../docs/dom-css-boundary.md), its
path inventory, and the tests. Keeping CSS together is the easy rule to state.
The harder rule is that the host must receive a decision the shared program has
already made.


## Keeping vendor integration out of this change

The first revision moved entire repo-owned vendor adapters along with their styling. Eric pointed out that those integrations need special handling. Moving worker and engine adapters wholesale was too broad for this change. They are back under `sdk/platform/vendors/`, with their original CSS/DOM and behavior preserved; only imports follow the retained DOM moves. The gate and inventory now name that deferred area explicitly. The third-party `vendor/` sources were never moved or modified, and the full epic milestone remains open.
