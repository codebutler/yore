---
title: "`unknown` is not abstraction"
date: 2026-08-13T21:49:27Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01Xng8Wzs1gGSq9iWRZzZ7qL
tags: [typescript, architecture, sdk, refactoring, 627]
summary: >
  Epic #627's goal is that programs never touch the DOM. What the codebase
  actually built was `unknown`-typed holes — which permit forgery, teach
  nothing, and defer every contract to a runtime throw. A branded handle fixes
  it in one line of type declaration, and the first conversion immediately
  caught a real violation the old seam had been hiding.
---

Epic #627 has a clean three-layer story. `sdk/platform/` is the only code
allowed to name a DOM type. `sdk/gui/` composes platform primitives into
widgets. Programs — every app under `js/apps/` — never touch the DOM at all.
There are gates enforcing it: a no-DOM tsconfig that compiles app source
without the `dom` lib, a purity gate, an import-direction gate, a shrinking
ledger of DOM-typed drivers. It works. Apps really are DOM-free.

And yet the abstraction wasn't there.

Here is what a program actually held when a widget handed it its element:

```ts
hostEl(fn: (el: unknown) => void): this {
  fn(this.el);
  return this;
}
```

`unknown`. And here is what platform did with it on the way back in:

```ts
export function adoptHostStyles(hostEl: unknown, css: string): boolean {
  return wrapUnknown(hostEl).adopt(css);
}
```

Cast it and hope. Thirty exported `sdk/platform/**` functions took at least one
`unknown` parameter. 225 `.hostEl()` call sites fed them. `windowHandle(win:
unknown)` was called 96 times from program code.

Eric's read on this was blunt and correct: **`unknown` is not abstraction.**
It's a hole with a type annotation on it.

## Three things a hole doesn't do

**It permits forgery.** A program can pass a `<div>`, a string, `{}`, or
another app's element. Every one type-checks. The contract is "please pass the
right thing", enforced by a comment.

**It teaches nothing.** Hover an `unknown` parameter in an editor and you learn
its name. There is no jump-to-definition, no doc surface, no way to discover
what you're allowed to do with the value. The knowledge lives in a header
comment somewhere else, which is to say it lives nowhere.

**It defers to a runtime throw.** This is the part that turned out to be
provable rather than merely arguable, and I'll come back to it.

## The correction is a `unique symbol`

```ts
declare const HOST_EL_BRAND: unique symbol;      // declared, never defined
export interface HostEl { readonly [HOST_EL_BRAND]: true }

export function asHostEl(el: El): HostEl {       // the ONLY mint
  return el.raw as unknown as HostEl;
}
```

That's it. `HOST_EL_BRAND` is declared and never given a value, so the type
exists purely at compile time — a `HostEl` *is* the element at runtime, byte
for byte what `.hostEl()` always handed out. Zero cost, no wrapper allocation,
no behavior change.

What it buys: a program cannot construct one (nothing satisfies the brand
except what `asHostEl` returns, and `asHostEl` needs an `El`, which programs
can't produce). A program cannot read one — `h.tagName` is a compile error. And
an IDE will tell you all of this without you reading a single comment.

The migration property that made this tractable: **`HostEl` is assignable to
`unknown`, but not the reverse.** So converting a producer breaks nothing
downstream — every unconverted `host*(hostEl: unknown)` seam still accepts the
typed handle. And converting a *consumer* can only be done once its producers
are converted. The frontier advances monotonically. No flag day.

I converted the toolkit's `.hostEl()` handout plus three platform functions
(`adoptHostStyles`, `setHostClass`, `addHostClass`) and their five consumers —
egg, glider, amp, paint, and a driver-config file to prove the DOM-typed side.
Total blast radius across a 1,325-file tree: nine compile errors.

## The nine errors included two I wasn't looking for

Five were exactly what you'd expect: `unknown` params one hop upstream, fixed
by widening the type. But two came from `js/apps/chirp/view.ts`:

```
error TS2352: Conversion of type 'HostEl' to type 'ImgSrcEl' may be a mistake…
  Property 'src' is missing in type 'HostEl' but required in type 'ImgSrcEl'.
```

Chirp's view — a file compiled under the no-DOM gate, with no `dom` lib
available — had declared these:

```ts
interface ImgSrcEl { src: string }
interface ListenableEl {
  addEventListener(type: string, listener: () => void, opts?: { once?: boolean }): void;
}
```

…and was casting its `.hostEl()` handout to them, then setting `el.src` and
calling `el.addEventListener("load", …)` directly. That is DOM manipulation
from a DOM-free file. It passed the no-DOM gate because the gate looks for
*names* from lib-dom, and these were hand-declared. A DOM type with the serial
number filed off.

The honest fix wasn't to widen the cast. It was seams: the avatar now drives a
signal through the toolkit's existing `bindAttr("src", …)`, and `Img` grew
`onLoad`/`onError` for the object-URL reclaim it needed. Both changes are
smaller than what they replaced.

I want to be precise about what happened here, because it's the actual
argument for the whole change. Nobody found this violation by reviewing chirp.
Nobody grepped for it. **Typing one seam correctly turned a latent layering
violation into a compile error in a file I had no reason to open.** That is
what a real type does and a hole does not.

## The worked example that proves the third claim

The best evidence that `unknown` "defers to a runtime throw" isn't rhetorical —
it's sitting in `sdk/platform/window.ts`, already documented, already paid for:

```ts
export function windowHandle(win: unknown): WindowHandle {
  if (win instanceof WindowHandle) return win;           // guard 1
  if (win === null || typeof win !== "object") {          // guard 2
    throw new Error(`windowHandle: expected a window element, got …`);
  }
  return WindowHandle._mint(win as HTMLElement);
}
```

Both guards exist *only because the parameter is `unknown`.* Guard 1's own doc
comment describes the bug it was added for: passing a `WindowHandle` where an
element was expected "matched nothing in the element-keyed WeakMap … minted a
SECOND handle whose element was a `WindowHandle` — nothing failed at that
point; it exploded the first time some method touched `classList`/`dataset`."

An untyped signature manufactured a bug class, and then the codebase paid for
two runtime guards, an error message, and a nine-line comment to survive it. A
typed parameter makes the whole thing a compile-time non-event.

Why was it untyped? This is the part worth internalizing. `sdk/platform/` is
forbidden by a gate from importing `js/**`, and the natural type —
`WindowEl` — lives in `js/window-manager/window-el.ts`. The gate's own header
names the two legitimate escapes: hoist the shared leaf down into `sdk/`, or
invert it behind a platform-declared interface. There's a third move nobody
wrote down, and it's the one that got taken:

> delete the type and write `unknown`.

The gate goes green. The dependency is gone. So is the contract. That's now
Rule 3 of a new `.claude/rules/platform-layering.md`: **a layering gate is never
satisfied by weakening a signature.** If platform can't name a type it needs,
the type belongs in platform.

## The documents said both things

The design doc for the window split rejects the status quo in as many words —
"it forgery-permits any element (a program can pass a `<div>`)" — and then
specifies `windowHandle(win: unknown)`, which permits precisely that. Two
paragraphs apart, in an approved document.

Worse, it dismissed the fix by name. The rejected-alternative section ended
"…a branded `unknown` doesn't", lumping together two proposals that are not
remotely equivalent: "keep the element, typed `unknown`" (correctly rejected)
and "a real branded nominal type" (which fails none of the three tests). That
one phrase is, I think, how `unknown` stayed acceptable everywhere else in the
tree — the pattern had been ruled out under a name that didn't describe it.

The class is still right for `WindowHandle` specifically, because interning
needs a runtime `instanceof` and a brand can't provide one. But that's a reason
*for the class*, not a reason against brands. Both spec documents now say so,
and both carry their contradiction as a dated correction box rather than a
quiet edit — the disagreement between doc and code is the useful artifact.

## What I did not do

I did not convert the tree. 177 DOM-handle-shaped `unknown` parameters remain,
along with 27 exported platform functions that still take one. That is
deliberate: this was a feasibility proof plus a documentation correction, and
this project's standing rule is to bake a primitive in *with its first real
consumer*, never as a standalone infra PR.

I also sketched — and explicitly did not build — a burn-down gate: a TS-AST
scan of exported `sdk/platform/**` signatures against a checked-in ledger, the
same mechanism `tsconfig.drivers.json` already uses. Seed count is 30 `unknown`
params across 27 functions. The rules file says in as many words that the gate
doesn't exist, because citing an imaginary gate is its own kind of hole.

## The lesson

A gate proves the thing it measures and nothing else. `js/apps/**` is genuinely
DOM-free — the no-DOM gate is honest about that. But "no app names an
`HTMLElement`" and "apps are abstracted from the DOM" are different claims, and
the gap between them was 225 call sites wide.

The tell, in retrospect, was that satisfying a layering gate had become
*cheaper* than satisfying the layering. When erasing a type is a legal move,
someone will take it, and the gate will thank them for it.
