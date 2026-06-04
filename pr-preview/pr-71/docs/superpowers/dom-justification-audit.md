# `js/platform/dom/` re-justification audit

> **CORRECTION (Eric, 2026-06-04):** the per-file "thin to N lines" framing below is
> WRONG for the floating surfaces. `menu-surface.tsx`, `dialog-host.tsx`, and
> `sheet-host.ts` are not files to thin — a menu/dialog/sheet IS a window, so they
> are DELETED entirely (appearance → `js/ui`, behavior → `js/runtime`, "DOM" →
> window capabilities). Target line count for those: ZERO. See
> float-window-unification-plan.md + the everything-floating-is-a-window memory.
> The irreducible-floor list (renderer / projection / input / windowing) stands.

**Question (Eric):** does `dom/` carry TOO MUCH — code that is NOT irreducible DOM?

**Answer: YES. `dom/` is roughly half non-DOM.** Of the 24 audited source files, ~1,818 lines are irreducible host/DOM seams and ~1,499 lines are extractable policy / inert-spec / pure math that belongs in `js/runtime`, `js/ui`, or `js/shared`. The DOM backend that genuinely cannot leave is a *thin* node-mutation + listener + measurement layer; everything that decides *what* to do with those mutations has leaked in alongside it.

---

## Totals

| Metric | Value |
|---|---|
| Audited source files | 24 (`.ts`/`.tsx`; excludes `*.test.ts` and `dom/index.ts` provider barrel) |
| Audited source lines | 4,059 |
| **Irreducible DOM (keep)** | **1,818 (≈ 45% of audited)** |
| **Extractable (policy / spec / math / delete)** | **1,499 (≈ 37% of audited)** |
| Remainder (blank lines + already-counted comment debt) | ≈ 742 |

The 45% / 37% split is the headline. Even crediting every line not explicitly classified as "keep," **at most ~55% of `dom/` is plausibly DOM, and ~37% is provably not.** The true irreducible floor (see below) is *smaller* than the keep number, because several "keep" lines are comment debt the CLAUDE.md present-tense rule already condemns.

### tooMuchVerdict

**Eric is right — there is too much.** ~37% of audited `dom/` lines are policy, inert spec, or pure math wearing a DOM costume. The pattern is consistent and has an established precedent in this very tree: `MenuController` / `MenuNav` interaction policy was *already* pulled out of `dom/` into `js/runtime`, and `computeFlipTransform` / `computePlacement` / `computeListWindow` math was *already* pulled into `js/shared`. The files audited here are the ones where that same extraction was started but never finished — so a `WindowController`, a `DialogController`, the keyboard-broker registry, the pointer/marquee gesture machines, and several forked StyleObject tables still sit in the DOM backend. The single worst offender (`menu-surface.tsx`, 268 extractable lines) is a *second copy* of the `Menu` widget + menu recipe that already exist in `js/ui` — pure redundancy, not a DOM concern.

---

## Top extraction opportunities (ranked by extractable lines)

| # | File | Extract | What leaves | Where |
|---|---|---:|---|---|
| 1 | `dialog/menu-surface.tsx` | 268 | `MENU_STYLE`/`ITEM_STYLE`/indicator consts + `renderMenu` spec builder are a **verbatim fork** of `js/ui/recipes/menu.ts` + `js/ui/widgets/menu.tsx` (confirmed: both targets exist). Flyout flip/clamp math dup of `computePlacement`. Teardown ordering + nav-item activate/expand/hover semantics are controller policy. | `delete` (150+50), `js/shared` (18), `js/runtime` (50) |
| 2 | `renderer/widgets/window.tsx` | 167 | `close()` lifecycle state machine (the `WindowController` analog of `MenuController`); center/cascade placement math; persisted-geometry JSON codec; collapse/fade timing+easing as inert spec; `frame.tag="cb-window"` + `data-wm-drag` spec assembly; `WindowEntry` marshalling. | `js/runtime` (75+12), `js/shared` (14+28), `js/ui` (20+18) |
| 3 | `renderer/primitives-impl.ts` | 157 | `safeInvoke` throw-containment; HTML5 DnD preventDefault-ordering state machine; `camelToKebab`; `PROPERTY_ATTRS`/`FORM_VALUE_EVENTS` classification tables; form-value→app-value projection (same family as the already-extracted `projectEvent`); ~35 lines of essay comments. | `js/runtime` (7+18+12+6+2), `js/shared` (3+10), `delete` (35) |
| 4 | `renderer/renderer.ts` | 146 | `brokenAppFrame` is the **lone widget built with raw `createElement`** instead of an inert spec — belongs in `js/ui` as `BrokenAppFrame`; ErrorBoundary lifecycle ordering is Solid policy; `domNodeOps` duplicates `renderer-instance.ts`'s op table; ~40 lines of history/"verified-by" comments. | `js/ui` (25), `js/runtime` (70+13), `delete` (40) |
| 5 | `input/pointer-engine.ts` | 131 | Drag + marquee **gesture state machines** (threshold gate, click-vs-drag, hit-test loop) — pure policy over numbers fed by a thin seam; `snapToGrid`/`makeDragPoint`/`makeMarqueeRect`/`rectsIntersect` pure geometry; marquee band style string is inert spec. | `js/runtime` (55+40), `js/shared` (4+13+7+6), `js/ui` (6) |
| 6 | `dialog/dialog-host.tsx` | 109 | `settle()` resolve/teardown state machine + sheet-bookkeeping registry (= `DialogController`, the `MenuController` analog); the button-row/body/`winSpec` **inert spec** (a `Dialog` widget for `js/ui`); Escape/Enter key→action map; focus-intent decision. | `js/runtime` (13+14+8+9), `js/ui` (65) |
| 7 | `renderer/widgets/list-view.tsx` | 105 | `listRowStyle`/grid-background/header consts are inert StyleObjects (cite v1 css); grid column-count + spacer windowing **math** — same family as the already-shared `computeListWindow`/`computeGridWindow`. | `js/ui` (32+51), `js/shared` (22) |
| 8 | `dialog/sheet-host.ts` | 98 | `clamp`/`easeOutCubic` + layout constants; dim-rect, parent-slide, sheet-center, reveal-tween **math** (precedent: `window-flip.ts` lives in `js/shared`); the open→position→follow→teardown modality state machine. | `js/shared` (18+6+8+4+12), `js/runtime` (25) |

**Two pure barrels to delete outright:** `projection/index.ts` (6 lines, single consumer `dom/index.ts` already imports the 3 names by name — confirmed) and the same barrel re-listed under the renderer cluster. Fold the three projectors directly into `dom/index.ts`.

---

## The irreducible floor — what genuinely CANNOT leave `dom/`

Every entry below is backed by a *quoted real DOM op* from the inputs. These are the minimal browser backend. Files marked **irreducible** verdict are kept whole; the rest contribute only their seam lines.

| File / op | One-line reason it is DOM |
|---|---|
| `windowing/windows.ts` (280 keep) | Live `Map<string,HTMLElement>` el-registry + `doc.addEventListener` drag listeners + `e.composedPath()` shadow-pierce reads — all require live nodes. |
| `windowing/window-dom.ts` (156 keep) | `el.style.*` / `toggleAttribute` / `getBoundingClientRect` / scrim `addEventListener` — direct node mutation + the `e.target===scrim` identity check that can't run outside the handler. |
| `renderer/renderer-instance.ts` (39 keep) | `document.createElement`/`createTextNode`, `node.data=`, `insertBefore`/`removeChild`, `nodeType`/`parentNode` reads — the 5 leaf mutations Solid's reconciler drives. |
| `projection/event.ts` (46 keep) | `e instanceof MouseEvent/PointerEvent/WheelEvent/KeyboardEvent` host-type narrowing + `e.clientX`/`e.key` reads + `e.preventDefault()` proxy — cannot exist without a browser `Event`. |
| `projection/drag-payload.ts` (60 keep) | `dt.files`/`getData`/`setData`/`dt.dropEffect=` on live `DataTransfer`; captures OS `File` objects; `import('/legacy/external-drop.js')`. |
| `projection/draw-surface.ts` (24 keep) | `Reflect.get/apply` against a live `CanvasRenderingContext2D`; the `.canvas`-escape-proof frozen surface. |
| `input/viewport-engine.ts` (34 keep) | `globalThis.innerWidth/innerHeight` layout read + `resize` listener — already at the floor. |
| `input/pointer-engine.ts` (75 keep) | `hostWindow.addEventListener("pointermove"/...)`, `doc.createElement` marquee band, raw `PointerEvent.clientX/pointerId` sanitization. |
| `input/keyboard-engine.ts` (50 keep) | The one capture-phase `addEventListener("keydown",…,true)`, `e.preventDefault()/stopImmediatePropagation()`, `document.activeElement` read. |
| `renderer/primitives-impl.ts` (150 keep) | `addEventListener` per event branch, `setPointerCapture`/`focus`/`getBoundingClientRect`, `getContext('2d')`, `instanceof HTMLSelectElement/...` narrowing, `Reflect.set(el,…)`. |
| `renderer/renderer.ts` (45 keep) | `document.createElement`/`appendChild`/`document.body.appendChild` for `mountInBody`; `removeChild` of the broken subtree; `layer.firstElementChild instanceof HTMLElement`. |
| `renderer/widgets/window.tsx` (145 keep) | `setMountHook(...wireWindow(el,…))`, `el.querySelector('[data-chrome=…]')` + listeners, `void body.offsetHeight` forced reflow, `requestAnimationFrame` fade commit, `localStorage` I/O seam. |
| `renderer/widgets/list-view.tsx` (60 keep) | `el.offsetParent`+`getComputedStyle` inset climb, `el.clientHeight/clientWidth`, `scroll` listener, `ResizeObserver` — virtualization MUST measure live layout. |
| `dialog/menu-surface.tsx` (230 keep) | `mountInBody`, `getBoundingClientRect` placement measure, `el.style.left/top=`, per-row `pointerenter/leave/down` listeners, `data-state`/`data-open` writes. |
| `dialog/dialog-host.tsx` (100 keep) | `createElement`+`attachShadow`, `adoptResetSheet`+emotion inject, capture-phase `keydown`, `shadow.querySelector('input,textarea')`+`.focus()/.select()`. |
| `dialog/sheet-host.ts` (55 keep) | `hostEl` lookup, `body.inert=`, `getBoundingClientRect`/`offsetWidth`, `requestAnimationFrame(sync)`, `performance.now()` — the slide follow-loop's node writes. |
| `dialog/menu-keyboard-nav.ts` (148 keep) | `el.addEventListener('mousemove',…)`, `el.dataset.state=` highlight writes, `scrollIntoView({block:'nearest'})`. |
| `surfaces/visual-manager.ts` (45 keep) | `createElement('canvas')`, `document.body.appendChild`, `devicePixelRatio`, `ResizeObserver`, `document.querySelector('[data-desktop-grid]')`. |
| `renderer/emotion-css.ts` (8) / `global-emotion.ts` (18) / `base-sheets.ts` (15) | `createInstance({container: shadowRoot/document.head})` emotion sheet binding, `new CSSStyleSheet`+`root.adoptedStyleSheets=`, `fetch(reset.css)` — all bind styling to a live document. |
| `renderer/host-hooks.ts` (6) | `MountHook = (el: HTMLElement)=>void` WeakMap value is a host-element callback (window-manager wiring). *(But: registry mechanism is genericizable — see backlog.)* |
| `dialog/menu-host.tsx` (29) | Thin platform binding seam (`domPlatform.menu` entry) — glue, not extractable, but also not owning DOM. |

---

## Caveats on the "irreducible" claims (rejected / downgraded)

These were re-checked against quoted ops; I am **not** crediting them as pure irreducible:

- **`renderer.ts` keep=45 is inflated.** ~40 of its kept lines are history/"Belt-and-suspenders"/"verified-by-errorboundary-e2e.mjs" narration that the CLAUDE.md present-tense rule mandates deleting, and `brokenAppFrame` (~25 lines) is a widget that should be an inert spec in `js/ui`, not raw `createElement`. The genuine DOM floor here is closer to ~20 lines (`mountInBody` + the one broken-subtree `removeChild`).
- **`host-hooks.ts` "irreducible"** rests only on `MountHook`'s `HTMLElement` value type. The WeakMap registry mechanism is realm-agnostic security plumbing; only the element binding is host. Downgraded to "genericize to `js/shared`, leave the `HTMLElement` binding host-side" — it is not a 33-line DOM unit.
- **`menu-keyboard-nav.ts` keep=148 is inflated.** The `el.dataset.state=` writes and `scrollIntoView` are irreducible, but the highlight-state *precedence* (highlighted overrides current/open) duplicates `menuItemRecipe`'s `itemState` in `js/ui`, and the snapshot+restore decision is policy. ~24 lines should leave.
- **`renderer-instance.ts` is genuinely irreducible** (the 5 leaf mutations) — but its `domNodeOps` table is duplicated by `renderer.ts`. Not extractable *out* of DOM, but the duplication is a defect: one op table, not two.
- Both `projection/index.ts` and its renderer-cluster restatement are **pure barrels with zero DOM** — accepted as delete-or-merge, not irreducible.

---

## Ranked extraction backlog

1. **DELETE the `menu-surface.tsx` recipe/builder fork (~200 lines).** Re-use `js/ui/recipes/menu.ts` + `js/ui/widgets/menu.tsx`; carry the `_mount` row-capture via `setMountHook` at the call site. Single biggest win; pure redundancy.
2. **Extract `WindowController` + `DialogController` to `js/runtime`** (window.tsx close-state-machine 75 + dialog settle/sheet 27). Mirrors the existing `MenuController`; the DOM files keep only fade/remove/focus seams.
3. **Extract the pointer drag + marquee gesture machines to `js/runtime`** (~95 lines). The seam feeds `(pointerId,x,y)` tuples; the policy decides drag-vs-click/threshold/hit-test.
4. **Extract the keyboard-broker registry + dispatch ordering to `js/runtime`** (~87 lines). Handler stack + per-window Map + focus-priority dispatch; the seam keeps the one capture listener + `preventDefault`.
5. **Move all StyleObject/spec tables to `js/ui`** (list-view ~83, dialog spec 65, menu band/window animation specs, `brokenAppFrame` 25). Inert spec must not live in the DOM backend per CLAUDE.md emotion-only rule.
6. **Move pure math to `js/shared`** (sheet-host tween/clamp ~48, window placement+codec ~42, pointer geometry ~30, list grid windowing 22, `camelToKebab`, drag effect/dropEffect maps). Precedent: `window-flip.ts`, `popover-placement.ts`, `list-window.ts` already there.
7. **Unify the two DOM-node-op tables** (`renderer.ts` `domNodeOps` vs `renderer-instance.ts` `createRenderer` ops) into one source of the 5 leaf mutations.
8. **Delete both projection barrels**; fold the 3 projectors into `dom/index.ts`.
9. **Genericize `host-hooks.ts`** WeakMap to `js/shared`, leaving only the `HTMLElement` binding host-side.
10. **Strip ~150+ lines of history/lessons/"verified-by" comments** across renderer.ts, primitives-impl.ts, base-sheets.ts, projection/* — collapse to TSDoc on exports (CLAUDE.md present-tense rule).

---

## Full file table (grouped by cluster)

### Cluster: `renderer/` (+ projection barrel)

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `renderer/renderer.ts` | 191 | 45 | 146 | mostly-extractable | ErrorBoundary lifecycle→runtime; `brokenAppFrame`→ui; node-op dup→runtime; comments→delete |
| `renderer/primitives-impl.ts` | 307 | 150 | 157 | mostly-extractable | `safeInvoke`/DnD machine/form-projection→runtime; `camelToKebab`/attr-tables→shared; comments→delete |
| `renderer/emotion-css.ts` | 27 | 8 | 13 | irreducible | `CSSObject` type→ui; comments→delete |
| `renderer/global-emotion.ts` | 43 | 18 | 19 | irreducible | comments→delete (real code ~10 lines) |
| `renderer/base-sheets.ts` | 49 | 15 | 27 | irreducible | the CSS-model essay→delete |
| `renderer/host-hooks.ts` | 33 | 6 | 26 | mostly-extractable | WeakMap registry→shared (genericize); security narration→delete |
| `renderer/renderer-instance.ts` | 45 | 39 | 6 | irreducible | comments→delete; unify op table w/ renderer.ts |
| `projection/index.ts` | 6 | 0 | 6 | delete-or-merge | fold into `dom/index.ts` |

### Cluster: `projection/` (host→compartment membrane)

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `projection/draw-surface.ts` | 62 | 24 | 22 | mostly-extractable | `CANVAS_METHODS`/`CANVAS_PROPS` allow-lists→ui (dedup w/ `DrawSurface` type); doc dup→delete |
| `projection/event.ts` | 54 | 46 | 8 | irreducible | SynthEvent default table→ui (partial) |
| `projection/drag-payload.ts` | 89 | 60 | 29 | mostly-extractable | `EFFECT_ALLOWED_MAP`/`DROP_EFFECT_MAP` validation→shared; descriptor shape→ui; doc dup→delete |
| `projection/index.ts` | 6 | 0 | 6 | delete-or-merge | fold into `dom/index.ts` |

### Cluster: `input/` (pointer / keyboard / viewport)

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `input/pointer-engine.ts` | 269 | 75 | 131 | mostly-extractable | drag+marquee state machines→runtime; snap/drag-point/marquee-rect/AABB→shared; band style→ui |
| `input/keyboard-engine.ts` | 190 | 50 | 87 | mostly-extractable | handler-stack + window-Map + dispatch ordering + `isTextInput` predicate→runtime |
| `input/viewport-engine.ts` | 37 | 34 | 3 | irreducible | already at floor |

### Cluster: windowing + dialog/sheet + surfaces

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `dialog/sheet-host.ts` | 153 | 55 | 98 | mostly-extractable | clamp/ease/dim-rect/slide/center/tween math→shared; follow-loop modality→runtime |
| `surfaces/visual-manager.ts` | 104 | 45 | 31 | mostly-extractable | mutual-exclusion lifecycle + z-band + grid-hide decision→runtime |
| `windowing/window-dom.ts` | 159 | 156 | 3 | irreducible | (slideTo CSS string sliver only) |
| `windowing/windows.ts` | 294 | 280 | 14 | irreducible | `dragKeyFromPath` priority rule→runtime (only if 2nd caller appears) |

### Cluster: `renderer/widgets/`

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `renderer/widgets/window.tsx` | 572 | 145 | 167 | mostly-extractable | close-state-machine + WindowEntry→runtime; placement+codec math→shared; spec assembly + anim consts→ui |
| `renderer/widgets/list-view.tsx` | 383 | 60 | 105 | mostly-extractable | row/grid/header StyleObjects→ui; grid windowing math→shared |

### Cluster: `dialog/` (menu + dialog host)

| File | Total | Keep | Extract | Verdict | What to extract → where |
|---|---:|---:|---:|---|---|
| `dialog/menu-surface.tsx` | 580 | 230 | 268 | mostly-extractable | style consts + `renderMenu` fork→DELETE (dup of `js/ui`); flyout placement→shared; teardown+nav semantics→runtime |
| `dialog/menu-host.tsx` | 29 | 29 | 0 | irreducible | thin platform binding (glue, not DOM) |
| `dialog/menu-keyboard-nav.ts` | 172 | 148 | 24 | mostly-extractable | initial-active rule + highlight precedence/restore→runtime |
| `dialog/dialog-host.tsx` | 211 | 100 | 109 | mostly-extractable | settle state-machine + sheet registry + key map + focus-intent→runtime; button-row/body/winSpec→ui (Dialog widget) |
