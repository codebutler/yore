# Platform layering — an opaque handle is a REAL TYPE, never `unknown`

Epic #627's architecture is three layers with one dependency direction:

```
sdk/platform/   the ONLY code that names a lib-dom type
      ↑
sdk/gui/        the widget toolkit
      ↑
programs        js/, js/apps/** — never touch the DOM
```

"Programs never touch the DOM" is the goal. This file is about the four rules
that decide whether a given seam actually achieves it, because it is entirely
possible to satisfy every gate in the repo and still not have abstracted
anything. That is what happened, at scale, and these rules are the correction.

They cut across `.claude/rules/gui-apps.md` (the `.hostEl()` driver seam),
`wine.md` / `executor.md` (emulator host bridges), and `sdl-emscripten.md`
(engine canvases), so they are stated once, here.

---

## 1. An opaque handle is a REAL TYPE, never `unknown`

Express it as a **branded (nominal) type** or a **class**. A program may hold
one and hand it back; it may not inspect it, and it may not construct one —
though only the first two of those three are the type system's doing. Be precise
about which mechanism carries which claim, because the first version of this
file was not:

| what is blocked | by what |
|---|---|
| **inspection** (`h.tagName`) | the brand — a compile error in every tsconfig |
| **literal forgery** (`{ [BRAND]: true }`, `{}`, a string) | the brand — the key is a `declare`d-never-defined `unique symbol`, so no program can name it |
| **minting** (calling `asHostEl` on your own element) | **a gate**, `scripts/check-host-mint.mjs` — NOT the type system |
| **a deliberate `el as unknown as HostEl` cast** | nothing mechanical. Banned by this rule; caught in review |

The minting row is the one that was overclaimed. ES modules have no
module-private exports: `asHostEl` is exported from the same file as `createEl`,
and program code already imports `createEl` (every DOM driver does), so
`asHostEl(createEl("div"))` type-checked from a program with no cast at all —
verified by probe. The gate closes it by allowing that import only from
`sdk/gui/**` (the toolkit legitimately owns the elements it renders and is the
layer that hands handles OUT) and `sdk/platform/**` (which declares the brand).
Re-exporting the name from anywhere else fails the gate too, since that would
launder the mint into an allowed-looking module.

The cast row cannot be closed mechanically — TypeScript has no way to forbid
`as unknown as`. It stays a rule, and it is at least loud at the call site in a
way an innocent-looking `asHostEl(...)` call is not. Do not describe it as
impossible anywhere.

```ts
// sdk/platform/dom.ts — the branded form
declare const HOST_EL_BRAND: unique symbol;     // declared, never defined
export interface HostEl { readonly [HOST_EL_BRAND]: true }

export function asHostEl(el: El): HostEl {      // the ONLY mint (import gated)
  return el.raw as unknown as HostEl;
}
function hostNode(h: HostEl): El {              // the ONLY unwrap
  return new El(h as unknown as HTMLElement);
}
```

The brand exists only at compile time — the runtime value is the element
itself, so this costs nothing and changes no behavior. What it buys:

| | element typed `unknown` | **branded nominal type** | class + interning |
|---|---|---|---|
| program forges one *literally* (`{}`, a `<div>`, a string) | permitted | **compile error** | compile error |
| program reads `h.tagName` | permitted | **compile error** | compile error |
| program calls the mint on its own element | permitted | gate-blocked (not a type check) | gate-blocked |
| program writes `x as unknown as H` | permitted | permitted (rule-banned) | permitted (rule-banned) |
| discoverable (IDE, jump-to-def, doc comment) | no | **yes** | yes |
| typed per-handle state | no | **yes** | yes |
| runtime `instanceof` narrowing | no | no | yes |
| identity/interning enforceable | no | no | yes |

Pick the **class** when you need the last two rows — `WindowHandle` does, because
five identity-keyed collections depend on one handle per window and its coercion
helpers narrow with `instanceof`. Pick the **brand** otherwise: it is lighter, it
needs no wrapper allocation, and the value stays exactly what the receiver
already expects. `El`, `CanvasEl`, `WindowHandle`, and `HostEl` are the models.

Do **not** reach for a hand-declared structural interface as a substitute
(`interface ImgSrcEl { src: string }`). That is not a handle — it is a DOM type
with the name filed off. It passes the no-DOM gate (nothing lib-dom is named)
while the program drives the element directly, which is the exact thing the
gate exists to prevent. Chirp's view carried two of these; the `HostEl`
conversion turned both into compile errors, and the honest fix was toolkit
seams (`Img.bindAttr("src", …)`, `Img.onLoad`/`onError`).

## 2. Programs receive handles from the factory that creates the thing

The handle is produced **where the thing is produced**, and flows outward from
there. No coercion at use sites.

- `Widget.hostEl(fn: (el: HostEl) => void)` — the widget owns the element, so
  the widget mints the handle.
- `mountWindow` should hand back a `WindowHandle`, so no caller ever needs
  `windowHandle(someElement)`.

A helper that accepts **"a handle OR the raw element"** is a **transitional
coercion**. It is debt, it gets a named owner and a deletion wave, and it is
ledgered exactly like a `tsconfig.drivers.json` entry or a `check-gui-dom`
allowlist line — never treated as the design. See §4.

## 3. A layering gate is NEVER satisfied by weakening a signature

This is the rule that was actually violated, and it is the subtle one.

`scripts/check-platform-imports.mjs` forbids `sdk/platform/**` from importing
`js/**`. Its own header names the two legitimate ways out: **hoist the shared
leaf down into `sdk/`**, or **invert it behind a platform-declared interface the
program supplies**. There is a third move that also turns the gate green and is
always wrong:

> **delete the type and write `unknown`.**

The gate goes green. The dependency is gone. So is the contract. If platform
cannot name a type it needs, **the type belongs in platform** — declared there,
imported downward by programs. Duplicating a bare constant is an acceptable
lesser evil when the alternative is an inverted dependency (`sdk/platform/`'s
three private copies of the `.yore-window` class literal, each with a comment
saying so). Erasing a *type* is not the same trade: a duplicated literal still
constrains nothing, but an erased type stops constraining everything.

### Worked example — `windowHandle(win: unknown)`

`sdk/platform/window.ts` cannot import `js/window-manager/window-el.ts`'s
`WindowEl` (the gate forbids it), so the parameter became `unknown`:

```ts
export function windowHandle(win: unknown): WindowHandle {
  if (win instanceof WindowHandle) return win;             // guard 1
  if (win === null || typeof win !== "object") {           // guard 2
    throw new Error(`windowHandle: expected a window element, got …`);
  }
  return WindowHandle._mint(win as HTMLElement);
}
```

Read the two guards: **both exist only because the parameter is `unknown`.**

- Guard 1 catches "a caller passed a `WindowHandle` where an element was
  expected." Its own doc comment records the cost: it "matched nothing in the
  element-keyed WeakMap … minted a SECOND handle whose element was a
  `WindowHandle` — nothing failed at that point; it exploded the first time some
  method touched `classList`/`dataset`." A typed parameter makes that a
  compile-time non-event.
- Guard 2 exists so a wrong argument throws here rather than as a `WeakMap`
  "Invalid value used as weak map key" from platform internals.

So the untyped signature manufactured a bug class, then paid for two runtime
guards and a paragraph of documentation to survive it. Meanwhile the design
document's rejected-alternative section rejects the status quo *because* "a
program can pass a `<div>`" — which this signature permits exactly. The doc and
the code contradict each other, and the doc is right.

**The fix, in order:**

1. `mountWindow` returns a `WindowHandle`; `El.closestWindow()` already does.
   Program code holds handles, so the coercion has no callers left.
2. `windowHandle` narrows to `(h: WindowHandle) => WindowHandle` — an identity
   function — and is deleted. `windowAt(v: unknown)` **keeps** its signature:
   resolving an arbitrary hit-test / DOM-event target is a genuinely-unknown
   input, which is a different contract from "re-derive the handle for a window
   I already hold."
3. If a window type is still needed inside platform before step 1 lands,
   **declare it in platform** and have `js/` import it downward. Do not push the
   `unknown` further out.

Measured baseline for that burn-down (this branch, `main` at `ddf3747`):

```sh
grep -rn "windowHandle(" js sdk --include=*.ts \
  | grep -v "\.test\.ts" | grep -v "^sdk/platform/" \
  | grep -vE "^\S+:[0-9]+: *(\*|//)" | wc -l          # → 96
```

96 program-layer call sites — 26 in `js/window-manager/dialog-host.ts`, 16 in
`js/window-actions.ts`, 13 in `js/window-manager/index.ts`, 11 each in
`sdk/gui/window-surface.ts` and `js/apps/stickies/stickies-window.ts`, **9 in
`js/app-mount.ts`** (which coerces nine times purely because it holds
`WindowEl extends HTMLElement` instead of a handle). The wave plan in
`docs/superpowers/specs/2026-08-12-627-window-mechanics-policy-split.md` holds
that count flat through W3–W5 and deletes the overload in W6.

## 4. `unknown` at a seam is debt with a burn-down, not a design

Every `unknown` parameter on an exported `sdk/platform/**` function is a hole
in the abstraction. Some are legitimate (a genuinely-untyped JSON payload, a bus
message, `windowAt`'s arbitrary target). Most are not: they are element handles
with the type removed.

The posture is the epic's existing one for `tsconfig.drivers.json`: an
enumerated list that only ever shrinks, with each entry justified in a comment.
Two properties make the conversion cheap and safe:

- **A converted producer feeds an unconverted consumer for free.** `HostEl` is
  assignable to `unknown`, so a typed `.hostEl()` handout still satisfies every
  `host*(hostEl: unknown)` seam that has not been converted yet.
- **The reverse is a compile error.** `unknown` is not assignable to `HostEl`.
  So the frontier can only advance — there is no flag day, and no way to
  silently regress a converted seam.

Convert a seam **with a real caller**, in the same change (this project's
standing "bake the primitive in with its first consumer" rule). Do not land a
branded type with nothing using it.

### Measurements (this branch; `main` at `ddf3747` in parentheses)

| Metric | Count | How |
|---|---|---|
| Exported `sdk/platform/**` functions with ≥1 `unknown` param | **27** (30) | TS-AST scan of exported `FunctionDeclaration`s under `sdk/platform`, excluding `*.test.ts` |
| `unknown` params among those | **30** (33) | same scan |
| DOM-handle-shaped `unknown` params, `js/` + `sdk/` | **177** (193) | `grep -rnoE "\b(hostEl\|host\|el\|win\|node\|canvas\|root\|anchor\|parent\|target\|frame\|element)\??: unknown\b" js sdk --include=*.ts \| grep -v "\.test\.ts" \| wc -l` |
| All `unknown` params, `js/` + `sdk/` (incl. legitimate ones) | **528** (544) | TS-AST scan of every function/method/function-type |
| `.hostEl()` call sites | **225** | `grep -rn "\.hostEl(" js sdk --include=*.ts \| wc -l` |
| Program-layer `windowHandle()` call sites | **96** | the grep in §3 |

The first row is the one that matters, because it counts *seams* rather than
uses: 30 functions on `main` is 30 places a program hands platform something
platform cannot check.

### Proposed gate — NOT BUILT

A `scripts/check-platform-unknown.mjs`, wired into `bun run typecheck` beside
the other gates, congruent with how `tsconfig.drivers.json` works today:

- **Checks:** parse every `sdk/platform/**/*.ts` (excluding `*.test.ts`) with
  the TypeScript AST; for each **exported** `FunctionDeclaration`, count
  parameters whose type node is `unknown`. Fail if the set of
  `file#function#param` entries is not a subset of a checked-in ledger.
- **Ledger:** an enumerated list (a JSON file, or a header block in the script
  the way the DOM ratchets do it), one line per entry with a one-line
  justification and its owning wave. Entries are removed as seams convert;
  adding one requires editing the ledger, which is the review moment.
- **Seed count: 30** entries across 27 functions, measured above. Both numbers
  must be re-measured when the gate is actually written — they will have moved.
- **Deliberately NOT checked (v1):** methods and function-type parameters;
  `js/` driver seams. Exported platform functions are the layer boundary and
  the smallest honest starting scope. A second ratchet over the 177
  DOM-handle-shaped program-layer `unknown`s is a later, larger conversation.

**This gate does not exist.** Nothing enforces the ledger today; the burn-down
is currently carried by review and by the two spec documents. Say so plainly
rather than citing it as if it ran.

## Where the boundary is

- **`sdk/platform/`** — names lib-dom types, mints and unwraps every handle,
  owns the two casts per handle type and nothing more.
- **`sdk/gui/`** — holds `El`s, mints `HostEl`s for the elements its widgets
  own, hands them out through `.hostEl()`.
- **Programs (`js/`, `js/apps/**`)** — hold handles. Pass them back to platform
  seams. Never read them, never forge them, never cast them, never mint them —
  the reading and the literal forging are compile errors, the minting is gate
  enforced (`scripts/check-host-mint.mjs`), and the cast is on you.
- **DOM drivers (`tsconfig.drivers.json`)** — the one program-tier exception:
  they own a region's DOM outright, and they unwrap through platform's typed
  seam (`elOfHost(host)`), not `host as HTMLElement` (which the brand rejects).
  The driver's own *exported* surface takes handles, so its DOM-free callers
  stay clean. Drivers remain a ledgered, shrinking list.
