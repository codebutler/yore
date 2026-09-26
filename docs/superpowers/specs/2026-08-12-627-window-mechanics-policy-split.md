# #627 Phase 4: window mechanics (platform) / policy (program) split

Design doc for ticket #874 — the window-system leg of epic #627 Phase 4.
Reviewed by Eric before any phase code lands (epic decision 4,
review-before-code — **numbering note:** #627 has since pinned the numbering:
decision **4** is review-before-code, and decision **7** is execution ("fleet
mega-push per layer, one PR per phase", with ledger flips in the same commit
as the port that earns them). Earlier copies of this header cited decision 7
for the review requirement; that was a citation drift, now corrected. Note
that *this* doc also has its own internal "Decision 7" (the
`check-gui-dom.mjs` allowlist), which is unrelated to the epic's.)

Measured against `main` at `4e24ac6a` (post-#871). Every line count, symbol
name, and gate observation below was re-measured for this doc; where it
disagrees with the ticket or with CLAUDE.md, the disagreement is called out
explicitly in "Corrections to the ticket and the docs".

## Decisions — approved; this plan is live

The questions this doc originally raised have been ruled on. What follows is a
**settled plan, not a menu**: an implementer should read the decisions below as
the shape to build, and treat a departure from them as a design amendment to be
raised before writing code.

**Approved by the repo owner:**

1. **The seam is a real, interned `WindowHandle` class** in
   `sdk/platform/window.ts` — **not** the existing "element typed `unknown`"
   convention (Decision 1). Two reasons, both load-bearing. Interning is a
   *correctness precondition*: five identity-keyed collections compare window
   references with `===` — `window-manager`'s `activeStack`, its `windows`
   Set, the `windowOwners` relation, the per-window observer map, and
   `gui-app`'s `instances`/`instanceValues` WeakMaps — and a non-interned
   wrapper silently breaks all five. And the `unknown` convention is a
   *transitional wart* (11 `host*(win: unknown, …)` free functions with no
   principled stopping point); the end state of this phase must not enshrine
   it.
2. **Window effects become a platform capability host** (Decision 6):
   `sdk/platform/window-effects.ts` plus `sdk/platform/compositor.ts` (the
   `js/html-canvas.ts` relocation), with `prefs.ts` and `wobbly-model.ts`
   staying in `js/`. ~1,732 lines of WebGL with **no policy in them** — the
   programs keep deciding *whether* and *what target*.
3. **A new gate, `scripts/check-window-policy-dom.mjs`** — not a widening of
   `check-app-nodom.mjs`'s `^apps/` filter (Decision 7). The reason is the
   important half and belongs up front: **there is no DOM gate on shared `js/`
   at all today.** Without a new ratchet, this phase's central claim — "the
   policy half is DOM-free" — is unverifiable on merge day and unenforceable
   afterwards. The new gate is additive (it cannot break the existing one) and
   #878 folds it into the repo-wide gate later.
4. **Six PRs, staged as W1–W6**, in the order given under "Staged execution
   plan", including its ordering constraints. **W2 and W6 must not be batched
   together**: inverting `window-surface.ts` and converting every `win._*`
   expando across every document editor are different risk profiles with
   different reviewers.

**Decided by the author, not separately ruled on — flag at implementation if
either bites:**

5. The **keyboard-help overlay** and the **taskbar desktop-buzz widget** split
   out of `window-shortcuts.ts` / `virtual-desktops.ts` and are handed to
   **#876 still DOM-touching**, rather than being ported inside this phase.
   That leaves two visibly unfinished files at the end of the leg; it is
   recorded as an honest gap in the risks section, not hidden.
6. **`window-actions`'s public signatures become strict `WindowHandle`**, with
   `El.closestWindow()` as the single resolution point, rather than keeping
   today's `handle | descendant-El` union. Cleaner, but it touches ~40 app call
   sites; if that conversion turns out to dominate W5, say so rather than
   quietly reintroducing the union.

## Why this leg is the hinge

Three other tickets are waiting on it, for one reason each:

- **#877 item 3** — `js/types/globals.d.ts` cannot leave the drivers ledger
  because its `interface HTMLElement` augmentation *is* the window-manager ↔
  program handoff. Nothing else can delete it.
- **#876** (shell programs) — the taskbar, desktop, and start menu are the
  main consumers of window elements. They can't become DOM-free toolkit
  programs while the thing they consume is an `HTMLElement`.
- **#878** (Phase 6) — decision 6 says the ledger reaches literally zero and
  the gate allowlist mechanisms are deleted. `sdk/gui/window-surface.ts`'s
  allowlist entry in `check-gui-dom.mjs` is the largest one left.

## Current inventory (measured, not inherited)

The ticket's eleven line counts are **exactly right** (5,294 total). What it
omits is what makes the leg big: the toolkit-side frame the split has to
invert against, and the compositor every effect and every geometry read sits
on. Real footprint is ~9,900 lines across 23 files.

| File | lines | `document.` | `querySelector` | `classList` | `dataset` | `.style` | DOM type names | `new *Observer` |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| **In the ticket** | | | | | | | | |
| `sdk/system/windows.ts` | 964 | 8 | 2 | 38 | 41 | 27 | 5 | 0 |
| `sdk/system/windows/internal/dialog-host.ts` | 946 | 21 | 0 | 10 | 0 | 24 | 46 | 1 |
| `sdk/system/windows/internal/index.ts` | 804 | 21 | 5 | 15 | 2 | 4 | 6 | 1 |
| `sdk/system/windows/mount.ts` | 793 | 2 | 2 | 7 | 7 | 1 | 13 | 1 |
| `sdk/system/windows/internal/cluster.ts` | 464 | 2 | 0 | 2 | 32 | 28 | 13 | 0 |
| `shell/window-shortcuts.ts` | 365 | 2 | 0 | 1 | 0 | 6 | 0 | 0 |
| `sdk/system/windows/toolkit-app.ts` | 358 | 7 | 3 | 2 | 1 | 3 | 23 | 1 |
| `js/window-frame.ts` | 245 | 1 | 0 | 1 | 0 | 15 | 17 | 0 |
| `sdk/system/desktops.ts` | 244 | 3 | 0 | 2 | 5 | 0 | 2 | 0 |
| `sdk/system/windows/internal/window-el.ts` | 88 | 0 | 0 | 4 | 2 | 0 | 8 | 0 |
| `js/windows.ts` | 23 | 1 | 0 | 1 | 1 | 0 | 1 | 0 |
| **Effects (ticket: "decide in the design doc")** | | | | | | | | |
| `js/window-effects/wobbly.ts` | 498 | 1 | 0 | 1 | 0 | 2 | 6 | 0 |
| `js/window-effects/burn.ts` | 396 | 1 | 0 | 0 | 0 | 1 | 2 | 0 |
| `js/window-effects/genie.ts` | 375 | 0 | 0 | 0 | 0 | 1 | 3 | 0 |
| `js/window-effects/cube.ts` | 287 | 1 | 0 | 0 | 0 | 3 | 4 | 0 |
| `js/window-effects/wobbly-model.ts` (+ `.test.ts`) | 266 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `js/window-effects/gl-stage.ts` | 176 | 2 | 0 | 0 | 0 | 2 | 1 | 0 |
| `sdk/system/appearance/internal/window-effects.ts` (+ `.test.ts`) | 62 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Not in the ticket, unavoidably in scope** | | | | | | | | |
| `sdk/gui/window-surface.ts` | 1,963 | 11 | 3 | 14 | 7 | 7 | 40 | 1 |
| `js/html-canvas.ts` | 1,049 | 10 | 3 | 4 | 1 | 83 | 36 | 3 |
| `sdk/system/appearance/internal/anim-speed.ts` | 79 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `sdk/system/windows/internal/window-geom-store.ts` | 54 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| `sdk/system/windows/internal/window-snap-prefs.ts` (+ `.test.ts`) | 47 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| **Total** | **9,546** | 94 | 18 | 102 | 99 | 207 | 226 | 8 |

(`js/window-frame.test.ts` already exists — 4 cases over `formatZIndex`. It is
the *only* test in the whole window layer.)

Three measurements shape everything below:

1. **207 `.style.*` writes and 102 `classList` calls.** The window system has
   no state model. `.minimized` / `.active` / `.visible` / `dataset.closed` /
   `dataset.animating` / `dataset.userClosed` are simultaneously the storage
   *and* the CSS trigger *and* the change-notification channel — which is why
   two separate `MutationObserver`s exist purely to notice a class flip
   (`sdk/system/windows/internal/index.ts:216` for the taskbar, `sdk/system/windows/toolkit-app.ts:116` for
   the toolkit's `chrome.visible`).
2. **18 `querySelector` calls for sets that the WM already owns.** `window-manager`
   holds a `Set<WindowEl>` registry and *still* runs
   `document.querySelectorAll(WINDOW_SEL…)` in eight places
   (`bringToFront`, `focusPrevious`, `activeWindowGroup`, `clampAllWindows`,
   `reapplyMaximized` ×2, `setWindowGeom`, `seedWindowSize`,
   `getWindowsInGroup`, `syncActiveAppHandler`, `ownedDescendants`, plus the
   desktop-click handler). `window-actions` and `window-shortcuts` do the
   same. None of these need the DOM at all.
3. **`sdk/gui/window-surface.ts` imports `js/` seven times** — two of them
   *statically*:
   ```
   sdk/gui/window-surface.ts:77  import { readFramePx, writeFrame } from "../../js/window-frame.ts";   // static
   sdk/gui/window-surface.ts:78  import { snapEnabled }             from "../../js/window-snap-prefs.ts"; // static
   sdk/gui/window-surface.ts:134 import("../../js/window-manager/index.ts")
   sdk/gui/window-surface.ts:158 import("../../js/window-actions.ts")
   sdk/gui/window-surface.ts:185 import("../../js/window-manager/cluster.ts")
   sdk/gui/window-surface.ts:210 import("../../js/window-effects/wobbly.ts")
   sdk/gui/window-surface.ts:1628 import("../../js/html-canvas.ts")
   ```
   The toolkit layer depends *upward* on the program layer, in the one file
   the epic's layering cares most about. Undoing that is the technical core of
   this leg.

### What "opaque handle" means today

The ticket says there is "already a precedent to extend, not reinvent:
`El.closestWindow()` returns an opaque handle". That is true only by type.
`sdk/platform/dom.ts:880`:

```ts
closestWindow(): unknown {
  const root = this.raw.getRootNode();
  return root instanceof ShadowRoot ? (root.host.closest(TK_WINDOW_SEL) ?? null) : null;
}
```

The handle **is the element**, with the type erased. That convention is
already load-bearing, and it has a measurable cost: `sdk/platform/dom.ts`
carries **11 free functions whose first parameter is literally `win: unknown`**
— `hostHasClass`, `hostGetData`, `hostSetData`, `hostRemoveData`,
`hostSetStyle`, `hostAttr`, `hostRemoveAttr`, `hostHasAttr`, `hostRemove`,
`onHostGeomChanged`, `onHostContextMenu` (`dom.ts:1812-1877`). Every one is a
one-line `wrapUnknown(win).someElMethod(...)`, and they exist for exactly one
reason: there is no typed object to hang a method on. They were added
piecemeal for the stickies driver in #807 and there is no principled stopping
point — the next driver that needs `hasAttr`-adjacent behavior adds a
twelfth.

(A further **20** functions of the same shape take `hostEl: unknown` —
`mountHostChild`, `adoptHostStyles`, `queryHostChild`, `observeHostSize`, …
Those are the `.hostEl()` **driver-host** seam, a different contract, and they
are **out of scope for this leg**. Same smell, different owner.)

That sprawl is the strongest argument for the shape proposed next.

## Decision 1 — the seam: a real, interned `WindowHandle` in `sdk/platform/window.ts`

**Decided (approved): a genuine platform class, not a branded `unknown`.**

```ts
// sdk/platform/window.ts — the ONLY module that knows a window is an element
export class WindowHandle {
  /** @internal — construct via `windowHandle()`, never directly: a second
   *  handle for the same window would break every identity-keyed collection. */
  private constructor(private readonly win: HTMLElement) {}
  static _mint(win: HTMLElement): WindowHandle { return new WindowHandle(win); }
  // …the surface below
}
```

**A `class`, not an `interface` — and the runtime guard is why.** The
coercion helpers both narrow with `instanceof`, which only a class value
supports; an interface is erased at compile time and has no runtime identity
to test against:

```ts
export function windowHandle(win: unknown): WindowHandle {
  if (win instanceof WindowHandle) return win;   // already a handle
  /* …else intern the element through the WeakMap… */
}
export function windowAt(v: unknown): WindowHandle | null {
  if (v instanceof WindowHandle) return v;
  /* …else: a window frame element, or null… */
}
```

Both need to accept "either a handle or the raw element" during the port and
resolve to the one interned handle, so the guard is load-bearing rather than
stylistic. A private constructor plus the `_mint` factory is what keeps
interning enforceable — with an interface, any object literal could claim the
type and defeat it.

> **CORRECTION (2026-08-13) — the `unknown` overload is transitional debt with a
> deletion requirement, not part of the design.**
>
> As written above and as shipped, `windowHandle(win: unknown)` accepts a raw
> element. That signature contradicts this decision's own rejected-alternative
> section three paragraphs down, which rejects the status quo *because* "a
> program can pass a `<div>`" — which `windowHandle(win: unknown)` permits
> exactly. Both cannot be true. The design is right; the signature is the wart.
>
> The end state is: **programs receive handles from the factory that creates the
> window** (`mountWindow` hands back a `WindowHandle`), so no call site coerces
> anything. `windowHandle` reduces to identity (`(h: WindowHandle) => h`) and is
> then deleted. `windowAt` keeps a genuinely-unknown-input signature only for
> its real job — resolving an arbitrary hit-test/DOM-event target — which is a
> different contract from "re-derive the handle for a window I already hold".
>
> **Burn-down baseline, measured on `main` at `ddf3747`:**
>
> ```sh
> grep -rn "windowHandle(" js sdk --include=*.ts \
>   | grep -v "\.test\.ts" | grep -v "^sdk/platform/" \
>   | grep -vE "^\S+:[0-9]+: *(\*|//)" | wc -l      # → 96
> ```
>
> 96 program-layer call sites (plus 3 inside `sdk/platform/window.ts` itself,
> 1 in `sdk/platform/dom.ts`, and 20 in `window.test.ts`). The heaviest are
> `sdk/system/windows/internal/dialog-host.ts` (26), `sdk/system/windows.ts` (16),
> `sdk/system/windows/internal/index.ts` (13), `sdk/gui/window-surface.ts` (11),
> `apps/stickies/stickies-window.ts` (11), and **`sdk/system/windows/mount.ts` (9)** —
> app-mount coerces nine times because it holds `WindowEl extends HTMLElement`
> rather than a handle, which is the shape the end state removes.
>
> **Added to the staged plan (see the wave table):**
> - **W3 / W4 / W5 add NO new `windowHandle(<element>)` call sites.** A wave may
>   delete them; it may not grow the count. The one-line grep above is the check.
> - **W6 deletes the `unknown` overload** — `windowHandle` becomes
>   `(h: WindowHandle) => WindowHandle` and then goes away, and `mountWindow`'s
>   return type becomes the handle.
>
> This posture is the same one the epic already takes toward
> `tsconfig.drivers.json` and the `check-gui-dom` allowlist: a ledgered
> transitional entry with an owner and a deletion date, never a design.

Two properties make it work as a drop-in for today's element:

- **Interned.** Platform mints exactly one `WindowHandle` per window and
  caches it (`WeakMap<HTMLElement, WindowHandle>`). So `a === b` iff same
  window; `Set<WindowHandle>`, `WeakMap<WindowHandle, T>`, and
  `array.filter(w => w !== m)` behave exactly as the element-keyed code does
  today. This is not optional — `window-manager`'s `activeStack`, `windows`
  Set, `windowOwners` WeakMap, `observers` WeakMap, and `gui-app`'s
  `instances`/`instanceValues` WeakMaps are all identity-keyed. A
  non-interned wrapper silently breaks all of them.
- **Resolvable downward, never upward.** `El.closestWindow()` returns
  `WindowHandle | null` (typed, not `unknown`). Platform APIs that need the
  element (`pickPath({parent})`, `customDialog({parent})`) take a
  `WindowHandle` and resolve it internally. Programs never see an element.

The 11 `host*(win: unknown, …)` free functions collapse into methods and are
deleted. That is a measurable, checkable outcome of this leg. (The 20
`.hostEl()` driver-host functions stay — different contract, different
ticket.)

### Why not "keep the element, typed `unknown`" — the rejected alternative

This was the cheaper option, and it is what exists today. It was considered and
**rejected**, because it fails three of the ticket's own rules:
it forgery-permits any element (a program can pass a `<div>`), it gives no
discoverable API (11 free functions and growing), and it cannot express typed
per-window state — which is precisely what keeps `globals.d.ts` alive. The
whole point of the leg is to kill that file.

> **CORRECTION (2026-08-13) — this paragraph originally ended "…; a branded
> `unknown` doesn't", which conflated two different things and cost the epic
> real ground.**
>
> "Keep the element, typed `unknown`" and "a real branded nominal type" are not
> the same proposal, and only the first one fails the three rules above:
>
> | | literal forgery | discoverable | typed per-window state |
> |---|---|---|---|
> | element typed `unknown` | permitted | no | no |
> | **branded nominal type** | **compile error** | **yes** | **yes** |
> | class + interning | compile error | yes | yes |
>
> A brand is a `unique symbol` that is declared and never defined: the type
> exists only at compile time, the runtime value is unchanged, and no value a
> program can *write* satisfies it. `El`, `CanvasEl`, and `WindowHandle`
> itself are already right on this axis; `HostEl` (`sdk/platform/dom.ts`) is the
> branded form, shipped and proven against all four tsconfigs.
>
> **Second correction (2026-08-13, same day):** the "forgery" column above is
> about *literal* forgery only, and this box originally said "no value outside
> the minting module can satisfy it" — which reads as a provenance guarantee the
> brand does not give. The minting function is an ordinary export, so a program
> could call it on an element it made (`asHostEl(createEl("div"))` type-checked,
> verified by probe). Provenance is enforced by
> `scripts/check-host-mint.mjs`, which restricts that import to `sdk/gui/**` and
> `sdk/platform/**`; a deliberate `as unknown as` cast is still possible and is
> banned by rule, not by a compiler. Overstating a mechanism is the same defect
> this box exists to correct — see `.claude/rules/platform-layering.md` §1.
>
> The class is still the right call **for `WindowHandle` specifically** — but for
> the reason stated above it (interning needs a runtime `instanceof`, and typed
> per-window state needs real members), not because brands are weak. Dismissing
> "branded `unknown`" by name is how `unknown` kept getting treated as an
> acceptable seam elsewhere in the tree. The canonical statement of the
> principle is `.claude/rules/platform-layering.md`.

### The handle's surface (mechanics only)

```ts
export type WindowId = string;
export interface Rect { left: number; top: number; width: number; height: number }
export interface WindowFlags {
  active: boolean; minimized: boolean; maximized: boolean; snapped: boolean;
  closed: boolean; visible: boolean; animating: boolean; dirty: boolean;
  attention: boolean; userClosed: boolean; detached: boolean; offDesktop: boolean;
  /** WHICH region the window is snapped to — `null` whenever `snapped` is
   *  false. A boolean `snapped` alone is NOT sufficient; see below. */
  snapRegion: SnapRegion | null;
}
export type SnapRegion =
  | "left" | "right" | "top" | "bottom"
  | "top-left" | "top-right" | "bottom-left" | "bottom-right";

declare class WindowHandle { // surface excerpt — the class declared above
  // identity (values, set at mount, never re-read from the DOM)
  readonly id: WindowId;
  readonly app: string;
  name(): string;  setName(s: string): void;
  group(): string | null;  isGroupLead(): boolean;

  // state — typed, observable, replaces the class/dataset soup
  flags(): Readonly<WindowFlags>;
  setFlags(patch: Partial<WindowFlags>): void;
  onFlagsChange(fn: (f: Readonly<WindowFlags>) => void): Dispose;

  // geometry — one API; the hosted-canvas indirection is invisible above here
  frame(): Rect;                       // authored px (was readFramePx)
  liveFrame(): Rect;                   // computed px (was readFrameComputedPx)
  screenRect(): Rect;                  // viewport box (was readFrameScreenRect)
  styleRect(): Rect;                   // authored → screen (was frameScreenRectFromStyle)
  setFrame(g: Partial<Rect> & { z?: number }): void;   // was writeFrame
  titlebarHeight(): number;
  setBodySize(w: number, h: number): void;
  applyBodyHeight(h: number): void;

  // content
  contentRoot(): ElRoot;
  appendBodyNode(node: unknown): void; // legacy raw-body escape hatch, see D4
  adoptSheets(sheets: unknown[]): void;

  // chrome
  setTitle(label: string): void;
  setLabelSuffix(s: string | null): void;
  setIconImage(url: string | null): void;
  /** In-place editing of the titlebar label — see "Title editing" below.
   *  Platform owns the contenteditable/selection/focus/key handling; the
   *  program supplies the seed text and receives a string. */
  beginTitleEdit(opts: TitleEditOpts): Dispose;

  // lifecycle
  isConnected(): boolean;
  mount(target?: unknown): void;
  remove(): void;
  onDisconnect(fn: () => void): Dispose;
  /** SIZE OBSERVATION — fires whenever the window's content box changes size,
   *  from any cause (mount, first paint, maximize, viewport reflow, a user
   *  resize drag). Observer-backed, like `onDisconnect`. This is NOT one of
   *  Decision 2's pointer-gesture callbacks and they cannot substitute for it;
   *  see the note under Decision 2. */
  onResize(fn: (size: { width: number; height: number }) => void): Dispose;

  // policy injection (platform asks, program answers)
  setDragClamp(fn: (r: Rect) => Rect): void;
  setSnapToGrid(on: boolean): void;
}
```

### `snapRegion` is state, not a boolean

An earlier draft of `WindowFlags` carried only `snapped: boolean`, and W5's
"38 `classList` + 41 `dataset` writes → `setFlags`" would then have dropped the
region identifier on the floor. It is load-bearing in three places today:
`sdk/system/windows.ts` **writes** it at `:939`, **reads it back for the
same-region toggle-off** at `:928` (`w.classList.contains("snapped") &&
w.dataset.snapRegion === region` → un-snap instead of re-tiling), and **clears**
it at `:874` and `:931`; `sdk/system/windows/internal/index.ts:666`'s `reapplyMaximized`
re-tiles from it on viewport resize (`snapRectFor(win.dataset.snapRegion || "",
wa)`). With only a boolean, re-snapping to the same edge stops toggling off and
a viewport resize stops re-tiling, while `flags().snapped` stays cheerfully
true — a silent break, not a compile error. So the region gets a typed home in
`WindowFlags` alongside `snapped`, and `snapRectFor` takes a `SnapRegion` rather
than a bare string. Invariant: `snapRegion` is non-null **iff** `snapped` is
true; `setFlags({ snapped: false })` must clear it (both are one patch).

### Title editing — `beginTitleEdit`

`setTitle()` + `onTitleDoubleClick()` cannot express document rename.
`installDocumentRename` (`sdk/system/documents.ts:642`) turns
`.yore-title-label` into a `contenteditable="plaintext-only"`, seeds it with the
dirty-marker-stripped filename, selects its contents with a `Range`, focuses it,
and then handles Enter / Escape / blur (`beginRename`, `:665`). None of that is
reachable from the approved surface, so W6 would have had exactly two options —
break document-title renaming, or let `document-window.ts` reach back into
window DOM, violating the seam this whole leg exists to build. Neither is
acceptable, so the capability is part of the surface:

```ts
export interface TitleEditOpts {
  /** Seed text, already stripped of the dirty marker by the program. */
  initial: string;
  /** Enter, or blur with a changed value. Platform has already restored the
   *  label to a non-editable state before this fires. */
  onCommit(next: string): void;
  /** Escape, or blur with an unchanged value. */
  onCancel(): void;
}
```

`beginTitleEdit` returns a `Dispose` that cancels the edit and restores the
label. **The split is deliberate**: platform owns the contenteditable attribute,
the select-all `Range`, focus, and the Enter/Escape/blur wiring — all mechanics,
and all things a DOM-free program cannot do. The program keeps every decision it
makes today: whether the path is writable (`isWritablePath`), the validation
(empty / unchanged / contains `/`), draft promotion vs. plain rename, and
re-adding the dirty marker afterwards. It also keeps the double-click gesture:
`onTitleDoubleClick` still fires, and the program calls `beginTitleEdit` from
it — platform never decides that a double-click means "rename".

**Which wave.** The signature lands in **W1** with the rest of the surface;
the implementation belongs to **W2**, which is where the titlebar DOM inverts;
**W6** converts `installDocumentRename` onto it. If W6 somehow runs before the
implementation exists, document rename is the thing that breaks — do not ship
W6 without it.

### `onResize` — size observation is not a resize gesture

`sdk/system/windows/mount.ts` centers a `startClosed` window with a `ResizeObserver`,
because such a window measures 0×0 until it first becomes visible and can only
be centered once it has a real size. Decision 2's `onResizeMove`/`onResizeEnd`
are **pointer-gesture** callbacks — they fire while a user drags the resize
handle, and never for a mount, a first paint, a maximize, or a viewport
reflow — so they cannot carry that centering. Without a size-observation
primitive, W6 either calls an API that does not exist or leaves every centered
dialog at its cascade seed position. Hence `onResize` on the handle, backed by
the platform's own observer, with the program never seeing a `ResizeObserver`.
(The file-by-file table below already routes app-mount's observer to
`handle.onResize`; this is the declaration that was missing under it.)

## Decision 2 — the typed value-event surface (epic decision 5, locked)

**No DOM event type crosses upward.** Everything the frame reports is a value.

```ts
declare class WindowHandle { // surface excerpt — the class from Decision 1
  // gestures — Rect/Point values, never PointerEvent
  onDragStart(fn: (g: { pointer: Point; frame: Rect }) => void): Dispose;
  onDragMove (fn: (g: { pointer: Point; frame: Rect; delta: Point }) => void): Dispose;
  onDragEnd  (fn: (g: { frame: Rect }) => void): Dispose;
  // NOTE: these two are POINTER GESTURES — they fire only while the user
  // drags the resize handle. For "the window changed size, from any cause"
  // use `handle.onResize` (Decision 1); it is not interchangeable with these.
  onResizeMove(fn: (g: { frame: Rect }) => void): Dispose;
  onResizeEnd (fn: (g: { frame: Rect }) => void): Dispose;
  /** end-of-gesture geometry settle — replaces the `yore-window-geom-changed`
   *  CustomEvent entirely (see Decision 5) */
  onGeomSettled(fn: (frame: Rect) => void): Dispose;

  // titlebar buttons — intents, not clicks. Platform does NOT decide what
  // "close" means; it reports that the button was pressed.
  onCloseIntent   (fn: () => void): Dispose;
  onMinimizeIntent(fn: () => void): Dispose;
  onMaximizeIntent(fn: () => void): Dispose;
  onCollapseIntent(fn: () => void): Dispose;
  onSnapMenuIntent(fn: (anchor: Rect) => void): Dispose;   // right-click maximize
  onActivateIntent(fn: () => void): Dispose;               // pointerdown in frame

  // titlebar label — app-mount today reaches into the surface's private DOM
  // (`win.querySelector("yore-titlebar > .yore-title")`) to wire the document
  // menu. That becomes two typed events.
  onTitleClick      (fn: (anchor: Rect) => void): Dispose;
  onTitleDoubleClick(fn: () => void): Dispose;

  // keyboard — KeySample, the existing platform value type
  onKey(fn: (k: KeySample) => boolean | void): Dispose;
}
```

`KeySample` / `PointerSample` / `Rect` already exist in `sdk/platform/dom.ts`
(#806) — this reuses them, it does not invent a parallel vocabulary.
`setOpaqueWindowKeyHandler` (`dom.ts:1582`), which already performs exactly
the `KeyboardEvent → KeySample` translation for toy-shell, becomes
`handle.onKey` and the free function is deleted.

**Intents, not actions, is the load-bearing inversion.** Today
`window-surface.ts` lazily imports `sdk/system/windows.ts` so its close button
can call `closeWindow()` — the toolkit calling the program. After the split
the frame emits `onCloseIntent` and the window-manager binds it. That single
change removes the largest upward dependency in the file and is what lets
`window-actions` become DOM-free at all.

## Decision 3 — where the line falls, file by file

### Moves to `sdk/platform/`

| From | To | Why |
|---|---|---|
| `js/window-frame.ts` (245) | `sdk/platform/window.ts` (geometry half of the handle) | 100% element/style/`getBoundingClientRect` manipulation plus the hosted-canvas indirection. The four subtly-different reads (`readFramePx` / `readFrameComputedPx` / `readFrameScreenRect` / `frameScreenRectFromStyle`) exist *because* callers must know about hosting; behind the handle they become `frame()/liveFrame()/screenRect()/styleRect()` and the hosting distinction stops leaking. The two `…Of(win: unknown)` shims are deleted. `formatZIndex` + its test move with the file. |
| `sdk/system/windows/internal/window-el.ts` (88) | absorbed into `sdk/platform/window.ts` — **but NOT in W1; see below** | `WINDOW_SEL` becomes platform-private; `closestWindow`/`isWindowEl` become `El.closestWindow()`/`windowAt()`; `isWindowMinimized`/`isWindowClosed` become `handle.flags()` reads. The `WindowEl` expando interface dissolves (Decision 4). |

**`window-el.ts` cannot be deleted in W1 — its importers are the whole tree.**
The file is 88 lines, which makes it look like a W1-sized bite. It is not: **30
other files import it**, most of them far outside this leg's scope, and final-
state rule 1 forbids leaving a compatibility re-export behind.

*How this was counted, because a loose grep gets it wrong:* match the import
**specifier**, not the string `window-el` —
`grep -rn 'from "[^"]*window-el\(\.ts\)\?"' js/ sdk/ --include=*.ts --include=*.js -l`
→ 30 files (31 counting `window-el.ts` itself), with no dynamic `import()` of
it anywhere. A bare `grep -l window-el` **over-counts**, because several files
only *mention* the module in a comment. **12** of the 30 import `WINDOW_SEL` by
name.

- **In this leg (fine, they convert as their wave lands):** `sdk/system/windows.ts`,
  `sdk/system/windows/internal/index.ts`, `sdk/system/windows/internal/cluster.ts`, `sdk/system/windows/mount.ts`,
  `shell/window-shortcuts.ts`, `sdk/system/desktops.ts`, `js/windows.ts`.
- **#876's territory:** `shell/desktop/index.ts`, `shell/taskbar/task-buttons.ts`,
  `shell/taskbar/show-desktop.ts`, `sdk/system/dialog.ts`, `shell/file-manager/properties-window.ts`,
  `sdk/system/awareness/internal/activity.ts`, `shell/main.ts`, `sdk/system/scripting/internal/system-events.ts`,
  `sdk/wren/app-dispatch.ts`, `js/wasm-canvas.ts`.
- **App drivers:** `apps/filer/filer-window.ts`, `apps/scribe/index.ts`,
  `apps/terminal/index.ts`, `apps/chopper/chopper-window.ts`,
  `apps/tic80/tic80-driver.ts`, and the toy games (snake, arkanoid,
  asteroids, chomp, invaders, mines, tetris, walls).

**Every importer is under `js/`; nothing in `sdk/` imports it** — and that is
deliberate, not luck. `sdk/platform/dom.ts` (`:33-38`) and
`sdk/platform/engine-host.ts` (`:37-42`) each inline the selector as a private
`const TK_WINDOW_SEL = ".yore-window"`, with a comment saying why: platform must
not depend on `js/`. `sdk/gui/window-surface.ts` mentions the module only in
comments. That posture is correct, and it makes the eventual deletion strictly
easier — platform has no edge to cut.

So **W1 creates the handle and leaves `window-el.ts` in place**; deleting it is
a later, separately-scoped step that must carry its importers — realistically
alongside or after #876, since a third of them are shell files this leg
explicitly does not touch. Recording it here because the honest version is worth
more than the tidy one: **W1's scope shrank**, and a W1 that also tried to
delete this file could not be independently type-clean, which is the property
the staging depends on.
| `js/html-canvas.ts` (1,049) | `sdk/platform/compositor.ts` | It is a wrapper around Chromium's `drawElementImage` + nested `<canvas layoutsubtree>` — by the epic's own test ("wraps a native browser capability code above the boundary cannot reproduce") this is a platform capability, not a program. It is also forced: `window-frame`, `window-actions`, `dialog-host`, and all five effects import it, so it cannot stay in `js/` once they leave. **Not in the ticket's inventory.** |
| `js/window-effects/{gl-stage,genie,cube,burn,wobbly}.ts` (1,732) | `sdk/platform/window-effects.ts` (+ a small `effects/` dir) | See Decision 6. |
| `dialog-host.ts`'s modal half (~350 of 946) | `sdk/platform/modal-host.ts` | The host div + backdrop, the refcounted `inert` registry, `collectFocusable`/`deepActiveElement`/`trapTab`, `document.fullscreenElement`/`exitFullscreen`, and the adopted `DIALOG_HOST_CSS`. The epic already names focus management as a platform primitive; this is it. |
| the desktop-click chrome guard (`window-manager/index.ts:800-804`) | `sdk/platform/window.ts`'s `onDesktopPointerDown(fn)` | "Did this pointerdown land on chrome or on bare desktop" is a hit-test — mechanics. The `CHROME_GUARD` selector string is platform-private. |

### Stays in `js/` as DOM-free policy

| File | What survives | What leaves |
|---|---|---|
| `sdk/system/windows/internal/index.ts` (804) | `Z` bands + the three z-counters; struts + `workingArea()`; `snapRectFor`; the registry `Set<WindowHandle>`; `activeStack`; the owner relation; `frontmostWindow`/`activeWindow`/`activeWindowGroup`/`focusPrevious`; the key-handler broker bridge; `clampAllWindows`/`reapplyMaximized`; the layout-subscriber list | All 12 `document.querySelectorAll(WINDOW_SEL…)` calls → registry iteration (the WM already holds the set); the per-window `MutationObserver` → `handle.onFlagsChange`; `window.addEventListener("resize")` → `platform.onWindowResize`; the desktop-click handler → `platform.onDesktopPointerDown`; `registerReflowCluster`'s back-channel → a direct import, once both sides are policy |
| `sdk/system/windows.ts` (964) | close/hide/destroy semantics; dirty-check + confirm; the three bus topics; `_closeAction` dispatch; subordinate-vs-lead; `userClosed` bookkeeping; hide timers; focus promotion; maximize/unmaximize/snap **decisions** (which rect); `_preMaxRect` (as handle-keyed state) | `animateToTarget`/`animateFromTarget` (FLIP transform writes) → the effects host; `genieMinimize`/`genieRestore`/`igniteClose`/`morphResize` → effects-host orchestration; `taskButtonFor` (see below); 38 `classList` + 41 `dataset` writes → `setFlags` |
| `sdk/system/windows/internal/cluster.ts` (464) | the whole file, essentially unchanged in shape | `queryMembers`'s `document.querySelectorAll` → registry query; `parseFloat(el.style.left)` → `handle.frame()`; `child.style.left = …` → `handle.setFrame()`; `dataset.dockTo/dockSide/dockAlign` → typed dock fields on the handle |
| `sdk/system/windows/mount.ts` (793) | the manifest type; the singleton/instanceKey cache incl. the pending-promise concurrency guard; `cacheKey`/`persistKey`; geom load/save; cascade + `center` placement; the `DEFAULT_WIDTH` warn; APPS-gated registration; the `document:` wiring; `setWindowIcon` | frame construction stays delegated (already is); `setAttribute`/`classList`/`dataset` → handle state; the raw `body:` node + `El.raw` unwrap → `handle.appendBodyNode`; `document.getElementById("content")`+`fonts-loaded` → `platform.desktopFontsReady()`; the centering `ResizeObserver` → `handle.onResize`; `win.querySelector("yore-titlebar > .yore-title")` + `addEventListener("click")` → `handle.onTitleClick` |
| `sdk/system/windows/toolkit-app.ts` (358) | `toolkitApp` / `mountToolkitInstanceWindow` / `mountToolkitWindow` / `onWindowClose`; the hooks contract; `active()` | the three copies of the `document.createElement("div").yore-mount` dance → one `handle.contentMount()`; `windowChrome`'s `MutationObserver` → `handle.onFlagsChange` driving the `visible` signal; `CbWindow` → `WindowHandle`; the `KeyboardEvent`+`isTextInput` translation → `handle.onKey`; `document.adoptedStyleSheets` push → `platform.adoptDocumentSheet`; every `as unknown as Element` / `as WindowManifest` cast deleted (final-state rule 1) |
| `sdk/system/desktops.ts` (244) | membership, ring math, the reveal hook, the Ctrl+Alt keybinding | `dataset.workspace` → handle field; cube orchestration → effects host; **the taskbar buzz widget** (`buzzEl`/`renderBuzz`, ~50 lines of `document.createElement` into `yore-taskbar .yore-desktop-buzz`) splits out to `shell/taskbar/desktop-buzz.ts` and belongs to **#876**, not here |
| `shell/window-shortcuts.ts` (365) | ~70 lines: the Cmd+H/M/`` ` `` handler over registry reads | **the ~290-line keyboard-help overlay** (its own `Surface` + `attachShadow` + `addEventListener` + `panel.el`) splits out to `js/shell/keyboard-help.ts` and belongs to **#876** |
| `sdk/system/windows/internal/dialog-host.ts` (946) | sheet placement math (`place`, the working-area clamp, `neckTarget`, `sheetBox`), the slide schedule, dismissal semantics, the parent-gone watch (→ `handle.onDisconnect`) → `sdk/system/windows/internal/sheet.ts` | the modal half → `sdk/platform/modal-host.ts`; the genie choreography → effects host; `titlebarH(winEl)`'s `querySelector("yore-titlebar")` → `handle.titlebarHeight()` |
| `js/window-effects/{prefs,wobbly-model}.ts` (328) | both stay — `wobbly-model` is spring physics with a real bun test and is genuinely DOM-free | `prefs.ts` is **not** DOM-free (see below): 3 bare `localStorage` calls → `sdk/platform/storage.ts`; the `window.yoreFx` console hook (`:57`) → the dev-hook seam |
| `js/window-{geom-store,snap-prefs}.ts`, `sdk/system/appearance/internal/anim-speed.ts` (180) | all stay as policy **files**, but none of the three is DOM-free today | `geom-store` has 2 bare `localStorage` calls (`:19`, `:27`); `snap-prefs` has 2 (`:19`, `:35`) **plus** the `window.yoreSnap` console hook (`:43`) — both route through `sdk/platform/storage.ts` + the dev-hook seam; `anim-speed.ts` has 3 `window.addEventListener` for the Shift-slowmo hotkey → `platform.onGlobalKeys` |

**The three pref modules need work before they can be enrolled in the new
gate.** The row above used to say "already DOM-free policy leaves", and that is
wrong: `sdk/system/windows/internal/window-geom-store.ts`, `sdk/system/windows/internal/window-snap-prefs.ts` and
`sdk/system/appearance/internal/window-effects.ts` each reference `localStorage` directly, and the two
*preference* modules also publish a console hook through `window`
(`window.yoreSnap` at `snap-prefs.ts:43`, `window.yoreFx` at
`window-effects/prefs.ts:57` — the documented `yoreSnap.get()` / `yoreFx.set()`
debug API). The new gate's rule is "no free DOM-global reference", so
enrolling them unchanged would fail it on day one. Both halves have a landing
place already: **`sdk/platform/storage.ts`** exists today with
`readLocalStorage`/`writeLocalStorage`, and the dev-hook seam is Decision 4
item 4's `sdk/platform/dev-hooks.ts`.

**Sequencing, and one trap.** The storage half is free — do it in the same PR
that enrolls each file (W3 for `geom-store`/`snap-prefs`, W4 for the effects
`prefs`). The dev-hook half is **not** free: today's
`setDevHook<K extends keyof Window>` (`sdk/platform/dom.ts:1884`) is typed
against the `globals.d.ts` augmentation, and `yoreFx`/`yoreSnap` are not
declared there — so it cannot accept them until that signature is widened to
`setDevHook(name: string, fn: unknown)`, which Decision 4 currently schedules
for W6. **Pull the widening forward into W1**: it is a one-line, behaviour-free
change with no dependency on the handle, and leaving it in W6 would mean either
enrolling W3/W4's files with a `window.*` write still in them (gate red) or
deferring their enrollment past W6 (ledger claims in the W3/W4 rows go stale).
W1 widens `setDevHook`; W3/W4 route their own files and enroll them; W6 still
owns creating `dev-hooks.ts` and moving the declaration list.
| `js/windows.ts` (23) | **delete the file.** Three re-exports fold into direct imports at ~5 call sites; `openWindow(minId)` becomes `restoreByMinId(id)` in `window-actions` | — |

### The one genuinely new seam: the minimize target

`window-actions.ts:80` does
`document.querySelector('yore-task-button[data-target="…"]')` — the window
layer reaching into taskbar-owned DOM, which CLAUDE.md's cross-module DOM rule
already forbids. Replace with a registered resolver:

```ts
// sdk/system/windows/internal/index.ts (policy)
export function setMinimizeTargetResolver(
  fn: (w: WindowHandle) => Rect | null,
): Dispose;
```

The taskbar registers it (`shell/taskbar/task-buttons.ts` knows its own buttons
and their rects; it also owns the `morphing` attribute the FLIP sets). This
removes the last DOM reach in `window-actions` *and* fixes a standing rule
violation. It is small enough to land in this phase and #876 consumes it.

### Extractions to pure, bun-tested modules

The window layer has **one** test file today. Four blocks are pure math wearing
a DOM costume and should come out as tested leaves in the same PRs that move
them — this is where a silent regression would otherwise hide:

| New module | From | What |
|---|---|---|
| `sdk/system/windows/internal/stacking.ts` | `window-manager/index.ts` | `shadowFallsOn` + `orderByShadowDependency` (Kahn's algorithm over shadow overlap) + `clampToViewport`. Pure over rects. |
| `sdk/system/windows/internal/dock-layout.ts` | `cluster.ts` | `placeDocked`, `markEdgeCoverage`, `columnMembersFor`, `fitColumnHeight`, `findDockTarget`, `collectDockSubtree`, `isDescendantOf`. 464 lines of untested geometry whose only visible consumer is Amp. |
| `sdk/system/windows/internal/sheet-geom.ts` | `dialog-host.ts` | `place`'s clamp, `neckTarget`, `sheetBox`. |
| `sdk/system/windows/internal/snap-geom.ts` | `window-manager/index.ts` | `snapRectFor` + `workingArea` strut folding. |

## Decision 4 — retiring `js/types/globals.d.ts`

The file is 257 lines and contains four unrelated things. Only two are the
window handoff.

**The window half** — `interface HTMLElement`: `setKeyHandler`, `applyHeight`,
`$root`, `setTitle`, `setBodySize`, `_appSheets`, `_contentRoot`, `_instance`,
`_history`, `_docClickTimer`, `_geomKey`, `_closePrompt`, `_filerCurrentId`,
`_filerCurrentPath`, `_filerRefresh`, `_suppressClick`, `_closeAction` — plus
`window-el.ts`'s parallel `WindowEl` extras: `activate`, `_onDialogDismiss`,
`_modalTeardown`, `_sheetTeardown`, `_hideTimer`, `_genieSnapshot`,
`_preMaxRect`, `_keyHandler`. And `interface Window`'s `__resizingWindow`.

**The replacement, named:**

1. **Methods** (`setKeyHandler`, `applyHeight`, `setTitle`, `setBodySize`,
   `$root`, `_contentRoot`, `_appSheets`, `activate`) → real members on
   **`WindowHandle`** / its `contentRoot()`. Typed, discoverable, no
   augmentation.
2. **Per-window program state** (`_instance`, `_history`, `_revert`,
   `_closeAction`, `_closePrompt`, `_geomKey`, `_docClickTimer`, `_hideTimer`,
   `_preMaxRect`, `_genieSnapshot`, `_filer*`, `_suppressClick`,
   `_onDialogDismiss`, `_modalTeardown`, `_sheetTeardown`) → **interned-handle
   `WeakMap`s in `sdk/system/windows/internal/window-state.ts`**, one typed accessor pair
   per concern, each owned by the module that cares. This is exactly what
   interning buys, and it is why Decision 1 rejects a branded `unknown`.
   App-facing ones get real API: `setInstanceState(handle, v)` /
   `instanceState(handle)` exported from `app-mount.ts` replaces
   `win._instance` at every document-editor call site. **`_revert` is the one
   member of this list that is not declared in the augmentation** — it lives on
   `DocWin` in `sdk/system/documents.ts:74`. It still moves; see the conflict
   block below for why the reasoning differs.
3. **`window.__resizingWindow`** (`sdk/system/windows/internal/state.ts:10`) → a module-local
   `let resizing: WindowHandle | null` in the WM with `resizingWindow()` /
   `setResizingWindow()`. `sdk/system/wallpaper/internal/canvas-grid.ts` is the only reader. No global.
4. **DevTools hooks** (`__bsod`, `cbBus`, `vfs`, `doomHost`, `doomJoin`,
   `__buzzDiag`, `__linuxWlDebug`) → **`sdk/platform/dev-hooks.ts`**.
   Note the trap: `sdk/platform/dom.ts:1884`'s
   `setDevHook<K extends keyof Window>(name: K, fn: Window[K])` is *typed
   against the augmentation* — deleting `globals.d.ts` breaks it. The fix is
   part of this work: widen to `setDevHook(name: string, fn: unknown)` and
   move the declaration list into platform, the one directory allowed a
   dom-lib `.d.ts`.
5. **Everything else** (`TonejsMidi*`, `Midi`, `webkitAudioContext`,
   `NavigatorUAData`, `Error.code`, the `bun:test` module, the
   `AudioWorkletProcessor`/`registerProcessor`/`sampleRate` worklet globals,
   the `*vendor/linux-wasm/runtime/index.js` module declaration) — none of it
   is window business. → a DOM-free **`js/types/ambient.d.ts`**, except
   `webkitAudioContext` + `NavigatorUAData` which are lib-dom-shaped and go to
   `sdk/platform/types/`. #877 already anticipates this split.

`js/types/globals.d.ts` is then **deleted**, and its `tsconfig.drivers.json`
line with it (ledger 26 → 25). #877 item 3 closes.

**Conflict with #862 Decision 6 — resolved in favour of this doc.** #862's
Decision 6 said "`win._history` and `win._revert` survive unchanged". Both docs
were approved, so both readings were live; **this one wins for both**, and #862
has been amended to match. But the *reason* is not the same for the two, and the
difference is worth stating precisely because the obvious argument only covers
one of them.

**The two are declared in different places** (verified, so the next implementer
does not have to re-derive it — and does not get confused grepping for the wrong
one):

| Expando | Declared in | Consumed |
|---|---|---|
| `_history` | `js/types/globals.d.ts:84`, inside the `interface HTMLElement` augmentation (alongside `_instance` at `:83` and `_closeAction` at `:108`) | `sdk/system/documents.ts` |
| `_revert` | **not in `globals.d.ts` at all** — `sdk/system/documents.ts:74`, on the local `DocWin` interface | `sdk/system/documents.ts:276, 283, 291, 333` |

- **`_history` moves because it is forced to.** It lives in the augmentation, and
  retiring that augmentation **is** #877 item 3 — which W6 explicitly unblocks.
  If "survive unchanged" stood, the augmentation would have to stay alive and
  #877 item 3 could never close.
- **`_revert` moves on the design ground alone.** The augmentation argument does
  **not** apply to it: it is a `DocWin` member, so deleting `globals.d.ts` does
  not touch it. It moves anyway because per-window state belongs to the window
  layer, and because splitting the pair across two mechanisms — `_history` in a
  `window-state.ts` WeakMap, `_revert` left as a `DocWin` expando — would leave
  exactly the kind of half-migration this epic exists to remove.

So `_history` and `_revert` are in item 2's list above like every other
per-window concern: an interned-handle `WeakMap` pair in `window-state.ts`,
consumed by the document editors through typed accessors. Nothing about their
*behavior* changes — the `enabled` gate on
`!isSharing(entry) && isWritablePath(path)` and `_revert.apply` reloading
through the same sanitize/load path as a normal open both survive the move
verbatim; only where the state lives changes.

**Ordering note — W6 ↔ #862 Phase 5 (either order is fine; neither implementer
should be surprised).** If a Phase 5 stage lands **before** W6, it may keep the
expandos temporarily and W6 converts its call sites along with everyone else's —
so W6's "every `win._*` call site across the app tree" includes whatever Phase 5
added in the interim, and its call-site count should be re-derived at
implementation time rather than taken from this doc. If **W6 lands first**,
Phase 5's editors consume the accessors from the start. Either way the end state
is the WeakMap seam. The same note is recorded in #862's design doc.

## Decision 5 — cross-layer event contracts

| Today | Replacement |
|---|---|
| `yore-window-geom-changed` CustomEvent — dispatched at `window-surface.ts:1331` and `:1858`; listened to in **6** places (`sdk/system/windows/mount.ts:685`, `apps/amp/index.ts:813`, `js/linux/wayland-compositor.ts:546`, `sdk/platform/engine-host.ts:670`, `apps/classicube/engine.ts:185` via `El.on`, `sdk/platform/dom.ts:1867`'s `onHostGeomChanged`) | `handle.onGeomSettled(rect => …)`. `sdk/platform/dom.ts`'s `onHostGeomChanged` becomes a handle method; `engine-host.ts` (already platform) subscribes through the handle; `amp` and `wayland-compositor` get the handle from their mount. **The CustomEvent is deleted, not renamed** — no string contract survives. |
| `yore.windows.changed` bus topic | **Stays.** It is program↔program (WM → taskbar), carries no payload, and is exactly the decoupling the epic wants. |
| `yore.window.before-minimize` / `before-close` / `closed` bus topics | **Stay.** Program↔program; payload becomes `WindowHandle` instead of the element. `TOPIC_BEFORE_CLOSE` semantics are unchanged (final-state rule 3). Note `sdk/system/windows/toolkit-app.ts`'s `onWindowClose` already compares payload identity (`closingWin !== win`) — interning is what keeps that working. |
| `registerReflowCluster(fn)` back-channel (`window-manager/index.ts:86`) | Deleted. It exists only to dodge a circular *static* import between two files that are both policy after the split; a direct import is fine. |
| `WindowSurface`'s six `import("../../js/…")` seams | Deleted. Replaced by the intent events (Decision 2) plus constructor-injected policy (`setDragClamp`, `setSnapToGrid`, `applyZ`). |
| `window.__resizingWindow` | Deleted (Decision 4 item 3). |

## Decision 6 — window effects are a platform effect host, not a program rewrite

The ticket left this open. **Decided (approved): platform.** The alternative
reading of the epic — keep the effects as programs and give platform only a
"textured overlay" primitive — was considered and rejected on the measurement
below.

Every one of `genie`/`cube`/`burn`/`wobbly` is the same shape: capture a
bitmap via `drawElementImage`, upload it as a GL texture on a fullscreen
overlay canvas, warp it. There is no *decision* anywhere in those 1,732 lines
— they contain zero policy. By the epic's own definition ("wraps a native
browser capability that code above the boundary cannot reproduce") they are a
capability host, alongside `engine-host.ts` and `media-host.ts`.

```ts
// sdk/platform/window-effects.ts
export interface WindowEffects {
  available(): boolean;                                       // compositor + WebGL
  genie(w: WindowHandle, target: Rect, dir: "in" | "out", o?): Promise<boolean>;
  burn(w: WindowHandle): void;
  wobble(w: WindowHandle, grab: Point | null): WobbleGesture | null;
  cube(faces: FaceBitmap[], steps: number): Promise<void>;
  morphResize(w: WindowHandle, apply: () => void): Promise<void>;
  flip(w: WindowHandle, target: Rect, dir: "in" | "out"): Promise<void>;  // the CSS fallback
}
```

Programs decide **whether** (`fxEnabled(...)` prefs, `isMobile()`, hosts-on)
and **what target**; platform does the pixels and reports success/failure so
the program can fall back. `prefs.ts` and `wobbly-model.ts` stay in `js/` —
prefs is storage, the spring lattice is physics with an existing bun test.

The FLIP fallback belongs there too. It is currently 60 lines of
`box.style.transform` in `window-actions.ts` and it is the *same decision* as
genie ("morph this window to that rect"), just a cheaper implementation.
Putting both behind one call is what lets `window-actions` reach zero
`.style` writes.

## Decision 7 — the `check-gui-dom.mjs` allowlist for `window-surface.ts`

Current entry permits `document`, `MutationObserver`, `Element`, `Node`,
`CustomEvent`. After the split:

| Global | Used for | Fate |
|---|---|---|
| `document` | `document.documentElement.classList.contains("mobile")` (`:96`, `:1750`, `:1800`); `document.getElementById("content") ?? document.body` mount (`:1618`); `document.createTextNode` in `setTitle` (`:1398`) | **Eliminated.** Mobile → an injected option (it is a program preference, not a DOM read). Mount target → `platform.desktopRoot()`. Text node → `El.appendText` (already exists, `dom.ts:551`). |
| `MutationObserver` | the shared disconnect watcher (`:313-327`) | **Eliminated.** Moves into `sdk/platform/window.ts`'s handle registry behind `handle.onDisconnect`. |
| `CustomEvent` | `new CustomEvent("yore-window-geom-changed")` (`:1858`); `this.node.dispatch(...)` (`:1331`) | **Eliminated.** Replaced by `onGeomSettled` (Decision 5). |
| `Element` | one `instanceof Element` in the drag-ignore predicate (`:1238`) | **Eliminated.** Becomes a platform `dragIgnore` selector spec passed to the pointer-stream primitive. |
| `Node` | `first.nodeType === Node.TEXT_NODE` (`:1395`); `appendBodyNode(node: Node)` (`:1596`); `pendingBody: Node[]` (`:982`) | **The nodeType check is eliminated** with `appendText`. The **raw-body escape hatch survives as `unknown`** — `dialog.ts`, `run-dialog.ts`, `file-picker.ts` and `toy-shell` still hand `mountWindow` real nodes. Typing it `unknown` and resolving inside platform removes the *type name* from `sdk/gui`. |

**Result: the `sdk/gui/window-surface.ts` allowlist entry is deleted
outright** — 5 globals → 0. That is this leg's contribution to #878, and it is
verifiable by `bun run typecheck` alone.

The other entries are untouched by this leg. `sdk/gui/toolkit.ts`'s entry is
#876/#878's problem; `table-grid.ts`'s is #878's.

### The gate that does not exist yet — a NEW gate, approved

**This is the biggest honest gap in the design, and the reason the decision
went the way it did.** `scripts/check-app-nodom.mjs`
filters diagnostics to `^apps/` (`:61`) and `scripts/check-appjs-dom.mjs`
walks `apps/**/*.js` only. **Nothing gates shared `js/` at all.** So "the
policy half is DOM-free" would be an unverifiable claim on merge day and would
rot within weeks — exactly the failure mode #723 documented when the no-DOM
gate passed vacuously for months. Without a ratchet, this phase's central
final-state rule is a promise, not an invariant.

**Decided: add a new gate rather than widen the existing one.**
`check-app-nodom.mjs`'s `^apps/` diagnostic filter stays as it is; a
separate script is additive and cannot break the gate that is already green,
and #878 folds it into the repo-wide gate and deletes it when the allowlist
mechanisms go.

This leg therefore ships its own ratchet: **`scripts/check-window-policy-dom.mjs`**,
modelled on `check-toyshell-dom.mjs` (AST, no free DOM-global reference, no DOM
*type name*, no `.raw` read), with an explicit file list —
`sdk/system/windows/internal/**`, `sdk/system/windows.ts`, `shell/window-shortcuts.ts`,
`sdk/system/desktops.ts`, `sdk/system/windows/mount.ts`, `sdk/system/windows/toolkit-app.ts`,
`js/window-{geom-store,snap-prefs}.ts`, `js/window-effects/{prefs,wobbly-model}.ts`
— wired into `bun run typecheck`. Files join the list as their PR lands; the
list only grows. #878 folds it into the repo-wide gate and deletes it.

**Three of those files are not gate-clean today and must be routed first.**
`window-geom-store`, `window-snap-prefs` and `window-effects/prefs` each hold
bare `localStorage` calls, and the two preference modules also write a
`window.*` console hook — all of which the "no free DOM-global reference" rule
rejects. They join the list only in the PR that routes them through
`sdk/platform/storage.ts` and the widened `setDevHook` (W3 and W4 respectively;
see the pref-module note under Decision 3). `wobbly-model.ts` is genuinely
DOM-free and can be enrolled as-is. Enrolling a file **before** it is clean
would land the gate red, which is the one thing an additive ratchet must never
do.

## Staged execution plan

**Six PRs — approved as staged, in this order.** Each is independently
mergeable and green on all four gates; each adds its files to the new gate in
the same commit. Ledger flips are noted, but see the honest accounting below.
Shipping W1–W6 as six staged PRs rather than one is an explicit, approved
**override of epic decision 7** ("one PR ships a phase" — the fleet-execution
reading pinned in the header's numbering note), the same posture as the Phase
5 doc's staged plan. The other half of decision 7 — every ledger flip lands
**in the same commit** as the port that earns it — still binds, unchanged.

| # | PR | Contents | Gate/ledger delta |
|---|---|---|---|
| **W1** | **platform window handle + geometry** | New `sdk/platform/window.ts`: the interned `WindowHandle`, the flags model (incl. `snapRegion`), geometry (absorbs all of `js/window-frame.ts`), `onDisconnect`, `onResize`, `beginTitleEdit`'s signature, `desktopRoot()`, `onDesktopPointerDown`. `El.closestWindow()` retyped to `WindowHandle`. The 11 `host*(win: unknown)` free functions in `dom.ts` deleted, call sites (stickies, filer, machines, wine) moved to methods. `setDevHook` widened to `(name: string, fn: unknown)` so W3/W4 can route their console hooks. `js/window-frame.test.ts` moves and grows. **`sdk/system/windows/internal/window-el.ts` is NOT deleted here** — 30 files import it, most outside this leg (see Decision 3). **No behavior change, no policy touched.** | new gate file added (empty list); `check-gui-dom` unchanged |
| **W2** | **invert `window-surface.ts`** | Intent events + gesture value events (Decision 2); the six `js/` imports deleted; policy injected. `window-manager`/`window-actions`/`cluster` bind the intents at mount. `yore-window-geom-changed` deleted, all 6 listeners → `onGeomSettled`. `beginTitleEdit` **implemented** here (the titlebar label DOM is this file's). **`check-gui-dom.mjs`'s `window-surface.ts` allowlist entry deleted.** | **allowlist 11 → 10 entries; window-surface 5 globals → 0** |
| **W3** | **window-manager + cluster → policy** | `index.ts` and `cluster.ts` onto handles; 12 `querySelectorAll` → registry reads; `MutationObserver` → `onFlagsChange`; `registerReflowCluster` deleted; `snapRectFor` retyped to `SnapRegion` and `reapplyMaximized` reads `flags().snapRegion`. Extract + bun-test `stacking.ts`, `dock-layout.ts`, `snap-geom.ts`. `windows.ts` deleted. **Route `window-{geom-store,snap-prefs}.ts` through `sdk/platform/storage.ts` + the widened `setDevHook` before enrolling them.** | +3 files on the new gate (+2 pref files once routed) |
| **W4** | **effects host** | `js/html-canvas.ts` → `sdk/platform/compositor.ts`; the five effect modules → `sdk/platform/window-effects.ts`; `wobbly-model` stays as-is; `prefs` stays but is **routed** through `sdk/platform/storage.ts` + `setDevHook` first. `window-actions`'s FLIP moves in. | +2 files on the new gate (+`prefs` once routed) |
| **W5** | **window-actions + shortcuts + virtual-desktops → policy** | Depends on W3+W4. 38 `classList` + 41 `dataset` writes → `setFlags`; `setMinimizeTargetResolver` lands and the taskbar registers it. Help overlay split to `js/shell/keyboard-help.ts`; buzz widget split to `shell/taskbar/desktop-buzz.ts` (both handed to #876 as-is, still DOM-touching — **stated plainly, not hidden**). | +3 files on the new gate |
| **W6** | **app-mount + gui-app + dialog-host + `globals.d.ts`** | The mount/cache/document-window policy; `gui-app`'s casts and MutationObserver deleted; `dialog-host` split into `sdk/platform/modal-host.ts` + `sdk/system/windows/internal/sheet.ts` + bun-tested `sheet-geom.ts`; `window-state.ts` WeakMaps land; every `win._*` call site across the app tree converted; `globals.d.ts` deleted, split into `js/types/ambient.d.ts` + `sdk/platform/dev-hooks.ts` + `sdk/platform/types/`. | **`tsconfig.drivers.json` 26 → 25** (`globals.d.ts` line deleted in the same commit); +4 files on the new gate; **#877 item 3 unblocked** |

**Ratchet across every wave (2026-08-13 correction, see Decision 1).** No wave
may add a `windowHandle(<element>)` call site; **W3, W4 and W5 hold the count at
or below the measured baseline of 96**, and **W6 deletes the `unknown` overload**
(`windowHandle` → `(h: WindowHandle) => WindowHandle`, then gone) by making
`mountWindow` return the handle. The check is one grep — the exact command and
the per-file breakdown are in Decision 1's correction box. Coercion helpers that
accept "a handle OR the raw element" are transitional debt with an owner, on the
same footing as a `tsconfig.drivers.json` entry: ledgered, and deleted on
schedule. A layering gate is never satisfied by weakening a signature; if
platform cannot name a type it needs, the type belongs in platform
(`.claude/rules/platform-layering.md`).

**Honest accounting on the ledger.** The ticket's final-state rule 2 is about
the `check-gui-dom.mjs` allowlist, and that is where this leg pays: one whole
entry deleted, 5 globals to 0. The `tsconfig.drivers.json` ledger moves by
exactly **−1** (26 → 25), because that ledger only covers `apps/**` plus
two `.d.ts` files — no shared-`js/` window file has ever been on it. Anyone
expecting a big ledger number from this phase will be disappointed; the
deliverable is the seam and the new gate, and what it *unblocks* (#876's 15
taskbar/desktop files, #877 item 3, #878's allowlist deletions).

**Re-measure the ledger before trusting the 26 → 25 figure.** Every ledger
number in this doc was measured at `4e24ac6a`, and **the baseline has already
moved since this doc was written**: `4e24ac6a` is no longer the tip, and merges
in flight change the count (`amp/drum-synth` + `matter-globals.d.ts`, and
TIC-80's driver). W6's contribution is a **−1 for `globals.d.ts`**, and *that*
is the durable claim; the absolute endpoints on either side of the arrow are
not. An implementer must **count `tsconfig.drivers.json` at the time of the
work** and state W6's flip relative to that count. The same caveat is recorded
in #862's design doc, which measured its own ledger arithmetic from the same
`4e24ac6a` baseline and counted `globals.d.ts` among its residual entries —
**`globals.d.ts` is claimed here, by W6; #862 must not also count it.** Neither
doc's arithmetic should be treated as the live number.

**Ordering constraints (part of the approved staging).** W1 → W2 is hard (W2
needs the handle). W3/W4 are independent of each other and both need W1. W5
needs W3+W4. W6 needs everything (the `win._*` conversion touches every
document editor and would conflict with anything still writing expandos). W2
is the riskiest-per-line, and **W2 and W6 must not be batched into one PR** —
they have different risk profiles and different reviewers.

Two further constraints came out of measuring the tree rather than reading the
ticket, and both **shrink W1** — which is the right outcome, not a
disappointment: an independently type-clean W1 is what the whole staging rests
on.

- **`sdk/system/windows/internal/window-el.ts` is not W1's to delete.** 30 files import
  it and a third of them are #876 shell files; final-state rule 1 forbids the
  re-export bridge that would otherwise make a W1 deletion tractable. W1 builds
  the handle *beside* it and leaves it alone; its removal is scoped separately,
  realistically alongside or after #876 (full importer list under Decision 3).
- **`beginTitleEdit` must be implemented (W2) before W6 converts
  `installDocumentRename`.** W6 already depends on everything, so this adds no
  new edge — but it does mean the titlebar-label capability is a W2 deliverable,
  not an afterthought discovered in W6.

W1 also picks up one small item it did not have: widening `setDevHook`, so
W3/W4 can route their pref modules' console hooks (see Decision 3).

**Coordination.** W6 touches `apps/wine/rootless-host.ts` (it calls
`setWindowOwner`) and `apps/wine/wine-worker-shell.ts` (14 `window.*`
reads, `WINDOW_SEL` user) — wine is under active development per the epic.
Coordinate before W6, or fence those two call sites and say so.

## Final-state rules (restated for this phase)

1. **End state only.** No transitional shims, no re-export bridges, no
   `as unknown as`, no `any`, no compatibility layer. A file that moves is
   moved, not wrapped. `js/windows.ts` — a compat shim from the original WM
   extraction that has outlived its migration by years — is deleted rather
   than ported, and so are the `readFramePxOf`/`writeFrameOf` `unknown`
   wrappers and the 11 `host*(win: unknown)` free functions.
2. **Programs hold no element references for windows.** Not an `HTMLElement`,
   not an `Element` typed `unknown`. The only thing above `sdk/platform/` is a
   `WindowHandle`.
3. **Every ledger/allowlist flip lands in the same commit as the port that
   earns it.** Never a follow-up "cleanup" commit.
4. **Zero behavior change.** Drag/resize/collapse/maximize feel, z-order,
   focus-follows-activation, cluster docking, minimize/restore, modal
   parenting, sheet choreography, virtual-desktop switching, and
   `TOPIC_BEFORE_CLOSE` semantics all identical.
5. **No `localStorage`/`document`/`window` in ported program files** —
   settings go through `sdk/platform/storage.ts`, viewport through
   `platform.viewport()`.
6. **New gate coverage is mandatory, not optional.** A PR that ports a file
   without adding it to `check-window-policy-dom.mjs`'s list has not finished.

## Verification bar

Four gates (`bun run typecheck` incl. no-DOM + toolkit-purity + gui-DOM + the
new window-policy gate, `bun run lint` at 0 warnings, `bun run format:check`,
`bun test`) plus the two below. Neither is optional; the gates prove nothing
about pixels or feel.

### Byte-identical screenshots against an `origin/main` worktree

Same technique as the card-engine leg (#864/PR #871), which shipped with zero
differing pixels across five scenes because of it:

```sh
git worktree add /tmp/pc-ref origin/main
python3 dev-server.py 8000            # this branch
(cd /tmp/pc-ref && python3 dev-server.py 8001)
cd scripts/visual && bun install && bunx playwright install chromium
node shoot-windows.mjs --url http://localhost:8001 --out ./shots/before
node shoot-windows.mjs --url http://localhost:8000 --out ./shots/after
node png-diff.mjs ./shots/before ./shots/after ./shots/diff
```

The harness already carries the trap defenses (`await document.fonts.ready`,
the adopted no-op freeze sheet applied **inside each window's shadow root**,
non-target windows hidden, the paint assertion
`getComputedStyle(win).opacity === "1"`, suspect-blank flagging). Do not
disarm `.fade-in` — the window rests at `opacity: 0` and stripping it makes
both revs shoot bare wallpaper and diff 0 vacuously. **Read at least one PNG
per run**; a 0-pixel diff between two broken captures is worthless.

Pre-migration eyeball references live in `.screenshots/baselines/c11c16bb/`.

**Scenes that must be compared for this phase** (beyond the harness's default
sweep of every registered app):

| Scene | Why it is load-bearing here |
|---|---|
| any ordinary app window at rest (`calc`) | the frame chrome itself — titlebar metrics, buttons, border, shadow |
| a `utility` window (`sys-network-dialup`) | the compact titlebar path |
| `sys-dialog-alert` / `-confirm` / `-prompt` | the modal host + backdrop + centering (`hostModal`) |
| `sys-run` then `sys-file-picker` | **the sheet path** — the picker opens as a sheet off Run; this is the single most fragile choreography in the phase (parent slide + genie + glue, with a `yore.sheets.debug` flag in-tree because it broke repeatedly) |
| `sys-properties`, `sys-quick-look`, `share-info` | the other system windows mounted through `mountWindow` |
| **the Amp cluster** (lead + Viz + Playlist + Sequencer) | the *only* visible consumer of `cluster.ts` — dock placement, shared-edge border collapse (`data-edge-covered`), `dock-fit-height` column tracking. A `dock-layout.ts` regression is invisible everywhere else. |
| Stickies (`skin: "paper"`) | the structural skin variant + the `instanceKey` cache + the driver that reads window state through the opaque handle |
| a `document:` window (`text`) | the titlebar file-icon + chevron chrome and the title-click wiring that moves to `onTitleClick` |
| three overlapping windows, one active | `.active` vs inactive frame dimming (`.fade-in.visible:not(.active)` → 0.92) |
| the desktop with a minimized window | task-button `.min` state |

### Behavioral, with real Playwright input

Ported code consumes platform pointer streams, so **synthetic `MouseEvent`
dispatches will not reach handlers** — use `page.mouse` / `page.keyboard`
(this is the qemu-vnet lesson from PR #853). Run every one of these on both
revs and compare, not just on the new one:

1. Drag a window by its titlebar; confirm final geometry, the grid snap on
   release, and that `onGeomSettled` fired exactly once (not per-move).
2. Resize from the corner; then from the y-only handle on a `resizeY` window.
3. Collapse/expand; maximize/restore (both the morph path with hosts on and
   the instant path with hosts off — `hostsEnabled()` gates it).
4. Right-click the maximize button → snap menu → tile left, then re-tile the
   same region to toggle off (the `_preMaxRect` round-trip).
5. Click-to-raise across three overlapping windows; verify z-order *and*
   that the keyboard handler followed (type a key the active app claims).
6. Minimize → taskbar → restore, twice (the second restore exercises the
   `_genieSnapshot` reuse path).
7. Open a modal over a modal (an alert over the Log Off panel) and close them
   in *both* orders — that is what the refcounted `inert` registry exists for.
8. Open Run → Browse (sheet), drag the parent while the sheet is attached,
   then dismiss by clicking the dimmed parent area.
9. Dock/undock an Amp cluster window; drag the lead and confirm the subtree
   follows; reload and confirm the dock topology restored.
10. Switch virtual desktops with windows on both, then activate a parked
    window from the taskbar (the reveal hook).
11. Close a dirty window (confirm prompt), a tray-resident window
    (`onClose: hide`), and a cluster subordinate (`hideSingleWindow`).

Screenshots to R2 via `scripts/screenshot-upload.sh`; PR body gets **plain
labelled links** (`[before](url)` / `[after](url)`) — never `![`, never
`<img>`.

## Risks, stated plainly

- **`dialog-host.ts` is the highest-regression-risk file in the phase.** 946
  lines of ordering-sensitive async choreography (capture-before-fade,
  slide-locked-to-genie, freeze-then-reveal handoff), with an in-tree debug
  flag (`localStorage["yore.sheets.debug"]`) because it has broken repeatedly.
  It is deliberately last (W6) and gets its own screenshot scene. If W6 runs
  long, splitting the modal half (mechanical) from the sheet half (delicate)
  into two PRs is the right call.
- **Interning is a correctness precondition, not a nicety.** Five
  identity-keyed collections depend on it. A bug here presents as "the taskbar
  shows two buttons for one window" or "closing window A closes B" — get it
  right in W1 and unit-test it (`closestWindow` twice returns `===`; a handle
  survives a `wrapWindow` reparent into a `yore-win-host` canvas).
- **The `.style`/`classList` → typed-state conversion is 300+ mechanical edits
  across 9 files.** The risk is not any single edit; it is that the *set* of
  classes is not documented anywhere. Enumerate it in W1 (`WindowFlags`) and
  treat any class not in the enum as a finding.
- **`js/html-canvas.ts` relocation is a big diff with no behavior change and
  no test.** It is 83 `.style` writes and three observers of Chromium
  experimental API. Move it verbatim (path change + import fixups only) in its
  own commit inside W4 so the diff is reviewable as a rename.
- **The help overlay and the desktop buzz come out of this phase still
  DOM-touching**, handed to #876. That is a deliberate honest gap, not a
  cleanup deferred silently — they are shell floaters that happen to live in
  window files, and porting them here would duplicate #876's work. **This one
  is the author's call, not a ruling** (see Decisions item 5): if leaving two
  visibly unfinished files at the end of the leg turns out to be worse than
  porting them, say so at implementation rather than quietly doing either.
- **Wine is under active development** and touches two of the seams (W6).

## Out of scope

- The shell programs themselves — taskbar (13 files), desktop, start menu,
  boot, and the floater/dialog/file-UI group (~6,000 lines / 24 files). **#876.**
- The remaining ledger stragglers: `tic80-driver`, `drum-synth`,
  `matter-globals.d.ts`. **#877** (items 1, 2, 4 — item 3 is unblocked by
  this leg but still lands there).
- Text input / selection / rich text and the 18 fenced editor files. **#862.**
  One seam is shared and must not be re-litigated there: `win._history` /
  `win._revert` are W6's, per Decision 4's conflict resolution and its ordering
  note.
- **`sdk/system/documents.ts` is unowned, and W6 edits it anyway — expect that.**
  #862 lists the file out of scope and on "#876's tail", and this doc does not
  claim it either. But W6's sweep is "every `win._*` call site across the app
  tree", and `document-window.ts` is where `DocWin._history` (`:68`) and
  `DocWin._revert` (`:74`) are declared and read (`:257`, `:276`, `:283`,
  `:291`, `:333`). So the file gets touched by a leg that no doc assigns it to.
  Whoever runs W6 should plan for it rather than discover it; the rest of the
  file (the titlebar menu, drafts, promotion, recents, close prompts) stays
  with #876.
- CSS closure, `css/` → zero, deleting the gate allowlist *mechanisms*, and
  removing `tsconfig.drivers.json`. **#878.** Note that phase's two documented
  blockers (`js/base-sheet.ts`'s synchronous pre-SW boot import, and
  `js/cursor-paths.ts` finding `css/cursors.css` by `.href`) are untouched here.
- `sdk/system/apps.ts` (1,376 lines) holds `windows: Set<HTMLElement>` per app
  and is the other half of the window↔process relation. Converting its `Set`
  to `Set<WindowHandle>` is a small, mechanical part of W6; the rest of the
  file (services, tray ownership, packages, scripting) stays for #876.
- wine ×3 and `chopper-window.ts` — active dev / documented residue.
- **`sdk/platform/vendors/xterm-terminal.ts` imports up into `apps/` — a
  layering inversion, and NOT this leg's to fix.** Noted here because it was
  found while auditing `window-el`'s importers and is easy to miss. The file
  has three imports from an app:

  ```
  :52  import { createDynamicColors } from "../../../js/apps/terminal/term-colors.ts";
  :53  import { parseOsc133 }        from "../../../js/apps/terminal/term-marks.ts";
  :56  import type { TerminalRenderer, PromptMark } from "../../../js/apps/terminal/renderer-types.ts";
  ```

  Two value imports and one type-only import, from **platform** — the bottom
  layer — into a **program**. It is the mirror image of the
  `window-surface.ts` upward-import problem this doc already documents, and it
  points the wrong way for exactly the reason the epic exists.

  What makes it easy to miss is that the file's own comment three lines below
  (`:139`) asserts the opposite posture — "not through `js/css-import.ts` —
  `sdk/platform/` doesn't depend on `js/`, same posture as `engine-host.ts`'s
  inlined `TK_WINDOW_SEL`" — so the file reads as if it were clean. (That
  comment is also the reason an earlier draft of this section wrongly listed
  the file as a `window-el` importer: it names `TK_WINDOW_SEL` in prose while
  importing nothing of the sort.)

  **Out of scope here.** This leg touches neither xterm nor the terminal, and
  fixing it means deciding where `term-colors`/`term-marks`/`renderer-types`
  belong — platform, a shared `js/` service, or inverted behind a
  program-supplied renderer interface — which is platform-hygiene work owned by
  whichever leg takes that on (raised separately on #627). Do **not** fold it
  into W1–W6.

## Corrections to the ticket and the docs

Stated because the epic's numbers have already been found stale once.

1. **The ticket's eleven line counts are accurate** (5,294 total, verified
   file by file). Its "~5,000 lines" is right for *those files*. What it
   understates is scope: `sdk/gui/window-surface.ts` (1,963) and
   `js/html-canvas.ts` (1,049) are not listed but cannot be left behind, and
   the effects list omits `prefs.ts` (62) and `wobbly-model.ts` (266) plus
   their two test files. True footprint ≈ 9,546 lines / 23 files.
2. **The ticket implies this leg moves the drivers ledger.** It moves it by
   **−1** (`globals.d.ts`). No shared-`js/` window file is on that ledger and
   none ever was. The ledger-shaped deliverable here is the
   `check-gui-dom.mjs` allowlist entry (deleted) plus a *new* gate.
3. **There is no gate on shared `js/` today.** `check-app-nodom.mjs` filters
   to `^apps/`; `check-appjs-dom.mjs` walks `apps/**/*.js`. The ticket's
   final-state rule 4 ("no `localStorage`/`document`/`window` left in the
   ported program files") is currently unenforceable. Decision 7 adds the
   enforcement; without it the rule is a promise, not a ratchet.
4. **CLAUDE.md's Layout section is stale.** It says "`layoutWindows()` in
   `js/windows.js` positions known windows via `querySelector` by title. Its
   `set(title, opts, group?)` helper takes a `group` arg…". `js/windows.ts` is
   a 23-line compat shim; `layout()` lives in `sdk/system/windows/internal/index.ts` and
   is subscriber-based (`onLayout(fn)`), with `setWindowGeom(title, opts,
   group)` as the by-title helper. Fix in whichever PR deletes `windows.ts`
   (W3).
5. **CLAUDE.md's Phase-3 note listing `drum-synth` as a new platform seam is
   inaccurate** — already recorded in #877 item 2; repeated here only because
   the same paragraph is cited by this ticket's context.
6. **`sdk/platform/dom.ts:1884`'s `setDevHook<K extends keyof Window>` is a
   hidden dependency on `globals.d.ts`.** Neither #874 nor #877 mentions it.
   Deleting the augmentation without widening that signature is a compile
   error at the platform layer.

## How the open questions were settled

The six questions this doc originally posed are answered. Recorded here so the
alternatives — and why each lost — are not lost with them.

**Ruled on by the repo owner:**

1. **Handle shape → the interned `WindowHandle` class** (Decision 1). The
   cheaper alternative (keep "element typed `unknown`", grow the free
   functions) is rejected: five identity-keyed collections need `===` to mean
   "same window", and the `unknown` convention is a transitional wart that
   should not become the phase's end state. The 11 `host*(win: unknown, …)`
   free functions in `dom.ts` are deleted in favour of methods.
2. **Effects placement → `sdk/platform/window-effects.ts` +
   `sdk/platform/compositor.ts`** (Decision 6), with `prefs.ts` and
   `wobbly-model.ts` staying in `js/`. The alternative reading of the epic
   (effects stay programs; platform gets only a "textured overlay" primitive)
   is rejected — there is no policy in those 1,732 lines to keep above the
   line.
3. **New gate → `scripts/check-window-policy-dom.mjs`, a new script** with an
   explicit growing file list (Decision 7), *not* a widening of
   `check-app-nodom.mjs`'s `^apps/` filter. The deciding fact: **no gate
   covers shared `js/` today at all**, so the phase's final-state rule is
   unenforceable without one, and an additive script cannot break the gate
   that is already green. #878 folds it in and deletes it.
4. **PR count → six, as staged (W1–W6)**, with the ordering constraints kept.
   The card-engine leg landed as one PR; this leg does not, because W2
   (inverting `window-surface.ts`) and W6 (`dialog-host` + the `win._*`
   conversion across every document editor) have very different risk profiles
   and reviewers, and W1/W3/W4 are genuinely independent once the handle
   exists. **W2 and W6 must not be batched.**

**Decided by the author — no separate ruling; flag at implementation if it
bites:**

5. **Help overlay + desktop buzz** split *out* of `window-shortcuts.ts` /
   `virtual-desktops.ts` and go to #876 **still DOM-touching**, rather than
   being ported here. Accepted cost: two visibly unfinished files at the end
   of this phase, recorded in the risks section rather than hidden. If the
   split proves worse than porting them, raise it — do not silently do either.
6. **`window-actions`'s public signatures become strict `WindowHandle`.** They
   currently take `unknown` (`showWindowGroup(leadEl: unknown)`,
   `closeWindow(winOrChild: unknown)`, `requestAttention(winOrChild: unknown)`,
   …) and accept *either* a window or a descendant, resolving with
   `closestWindow`. The post-split signatures resolve at the call site, with
   `El.closestWindow()` as the one resolution point. Cleaner, but it touches
   ~40 app call sites; if that conversion dominates W5, say so rather than
   quietly reintroducing the union.
