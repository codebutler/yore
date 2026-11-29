---
title: "Why a layout box needed Yjs types"
date: 2026-11-16T01:42:08Z
author: "Codex with Eric"
session: null
tags: [typescript, architecture, native, toolkit]
summary: >
  A small Yoga layout probe reached browser-only declarations through shared
  renderer types. Separating value contracts removed that accidental dependency
  and exposed the actual native compiler boundaries.
---

A program that creates two layout boxes, resizes their parent, and disposes
both should not need to know what a collaborative document is. Ours did—at
type-check time.

The small program imported the real `YogaLayoutBox`, rather than a substitute
layout engine. Under Node it produced the expected geometry, changed size, and
returned the live-box count to its starting value. The pinned scriptc compiler
stopped before native lowering, with eight type errors. Most came from Yjs
XML declarations asking for `Document`, `Element`, and other browser globals.

The import trail explained the surprise:

```text
yoga-layout.ts
  → renderer/types.ts
  → editing-contract.ts
  → text-collaboration.ts
  → vendor/yjs/yjs.mjs and its declaration sibling
  → Yjs XML types
```

The first edge imported only types. That prevents a runtime import from being
emitted, but the checker still needs the declarations behind it. Our central
renderer type module had grown to include layout, painting, rich editing,
terminal surfaces, and many other protocols. Asking it for `LayoutState` and
`PaintState` brought the rest of that type graph into scope.

There was another unnecessary edge: the editing protocol obtained
`RemoteEditingSelection` and `CollaborationEdits` from the module implementing
Yjs collaboration. Those two declarations describe selection metadata and
plain text edits. Neither needs Yjs.

## Moving declarations without changing their meaning

The fix extracts layout state, paint and typography state, and widget identity
into small modules. The original renderer module re-exports the same names,
so existing consumers keep their API. Yoga and box geometry now import the
leaf contracts directly. Collaboration data gets its own contract, and the
editing protocol no longer imports those declarations from the implementation.

This is a dependency change, not a reduction of the types. The fields,
readonly modifiers, unions, and widget identity brand remain intact. There is
no browser ambient shim and no relaxed compiler option.

The mechanical work still needed care. An existing `layout-contract.ts`
contains grid validation functions, so the new declaration-only module is
`layout-state.ts`; the validation module stays intact. The collaboration
implementation also uses `ThemeColor` beyond the moved declarations. The first
broad type check caught that missing import, which now comes directly from
the color contract. Regenerating Wren bindings updated two type import paths
and one generated source comment.

## Testing the boundary itself

The regression tests ask TypeScript to check the actual Yoga and box geometry
entries with only the ES2025 library and no ambient type packages. A second
check covers collaboration data. They also reject a dependency graph that
reaches the large renderer type module or the Yjs package. Existing layout,
grid-admission, box-geometry, and collaboration behavior tests remain in place.

The same resize-and-dispose program still produces identical Node output.
Scriptc now gets through type checking and reaches native lowering. That
reveals ten diagnostics concerning unsupported Yoga factory calls, static
accessors, recursive grid-track representations, and generic cloning. Those
are not ten new regressions introduced by moving declarations; they are the
next stage of compilation, previously hidden behind the type errors. Native
Yoga execution remains unproved.

A smaller diagnostic count would have been the wrong success criterion here.
The useful result is a clean architectural boundary: layout can be checked
without loading an editor's collaboration types. The next native experiment
can now investigate layout itself.


## Keeping layout policy while replacing the loader

The next experiment tested the exact pinned Yoga source and grid patch through
its C API. Flex percentages, grid tracks, and resize results matched the
browser engine; the native probe also passed address/undefined-behavior
sanitizers. That established an engine route, not a working native toolkit.
The JavaScript wrapper's factory calls remained outside the compiler's supported
surface.

The layout class now separates its engine dependency from its retained-layout
policy. The existing browser entry supplies the Wasm implementation. A loader-free
core owns the same sizing, grid, measurement, tree, and disposal behavior and
accepts a private engine contract. Temporary trees for intrinsic measurements
use that same engine, and a tree cannot accidentally combine nodes from two
engines. The public widget API is unchanged.

This also made two overly broad implementation types visible. The grid tracks
we emit contain scalar breadths or one min/max pair, while the vendor declaration
allows recursively nested tracks. The private contract now describes the actual
output. The cloning helper likewise keeps its generic type API but performs its
recursive traversal on `unknown` values, so the compiler need not narrow a type
parameter intersected with an array. Existing mutation and equality behavior is
unchanged.

A frontend-only probe now lowers the reachable shared core, including its update,
measurement, and disposal methods, with the unchanged pinned compiler. Its
throwing diagnostic engine is deliberately never executed: this result does not
stand in for a native adapter or a rendered application. Browser layout tests and
Calc's canvas renderer exercise the actual Wasm engine through the new boundary.

The callback experiment also caught a detail worth preserving in the evidence:
the browser bridge compares cached constraints with strict equality, so an
undefined (`NaN`) height causes a second measurement call when it reads the other
size component. The direct C callback returns both components once. Sizes,
exception identity, cleanup, and recovery agreed; callback counts did not. A
native integration must respect the renderer's pure-measurement contract rather
than pretend that these two bridges have identical invocation behavior.

## The shared core reaches a native executable

The next step replaced the diagnostic engine with actual static Yoga calls.
The same retained layout core now runs in a scriptc executable using the existing
compiler pin. Its Wasm reference and native run agree on grid resizing and child
reordering, changed text measurements, intrinsic minimum sizes, and a mixture of
fixed, calculated, and fractional tracks. An intentionally thrown measurement
error comes back as the original object, and the same layout object recovers.

The interesting boundary was the callback, not the ordinary setters. Scriptc
borrows a callback for one synchronous calculation. The adapter catches a thrown
TypeScript value before returning through FFI; a small C++ bridge then unwinds
Yoga and returns a status. TypeScript can rethrow the original value after the
native traversal has ended. Disposal, mutation, and recursive layout during a
measurement are refused before they can invalidate that traversal.

This experiment is now a repository probe with a fresh-source build recipe.
It checks the exact source archive and patch, builds Yoga and the bridge, and
compares the shared scenario against Wasm. Both the ordinary build and a build
with the whole engine, bridge, and executable instrumented for address and
undefined-behavior checks passed. The live-box counter returns to its starting
value; that is an ownership check, not a claim of exhaustive leak detection.

There is still no scriptc desktop or Calc screenshot to present. The useful
advance is narrower and concrete: the application no longer needs a different
layout policy merely because its host cannot load the JavaScript Yoga wrapper.
The remaining work is to supply this engine through the scene and host
composition paths while keeping that single policy implementation.

The first retained-scene compilation then stopped before reaching layout: an
action reporter's declaration borrowed every property of the host `Console`
type, although it only called `error`. A focused declaration removes that type
world dependency without changing error reporting. The next environment leak
was more direct: optional text-measure diagnostics reached for `localStorage`
in shared renderer code. They now read the same flag from the already-bound
storage host, with tests for enabled, disabled, and unbound hosts. The browser's
existing diagnostic console hook remains available.

That cleanup exposes ordinary compiler lowering restrictions in the larger
scene graph, including heterogeneous records, map views, and union conversion.
It does not make the scene compile yet. Keeping the native layout proof separate
from those remaining restrictions gives the next step a concrete boundary to
work from instead of another claim based on a shrinking diagnostic count.
