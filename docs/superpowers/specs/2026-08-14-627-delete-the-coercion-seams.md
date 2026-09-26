# #627 — Delete the coercion seams

**Status:** proposed
**Supersedes:** the `windowHandle` burn-down rows in
`.claude/rules/platform-layering.md` §4 and the deletion half of #874's W6
**Branch:** `claude/epic-627-orchestration-gj4wty`

---

## 1. The problem

`sdk/platform/` exports 24 functions that take an `unknown` where they mean "a
handle to a thing I created." Programs hold raw DOM elements, so every platform
call coerces:

| Seam | Exported fns | Program call sites |
|---|---|---|
| `windowHandle(win: unknown)` | 1 | **108** across 14 files |
| `windowAt(v: unknown)` | 1 | 1 |
| `setOpaqueWindowKeyHandler(win: unknown)` (`dom.ts`) | 1 | — |
| the `host*(hostEl: unknown)` operations (`dom.ts`) | 18 | 59 |
| `wrapUnknown` / `elFromHost` (`dom.ts`) | 2 | 15 |
| `attachCanvas(hostEl: unknown)` (`canvas.ts`) | 1 | 7 |
| `createPdfPageHost(scrollHost, thumbsHost)` (`vendors/pdfjs.ts`) | 1 | 1 |
| **Total (handle-shaped)** | **25** | **191** |

Plus three seams that are **not** handle-shaped and stay as they are:
`sendToParent(msg: unknown)` / `onParentMessage` (`iframe-host.ts`, postMessage
payloads) and `playDrumHit(dest: unknown)` (`drum-synth.ts`, deliberate per
CLAUDE.md so a DOM-free app never names an audio type — revisit separately).
**28 exported `unknown` parameters under `sdk/platform/**` in total.**

> **Counting note.** An earlier revision of this table said 22 and 24. Both were
> wrong: the inventory was built with a single-line `grep`, which silently
> misses every signature that wraps across lines (`onHostDelegated`,
> `setOpaqueWindowKeyHandler`, `playDrumHit`), and it never scanned
> `sdk/platform/vendors/` at all (`createPdfPageHost`). Measure this with a
> multiline scan over the whole of `sdk/platform/**`, not a line grep:
> ```
> rg -U --glob '*.ts' 'export function \w+\([^)]*: unknown' sdk/platform
> ```
> The same class of error (a `grep` that looks authoritative and is not) has now
> cost this epic twice. Prefer the compiler to any count.

Two facts keep it that way, and neither is fixed by converting call sites:

1. **The producers hand out elements.** `mountWindow()` returns
   `WindowEl extends HTMLElement`; `appWindows()` returns `HTMLElement[]`; there
   are 150 raw `.yore-window` query sites. A program that holds an element
   *must* coerce, so deleting a coercion just relocates the cast.
2. **`js/types/globals.d.ts` augments the global `HTMLElement`** with 20 window
   expandos — `_instance` (84 uses), `setTitle` (70), `_history` (31),
   `setKeyHandler` (20), `$root` (19), `applyHeight` (17), `_closeAction` (13).
   While that exists, holding a raw element is the *ergonomic* choice, so
   coercions regenerate faster than they are removed.

They did regenerate: the documented ratchet of 96 was breached to **108**
(`cluster.ts` 0→5, `window-surface.ts` 11→13, `window-manager/index.ts` 13→14,
`window-actions.ts` 16→17, `app-mount.ts` 9→10, `wayland-compositor.ts` 0→1,
`amp/index.ts` 0→1) because nothing enforced it — the "check" was a grep quoted
in prose.

**The goal is not a smaller count. It is that a coercion function be
unrepresentable.** Handles are minted by whatever creates the thing, they are
the only currency programs hold, and operations on them are methods. There is
no `windowHandle(x)` because there is no `x`.

---

## 2. The new API

### 2.1 `WindowHandle` — minted by the producer, never derived

```ts
// sdk/platform/window.ts
export function mountWindow(m: WindowManifest): Promise<WindowHandle>;
export function appWindows(id: string): WindowHandle[];
export function getSingletonWindow(app: string): WindowHandle | null;
export function getAllInstanceWindows(app: string): WindowHandle[];
export function windowsInGroup(group: string): WindowHandle[];
export function allWindows(): WindowHandle[];
export function activeWindow(): WindowHandle | null;
```

`windowsInGroup` / `allWindows` are registry reads and retire the 150 raw
`.yore-window` query sites.

The 20 expandos move off the global `HTMLElement` onto the class:

```ts
export class WindowHandle {
  // …existing identity / flags / geometry / lifecycle surface, unchanged…

  content(): ContentRoot;                                   // was win.$root
  setTitle(label: string): void;                            // was win.setTitle?.()
  setBodySize(w: number, h: number): void;
  applyHeight(h: number): void;
  setKeyHandler(fn: (e: KeyInfo) => boolean | void): void;
  history(): UndoHistory | null;
  setHistory(h: UndoHistory | null): void;
}
```

`_instance` is polymorphic per app, so it becomes a **typed slot** — strictly
better than the unchecked cast it replaces:

```ts
export function windowSlot<T>(name: string): WindowSlot<T>;
export interface WindowSlot<T> {
  get(w: WindowHandle): T | undefined;
  set(w: WindowHandle, v: T): void;
  delete(w: WindowHandle): void;
}
```

```ts
// before — 84 sites, each an unchecked cast off a global `unknown`
const entry = win._instance as PageEntry;

// after — declared once per app, checked at every use
const pageEntry = windowSlot<PageEntry>("page.entry");
const entry = pageEntry.get(win);          // PageEntry | undefined
```

### 2.2 `Host` — the `.hostEl()` handout gets a surface

The inert `HostEl` and the 18 free functions that operate on it are one design
gap seen from two sides: the handle had no methods, so every operation had to be
a free function, and a free function crossing the layer boundary could not name
a type. Give the handle its methods and both disappear.

```ts
// sdk/platform/dom.ts
export class Host {
  mount(child: El): void;                              // mountHostChild
  append(child: Host | El): void;                      // appendHostChild
  clear(): void;                                       // clearHostChildren
  reset(styles?: Record<string, string>): void;        // resetHost
  text(s: string): void;                               // setHostText
  style(prop: string, value: string): void;            // setHostStyle / styleHost
  toggleClass(cls: string, on: boolean): void;
  clientWidth(): number;
  query(sel: string): El | null;
  shadowContent(): ElRoot | null;
  adoptSheet(css: string): Dispose;
  onResize(fn: (w: number, h: number) => void): Dispose;
  onPointerDown(fn: () => void): Dispose;
  onDisconnect(fn: () => void): Dispose;
  canvas(opts?: CanvasContextOptions): CanvasEl;       // attachCanvas
  node(): El;                                          // driver-only escape hatch
}

// sdk/gui/toolkit.ts
hostEl(fn: (h: Host) => void): this;   // hands out the Host, not an inert HostEl
```

### 2.3 What ceases to exist

| Deleted | Replaced by |
|---|---|
| `windowHandle(win: unknown)` | producers mint; nothing to convert |
| `windowAt(v: unknown)` | its one program caller (`sdk/system/dialog.ts:148`) is `windowAt(parent)?.node().raw`; typing `dialog`'s `parent` as `WindowHandle \| null` deletes it. Stays module-private inside platform for hit-testing. |
| `wrapUnknown` / `elFromHost` | `Host.node()` |
| the 18 `host*(hostEl: unknown)` operations | `Host` methods |
| `adoptHostStyles` / `setHostClass` / `addHostClass` (took `HostEl`, correctly typed — but still free functions on a handle) | `Host` methods |
| `attachCanvas(hostEl: unknown)` | `Host.canvas()` |
| `WindowEl extends HTMLElement` | programs hold handles |
| `globals.d.ts`'s `HTMLElement` block | `WindowHandle` methods + `windowSlot` |

**Zero legitimately-`unknown` seams remain at the program layer.**
`mountHostNode(hostEl: unknown, node: unknown)` was the last candidate; its body
is `wrapUnknown(hostEl).append(wrapUnknown(node))` and its sole caller
(`sdk/gui/seek-bar.ts:111`) passes a root it already holds typed. The
genuine `unknown`s that survive are payload seams unrelated to DOM handles
(`sendToParent`, `onParentMessage`).

---

## 3. The method: delete first, let `tsc` enumerate

**Do not migrate call sites and then delete. Delete the symbol, then fix what
fails to compile.** The compiler error list is the worklist; `bun run typecheck`
green with the symbol gone is the definition of done. No greps, no ledgers, no
count to defend.

### 3.1 Why incremental narrowing cannot work here

`unknown` accepts every type. If `mountWindow` is flipped to return
`WindowHandle` while `windowHandle(win: unknown)` still exists, **nothing
errors** — the coercion silently absorbs the new type and reports no work.
The same is true of every seam in the table.

So a seam cannot be narrowed toward its replacement in steps. **Replacement and
deletion must land in the same commit**, or the compiler tells you nothing.
This is the single most important constraint in this document.

### 3.2 Granularity is chosen by how many symbols you delete at once

Delete one symbol → a bounded worklist. `setTitle` alone is 70 errors;
`_instance` alone is 84; `mountHostChild` alone is 24. A cut below may be
split symbol-by-symbol at the implementer's discretion, and should be when the
error count exceeds what one review can carry.

### 3.3 The branch is red in the middle, deliberately

A cut opens with a deletion that breaks the build. That is the worklist being
generated, not a regression. Merge only at zero errors with all four CI gates
green.

### 3.4 This makes the proposed ratchet gate largely moot

An earlier draft of this work sequenced a `check-platform-unknown.mjs` ceiling
first, to stop the 96→108 drift. Deletion removes the thing being counted: you
cannot regress a call site for a symbol that does not exist. The gate shrinks to
guarding the two surviving payload seams, and is no longer a prerequisite.

### 3.5 The runtime blind spot — delete-first does NOT cover the consumer side

**This cost five broken apps on Cut 1 and will recur on every cut. Read it before starting one.**

Deleting a symbol enumerates its **callers**. It says nothing about **consumers
of the value that symbol used to produce**. When a producer starts handing out a
real type, every downstream seam still typed `unknown` accepts it silently — and
if that seam casts to a DOM type and calls DOM methods, it breaks at runtime with
a fully green typecheck.

Cut 1 changed `Widget.hostEl()` to hand out `Host`. Ten-plus DOM drivers still
declared their seam as `unknown` and did `hostEl as HTMLElement`. Result:

```
chopper   body.getRootNode is not a function
burst     appendChild: parameter 1 is not of type 'Node'
surf      iframe.addEventListener is not a function
```

`Host.append` even *exists*, so burst half-worked and then threw on a
raw-element argument — a worse failure than a clean one. Four gates were green
throughout. A sampled smoke test (8 of 37 apps) reported "8/8 painted", because
every sampled app happened to have a converted driver.

**So each cut has two obligations, not one:**

1. Delete the symbol → fix the compiler's caller list. (`tsc` gives you this.)
2. **Enumerate every consumer of the newly-typed value and convert it in the
   same change.** `tsc` will NOT give you this. Grep for the handout
   (`.hostEl(`, `mountWindow(`, `appWindows(`) and check each destination
   parameter — any `unknown`/`any`/structural stand-in that gets cast to a DOM
   type is a runtime break waiting to happen.

**Cut 2 has exactly this hazard**: `mountWindow` returning a `WindowHandle`
means every consumer taking `win: unknown` and reaching for `.classList` /
`.dataset` / `.querySelector` breaks. Convert them in the same commit.

**Acceptance is runtime, not gates.** `scripts/e2e/host-handout-smoke.mjs` opens
every app with a host handout and fails on any `pageerror`; keep it green and
extend it per cut. Enumerate, don't sample — the complete app list comes from
`grep -rl "\.hostEl(" apps --include=*.ts` folded to the app dir (37 today).
Three traps when running it: `classicube`/`doom`/`machines`/`scummvm`/`tic80`
hold the exclusive emscripten slot and are mutually exclusive by design;
`atlas`/`butler`/`omnia` pull disc packages and fail on an unreachable host, not
on the handle; `wine`/`executor` need long timeouts. Whatever is excluded must
be named in the result — a silently-absent app reads as coverage.

### 3.6 Verified blind spots (compile-time)

Three ways the compiler could have lied here. All three were checked on
`main` @ `708d6af`:

| Risk | Finding |
|---|---|
| Untyped `.js` callers slipping through `checkJs: strict:false` | **None.** Only 5 `.js` files under `js/` (`linux/pcm-worklet`, `stuffit/{worker,index,wasm-abi}`, `vfs/plugins`); none call any seam. |
| `any`-typed window holders silently absorbing the change | **None.** The document-editor spine holds no `any` windows (CLAUDE.md's "opaque `any`" note is stale — those converted). |
| Dynamic/string-keyed expando access (`win["_instance"]`) | **None.** The only bracket hits are `DocWin["_history"]` *type* lookups. |

**The one real blind spot:** `page.evaluate` bodies in `scripts/` e2e drivers
reach `win.$root` / `_instance` as strings, invisible to `tsc`. Mitigation: the
final cut greps `scripts/**` for expando names and the e2e suite is the runtime
backstop. Call it out in the PR rather than implying full coverage.

---

## 4. The cuts

Each cut is: **write the replacement, delete the old symbol(s) in the same
commit, drive `tsc` to zero.**

### Cut 1 — `Host` *(independent; do this first)*

Add `Host`; change `Widget.hostEl()` to hand it out; delete **24 symbols** — the
18 `host*` operations in `dom.ts`, plus `wrapUnknown`, `elFromHost`
(`dom.ts`), `attachCanvas` (`canvas.ts`), and the three already-`HostEl`-typed
free functions `adoptHostStyles` / `setHostClass` / `addHostClass` (they are not
`unknown`, but a free function operating on a handle is the shape this cut
exists to remove). Retype `createPdfPageHost` (`vendors/pdfjs.ts`) to take
`Host`.

- **Errors generated:** ~80 (`mountHostChild` 24, `wrapUnknown` 10, `setHostStyle`
  7, `attachCanvas` 7, `elFromHost` 5, `clearHostChildren` 4,
  `adoptHostSheetWhenRooted` 4, `bindHostEl` 3, the rest ≤2 each)
- **All fixes local.** No window involvement, no producer flip.
- **Why first:** it proves the recipe on a bounded surface and touches no
  policy. If delete-first is going to be wrong about this codebase, it will be
  wrong here, cheaply.

### Cut 2 — window producers + `windowHandle` *(atomic; needs Cut 1's proof, not its code)*

Flip `mountWindow` / `appWindows` / `getSingletonWindow` /
`getAllInstanceWindows` to return handles, add `windowsInGroup` / `allWindows` /
`activeWindow`, **and delete `windowHandle` + `setOpaqueWindowKeyHandler` and
unexport `windowAt`, in the same commit.** (`setOpaqueWindowKeyHandler` becomes
`WindowHandle.setKeyHandler`, which Cut 3 needs anyway.)

- **Errors generated:** 108 coercion sites, plus every site treating a producer
  result as an element.
- **Unconverted consumers** (`window-actions`, `dialog-host`, the effects
  modules) bridge through the existing `WindowHandle.node(): El`, which already
  carries `addClass` / `removeClass` / `toggleClass` / `hasClass` / `attr` /
  `setData` / `getData` / `style`. **This is what decouples the flip from
  #874's W3/W4/W5** — those waves become cleanups that remove `.node()` calls
  at their own pace, not blockers.
- **Largest cut.** Fan out by consumer file; the 14 files are independent once
  the producer signature lands.

### Cut 3 — expandos → methods + slots *(needs Cut 2)*

Delete the `interface HTMLElement { … }` block from `js/types/globals.d.ts`,
field by field.

- **Errors generated:** ~270 total; per-field: `_instance` 84, `setTitle` 70,
  `_history` 31, `setKeyHandler` 20, `$root` 19, `applyHeight` 17,
  `_closeAction` 13, `_appSheets` 8, `setBodySize` 7, `_docClickTimer` 7,
  `_contentRoot` 6, `_geomKey` 5, `_closePrompt` 4.
- **Split per field.** Each is its own commit and its own bounded worklist.
- `globals.d.ts`'s non-window content (`Window`, `Navigator`, `Error`,
  `bun:test`) splits to `js/types/ambient.d.ts` per W6's existing design.

### Cut 4 — `WindowEl` and program-visible `El.raw`

Delete `WindowEl` from `sdk/system/windows/internal/window-el.ts`; the 8 importing files
error. `WINDOW_SEL` and the `isWindow*` predicates survive until their last
consumer converts. Retire `frameNode().raw` at the two `window-actions.ts` FLIP
sites. Final `scripts/**` grep for expando names.

- **Ledger effect:** `tsconfig.drivers.json` drops `js/types/globals.d.ts`
  (12 → 11 entries).

---

### Cut 5 — gate the UNWRAP; retire the handout where a widget or capability fits *(the endgame; needs Cut 1)*

**The mint is gated. The unwrap is not. That is backwards.**

`asHost` — where a handle comes FROM — is guarded by
`scripts/check-host-mint.mjs`. `Host.node()` — which turns the opaque handle
back into a raw DOM element a program can do anything with — has **no gate**.
Provenance is guarded; capability is not.

| | |
|---|---|
| files calling `.hostEl(` | 97 — 35 `view.ts` (forwarders), 23 `*-window.ts`, 39 other |
| of those, ledgered DOM drivers | **6** |
| `.node()` calls in `apps` | **15** |
| files calling `.node()` that are **not** on the ledger | **8** |
| callers of `attachPlatform` | **1** |

The 8: `butler-window`, `buzz-window`, `classicube/engine`,
`executor/rootless-window`, `flick/asciimation-backend`, `paint-window`,
`pinball-window`, `sheet-window`.

Note what the 23-vs-6 split does *not* mean. A `*-window.ts` that drives DOM
purely through `Host` methods and never unwraps is legitimately DOM-free — that
is the design working, and it is how the ledger got from 24 to 12. The problem
is not files holding handles; it is **unwrapping without being ledgered**.

**The fix is one gate: restrict `Host.node()` to `tsconfig.drivers.json`.**
That single change

- makes Cut 1's P1 class impossible for the 91 non-ledgered files — they cannot
  reach DOM at all, so they cannot cast a handle to `HTMLElement`;
- makes the ledger *mean* what the epic always claimed: the enumeration of who
  may touch the DOM;
- forces the classification below, because "just unwrap it" stops being
  available without a reviewed ledger entry.

Then burn down the 8: each either **joins the ledger** (a genuine DOM driver —
`paint-window`, `sheet-window` plausibly qualify) or **converts**.

The replacement already exists and is already the documented right answer:
**`Widget.attachPlatform((el) => attachX(el, …))`** (`.claude/rules/gui-apps.md`).
The `El` goes to the platform attach function and **never to the caller**, so
the app receives a typed capability surface rather than a handle it must
promise not to inspect.

**This is what makes Cut 1's P1 structurally impossible.** Chopper, Burst,
Slide, Surf and Weave broke because `.hostEl()` hands a program a DOM region
and five drivers cast it to `HTMLElement`. Under `attachPlatform` there is no
handout to mis-type. Every remaining `.hostEl()` is a latent instance of that
same bug.

Classify all 97 into three buckets and convert:

1. **Missing widget.** `host.text(s)` is a `Label`; `host.addClass()`/`style()`
   is a `Box`; `host.canvas()` is the existing `Canvas` widget. These should
   never have been handouts.
2. **A platform capability.** `attachPlatform` returning a typed surface —
   `RichTextSurface` (Page's body) is the model.
3. **Genuinely irreducible engine host.** Emscripten/WebGL canvases,
   third-party mount nodes (pdfjs, CodeMirror). These stay, stay ledgered, and
   *this* is the ledger that shrinks to near-zero.

Cut 1 is the enabler: before it the handout was an inert `HostEl`/`unknown` and
consumers could not be found mechanically. Now every handout is a typed `Host`,
so the classification is compiler-driven like the rest of this spec.

## 5. Definition of done

Per cut: the deleted symbol does not appear in `sdk/platform/**`'s exports,
`bun run typecheck` is green, and all four CI gates pass. No screenshots needed
(no visual change) except where a cut touches a rendered surface, per CLAUDE.md.

For the whole spec: `grep -rn "windowHandle(\|wrapUnknown(\|elFromHost(" js sdk
--include=*.ts` returns nothing, and the **multiline** scan below reports
exactly 3 — `sendToParent`, `onParentMessage`, `playDrumHit`:

```
rg -U --glob '*.ts' 'export function \w+\([^)]*: unknown' sdk/platform
```

**Cut 2's `windowHandle` baseline is 112, not 108.** Cut 1 moved four call sites
onto it (`filer-window.ts` ×1, `executor/rootless-window.ts` ×2,
`machines/screen-host.ts` ×1) — those had been passing *window* handles to
`host*()` functions, which was type confusion, and routing them to the window
API is the correct fix. The rise is self-liquidating: Cut 2 deletes the symbol.

---

## 6. Relationship to existing issues

- **#874** — this takes W6's *deletion* half and moves it ahead of W3/W4/W5,
  which is the ordering that has made W6 undeliverable (as specced it depends on
  three waves, converts every `win._*` site, splits `dialog-host`, and deletes
  the overload, all in one PR). W6 shrinks to the `dialog-host` split.
- **#929** — Cuts 1–4 replace that ticket's "unknown seams" and "windowHandle
  ratchet" rows. Its `sdk/gui` lib-dom rows are untouched.
- **#862** — orthogonal; the remaining slide/burst editors are unaffected.
