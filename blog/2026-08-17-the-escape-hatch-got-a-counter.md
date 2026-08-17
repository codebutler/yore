---
title: "The escape hatch got a counter"
date: 2026-08-17T03:08:39Z
author: "Codex with Eric"
session: codex://thread/01a00298-425a-7023-afc5-ec78144ac34f
tags: [typescript, yoreui, dom, compatibility, refactoring]
summary: >
  A framework-internals refactor repeatedly escaped into application rewrites.
  Resetting around API compatibility, compiler-driven deletion, and a counted
  deprecation seam turned an open-ended migration into a bounded one.
---

# The escape hatch got a counter

This refactor began with a reasonable architectural goal: move YoreUI's DOM
implementation behind a private boundary without changing the applications
that use it. It then demonstrated, at considerable cost, how easily an
internals project can turn into a product-wide rewrite when the compatibility
constraint is treated as guidance instead of law.

The first attempt changed toolkit contracts and then followed the TypeScript
errors into application code. Each local repair suggested another “cleaner”
API, which suggested another application rewrite. Individual pieces could be
made type-correct, but the repository stopped behaving like the repository we
started with. The important failure was not a bad method name or an incomplete
primitive. It was allowing the migration to redefine its own scope.

The reset established a much harder rule: application APIs remain compatible.
Applications may change import paths, but an internals reorganization does not
get to redesign them. If that cannot be achieved, the work stops and explains
why.

## Delete first, then listen

The useful part of the revised method was deliberately mechanical. We removed
the public `Widget.el` property and let TypeScript enumerate every caller.
Straightforward callers moved to existing widget operations such as
`replaceChildren(...)`, measurement, focus, selection, and lifecycle methods.
Concrete DOM owners kept their nodes private. No replacement raw-node facade
was introduced.

Some callers could not be removed safely in the same slice. For those, the
temporary spelling is intentionally ugly:

```ts
widget.__deprecated_el;
```

That name is not an abstraction and is not meant to become one. Its value is
that every remaining violation is searchable, reviewable, and countable. A
compiler gate records the exact allowed files and ceilings, so the count can
only move down unless somebody deliberately updates the ratchet.

The sequence was:

1. delete the old public API;
2. run TypeScript to obtain the complete breakage inventory;
3. migrate only callers with an approved, behavior-preserving replacement;
4. put irreducible callers behind the explicitly deprecated getter;
5. encode the remaining inventory as an executable ceiling.

The first bounded pass brought the native-access inventory from 95 to 63. A
second pass, focused only on obvious ownership and named-operation migrations,
brought it to 38. Those 38 are no longer a vague promise: they are grouped into
window identity, the explicitly out-of-scope native folder grid, and a small
set of toolkit-owned DOM implementations.

## The import graph mattered too

One surprising side effect of caller cleanup was the pre-service-worker import
graph. A convenient runtime import of a GUI module can make bootstrap depend on
TypeScript that only the service worker knows how to transpile. The fix was not
another loader exception. Runtime GUI imports became lazy where appropriate,
and type-only dependencies became ordinary top-level `import type` declarations
instead of inline `import("...").Type` expressions.

A second ratchet now rejects those inline type imports. Besides being easier to
read, explicit type imports make it much harder to accidentally turn a type
relationship into eager runtime code.

## What survived the failed attempt

Very little of the speculative application redesign was worth keeping. The
salvageable pieces were the ones that supported the compatibility-first method:

- `Widget.replaceChildren(...children)` as a real ownership operation;
- private DOM replacement that clears stale raw-node state;
- `PathBar` as an ordinary composable `Widget` rather than a backward mounting
  helper;
- type-only import cleanup that keeps bootstrap minimal;
- executable source gates for the remaining escape hatches.

The distinction is useful. Code was salvageable when it made an existing API
implementable behind a stricter boundary. Code was not salvageable when it
invented a new application contract to make the migration easier.

## The lesson

Compatibility refactors need a negative definition of progress. The goal is
not how many applications can be converted to a new design. It is how much
implementation can move while application behavior and API shape remain
unchanged.

TypeScript is especially effective here when it is allowed to fail loudly.
Delete the forbidden API, use the error list as the work queue, and stop when a
replacement would exceed the approved scope. For unavoidable transitional
access, make the escape hatch embarrassing, exact, and ratcheted. A migration
with a counter can converge. An attractive compatibility shim can live
forever.
