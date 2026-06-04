# Task #50 — Menus + Dialogs + Popups Migration Plan

Bring menus, dialogs, and popups to the settled north-star shape (chrome =
privileged SES compartments + elevated caps + ONE renderer; emotion-only; inert
projection; machine-id keys; no DOM-lib types in `pc-os` exports), close the
chrome-parity-audit **menus-chrome** cluster (rows 113–127) + the window-lifecycle
**sheet/scrim** rows (54–56), and bring back v1 "sheets" (parented dialogs).

Driven from v1 source (`legacy/menu.js`, `legacy/menu-triangle.js`,
`legacy/document-window.js:150–202`, `legacy/window-manager/dialog-host.js:76–178`,
`css/cb-menu.css`, `css/cb-dialog.css`) against the v2 engine
(`menu-host.ts`, `dialog-host.ts`, `popup-registry.ts`, `popover-placement.ts`,
`window-dom.ts`, `documents.ts`).

---

## 0. Open-question resolutions (decisions, not options)

All open questions from the four research inputs are resolved here, choosing
**most-correct, forward-only** (no compat shims). The rest of the plan assumes
these.

| # | Question | Decision | Why |
|---|---|---|---|
| Q1 | Submenu data model: `items: MenuEntry[]` static vs `() => MenuEntry[] \| Promise<MenuEntry[]>` lazy | **`MenuItem.items?: MenuEntry[] \| (() => MenuEntry[] \| Promise<MenuEntry[]>)`** — support lazy, matching v1 `menu.js:127` (`Promise.resolve(typeof it.items === 'function' ? it.items() : it.items)`). Drop the visual-only `submenu?: boolean` flag — presence of `items` IS the submenu marker. | v1 Recents is built eagerly today but the lazy form is the v1 contract and is data-only across the membrane (the thunk returns a plain `MenuEntry[]`; no DOM, no host object). Keeping the boolean would be a dual path — forbidden. |
| Q2 | Submenu rendering: nested inline ElementSpec vs imperative second `mountInBody` flyout | **Imperative second-floater, host-realm**, depth-indexed stack mirroring v1's `stack[]`. The compartment-passed spec stays FLAT (a row carries `items` data only); the host opens a flyout via a recursive `openMenuAt`-internal call positioned against the parent row's realized rect. | The inert spec cannot express "absolutely position this child relative to a parent row's measured rect" without a host measurement step — so the flyout MUST be host-driven. This also reuses placement (`computePlacement` `right-start` flip) + the popup-registry parent chain unchanged. |
| Q3 | Safe-zone triangle timing: from `openMenuAt` after placement vs from the hover handler | **From the flyout-open path inside `menu-host`**, right after the flyout's `getBoundingClientRect` is read for placement (the host already measures there). `beginSafeZone({submenuRect, parentMenuRect, cursorX, cursorY})` takes plain rects (no DOM). | The host owns both rects post-placement; the triangle math is pure (ported `menu-triangle.js`). Keeping it host-side keeps every DOM/geometry concern out of the inert layer. |
| Q4 | `openDocumentMenu` location | **A host capability `openDocumentMenu(args)` on `pc-os/documents`** (`js/runtime/capabilities/documents.ts`), NOT a new boot file and NOT in a compartment. `documents.ts` already wraps the dangerous vfs ops (move/copy/remove) host-side and is already in the **base** module map. | The canonical builder needs host-side state (recents, path resolution via `currentPath`, writability) — all already in `documents.ts`. One module owns the document data + its canonical menu. App passes `{x, y}` scalars + machine ids, never a DOM anchor. |
| Q5 | Undo/Redo surface | **A `history?: HistoryHooks` field on `DocumentConfig`** where `HistoryHooks = { canUndo(): boolean; undo(): void; canRedo(): boolean; redo(): void }` — all plain-data callbacks (no DOM args). The builder reads `canUndo()/canRedo()` live when the menu opens (v1 reads `win._history` live). | v1's `win._history` is a host object hung on the DOM node; v2 has no DOM node to hang it on. A config field of inert callbacks is the forward shape — the compartment owns its history engine and exposes the predicate/action closures. |
| Q6 | Sheet parent-slide ownership: direct style write vs WM capability | **A new WM capability `slideWindowTo(instanceKey, {left, top}, durationMs)`** in `js/runtime/capabilities/windows.ts` (host realm) — the chrome compartment / WM owns window geometry; the sheet host calls this seam, never writes `parentWin.style` directly. The rAF glue that tracks the parent each frame lives host-side in a new `sheet-host.ts`, reading the parent rect via the existing key→el map (`windows.ts`), never crossing the membrane. | Geometry is owned by the WM (north star: ONE renderer, WM owns layout). A direct `parentWin.style` write would re-establish a second geometry owner. The instanceKey is the stable identity; `windows.ts` resolves it to the el host-side. |
| Q7 | Scrim-click dismiss hook | **Add `onDismiss?: () => void` to `ModalEntry`** (WM `pushModal`), threaded to `createScrim` which calls it on `mousedown` instead of only `swallow()`. The dialog host passes `onDismiss: () => settle(cancelValue)` through `Window`'s modal config. | The scrim is host-DOM-only; the dismiss callback is a host closure. No DOM ref crosses the membrane. Adding it to `ModalEntry` (not bypassing the WM with a raw listener) keeps the WM the single scrim owner — no leaked el. |
| Q8 | Modal z-band below taskbar | **Add a dedicated modal-scrim band: `Z.modalScrim` ≥ `Z.taskbar` (e.g. 1100)** applied ONLY to true desktop modals (parentKey null), NOT sheets or popovers. Sheets keep parent-z (they sit over their own window, below chrome). | v1 native `<dialog>` top-layer covers everything incl. taskbar. A blanket `Z.modal > Z.taskbar` would also push sheets/popovers over chrome (wrong). A modal-only band matches v1 desktop-modal behavior without disturbing sheet/popover stacking. |
| Q9 | Disabled-item color, header border-top, 8px clamp + max-height — placement of the math | **Disabled color + header border-top: fix in `menu-host.ts` style constants** (single source of truth for the floating engine). **8px pad: change `computePlacement` `pad` default-at-call-site to 8 in `menu-host.ts`** (keep `popover-placement.ts` default 4 for generic popovers). **Max-height + overflow-y: a new pure return field `maxHeight?: number` from `computePlacement`** (placement math stays pure; it receives the viewport and returns the capped height when the menu can't fit either side), applied to `contentEl.style.maxHeight` + `overflowY: auto` in `menu-host.ts`. | Keeps placement pure + headless-testable (the cap is a math result, not a DOM op); the menu-specific 8px clamp is a call-site arg, not a global default change. |
| Q10 | Duplicate menu impl (`menu-host.ts` imperative vs `menu.tsx`/`context-menu.tsx` declarative) | **Keep both, converge their style constants.** `menu-host.ts` remains the imperative floating engine (it MUST own placement/keyboard/flyout wiring against realized els); `menu.tsx`/`context-menu.tsx` stay the gallery declarative builders. Fix the disabled-color + header-border + indicator divergences in BOTH so they render identically; do NOT refactor the engine to compose the widget (the engine needs the realized els it builds itself). | The engine is intrinsically imperative (post-mount `buildNavItems`, flyout positioning). Forcing it through the declarative widget buys nothing and adds an unwrap step. Converging the style constants (the actual parity gap) is the fix. |
| Q11 | `DialogButton.onClick: (e: MouseEvent) => void` in gallery `dialog.tsx` | **Change to `onClick?: () => void`** in `js/ui/widgets/dialog.tsx`. Even though the gallery path never crosses the membrane, a `MouseEvent` in a shared `js/ui` widget type is a latent DOM-type leak the moment anyone wires it to a real handler. Forward-fix it. | "No DOM-lib types in shared/compartment-facing signatures." The gallery is `js/ui` (shared inert), so its types must stay DOM-free. |
| Q12 | `pc-os/menu` / `pc-os/dialog` base vs elevated; `openDocumentMenu` placement | **Keep `pc-os/menu` + `pc-os/dialog` in the BASE map** (every app opens menus/dialogs — intentional). **`openDocumentMenu` lives on the already-base `pc-os/documents`** — every document app needs it; it is not chrome-privileged. The builder calls `openMenuAt` directly host-side with an explicit `ownerWindow: instanceKey` param (passed by the app), NOT reading `activeWindow()` — the document window IS the owner. | Document apps are unprivileged apps. The owner is unambiguous (the clicked doc window), so pass it explicitly rather than guessing via `activeWindow()`. |

---

## 1. TARGET ARCHITECTURE

The v2 split is already correct in *shape* — apps/chrome call inert facades, the
host realizes. This migration deepens that shape for the deferred features. After
#50:

### Layer map (where each concern lives)

| Concern | Layer | File | Realm | Crosses SES? |
|---|---|---|---|---|
| Canonical `MenuEntry` union (+ `items` for submenus, `indicator` for radio/check) | Shared inert spec | `js/ui/widgets/menu.tsx` | shared (no DOM) | data IN |
| Declarative gallery builders (`Menu`, `ContextMenu`, `Dialog`, `Popover`) | Shared inert spec | `js/ui/widgets/{menu,context-menu,dialog,popover}.tsx` | shared (no DOM) | — (gallery) |
| Style recipes (menu panel/header/sep/item, dialog button) | Shared inert data | `js/ui/recipes/{menu,dialog}.ts` | shared (no DOM) | — |
| **Menu floating engine** (build rows → mountInBody → placement → keyboard → registry → **flyout stack** + **safe-zone triangle**) | Host realizer | `js/runtime/renderer/menu-host.ts` | host (DOM) | callbacks OUT |
| Safe-zone triangle math | Host (pure) | `js/runtime/renderer/menu-triangle.ts` (NEW) | host (no DOM at load) | — |
| Placement math (+ `maxHeight` return for over-tall menus) | Host (pure) | `js/runtime/renderer/popover-placement.ts` | host (no DOM) | — |
| Keyboard nav (ArrowRight `expand` now WIRED; ArrowLeft `onLeft` collapse) | Host | `js/runtime/renderer/menu-keyboard-nav.ts` | host (DOM refs, broker projection) | — |
| Popup cascade (parent chain for flyouts already supported) | Host (pure coordination) | `js/runtime/boot/popup-registry.ts` | host (no DOM at load) | — |
| **Dialog engine** (build Window spec → mountWidget → Enter/Esc → settle) + **scrim-click dismiss** | Host realizer | `js/runtime/boot/dialog-host.ts` | host (DOM) | inert body IN, primitive OUT |
| **Sheet (parented) dialog glue** (rAF parent-track + slide via WM cap) | Host realizer | `js/runtime/boot/sheet-host.ts` (NEW) | host (DOM) | — |
| Modal/sheet scrim creation (+ `onDismiss`, sheet color/region/slide) | Host | `js/runtime/chrome-host/window-manager/window-dom.ts` | host (DOM) | — |
| Modal registry (+ `onDismiss` field, `slideWindowTo` cap, modal-scrim z-band) | Host | `js/runtime/chrome-host/window-manager/index.ts`, `focus-stack.ts`, `capabilities/windows.ts` | host (DOM) | — |
| `pc-os/menu` facade (`openMenu`, `openContextMenu`) | Compartment-facing cap | `js/runtime/capabilities/menu.ts` | host (browser-only) | yes — boundary |
| `pc-os/dialog` facade (`alert`/`confirm`/`prompt`/`custom`) | Compartment-facing cap | `js/runtime/capabilities/dialog.ts` | host (browser-only) | yes — boundary |
| **`pc-os/documents.openDocumentMenu`** (NEW canonical doc-menu builder) | Compartment-facing cap | `js/runtime/capabilities/documents.ts` | host (browser-only) | yes — boundary |

### Thin host realizer — residual responsibilities

The host realizer (the `realize`/`mountInBody`/`mountWidget` seam) keeps exactly
these DOM-touching jobs, and no spec-decision logic:

1. **Body-mount float layer** — `mountInBody(spec)` (`renderer.ts:237`) makes the
   `position:fixed; z-index:110000` wrapper for menus (and now flyouts). One per
   floater; the menu engine sets `left/top` after measuring.
2. **Raw DOM events** — keyboard broker projection (`KeyEvent`, never raw
   `KeyboardEvent`), pointer enter/leave/down on realized menu rows (host-side
   only; never forwarded to compartments), `document` capture listeners for
   Esc/Enter (dialog) and Esc/click-outside (popup-registry triggers).
3. **Scrim** — `createScrim` makes/sizes/colors the pointer-blocking element and
   now calls `onDismiss` on `mousedown`. Sheet scrim sizes to parent BODY only.
4. **rAF geometry glue** — the sheet host tracks the parent rect each frame
   (reads `windows.ts` key→el rect), positions the sheet + dim; the slide goes
   through `slideWindowTo` (WM cap), never a direct `parentWin.style` write.
5. **Measurement → math hand-off** — reads `getBoundingClientRect()` and hands
   plain rects to the pure `computePlacement` / `beginSafeZone`; applies the
   returned `{x, y, maxHeight}` to inline style.

Everything the realizer does is **derive DOM from inert spec + plain math
results**. No menu/dialog *content* or *structure* decision lives in the
realizer — that comes in as `MenuEntry[]` / `WidgetTree` from the caller.

### Justification against the north star

- **Chrome = compartments + elevated caps + ONE renderer.** Menus/dialogs are
  *base* caps (all apps + chrome use them), realized by the same single renderer
  (`realize`/`mountInBody`). No second rendering path is introduced; flyouts are
  additional `mountInBody` calls through the same seam.
- **Emotion-only.** Every new style (flyout panel, indicator glyph, sheet scrim
  color, disabled-text color, header border-top) is an emotion `StyleObject` /
  inline-style write — no `cb-*`/`px-*` class, no v1 sheet adoption. The radio/
  check indicator uses `maskImage: url(<svg>)` + `background: currentColor`
  (the Icon-widget pattern), never a `px-radio` class.
- **Inert projection.** Submenu children cross as plain `MenuEntry[]` data (or a
  thunk returning the same). The doc-menu anchor crosses as `{x, y}` scalars
  (already what `onTitleClick`'s projected `SynthEvent` delivers — `clientX`/
  `clientY` anchored to the title-button bottom-left). History hooks cross as
  plain `() => boolean` / `() => void` closures. No `MouseEvent`, `Element`,
  `KeyboardEvent`, or `HTMLElement` crosses in either direction.
- **Machine-id keys.** Popup records key on `menu-${seq}` ids; the flyout parent
  chain keys on those ids; the doc-menu owner is the window `instanceKey` (a
  machine id), never a title string. Sheets parent on the parent window's
  `instanceKey`. Recents dedup keys on path (a stable id), not basename label.
- **No DOM-lib types in `pc-os` exports.** `openDocumentMenu(args)` takes
  `{ x: number; y: number; ownerWindow: string; config: DocMenuConfig }` —
  all scalars + plain-data config + inert callbacks. `HistoryHooks` is
  DOM-free. `MenuItem.items` is `MenuEntry[] | (() => …)`. The `DialogButton`
  gallery type drops its `MouseEvent`.

**Forward-only:** the `submenu?: boolean` visual flag is DELETED (replaced by
`items` presence); `menu-host.ts:97-101` `ITEM_DISABLED` opacity is REPLACED with
text-color dim (not kept alongside); the per-app `openTitleMenu` in
`text/index.tsx` is DELETED and replaced with a call to
`docs.openDocumentMenu(...)`. No dual paths.

---

## 2. V1-PARITY CONTRACT

Every v1 menu/dialog/sheet/doc-menu behavior → WILL-IMPLEMENT (this migration) or
DEFERRED (named rationale + later task). Covers the full menus-chrome cluster
(audit rows 113–127) + window-lifecycle sheet/scrim rows (54–56). Silent omission
forbidden.

### Menus

| # | v1 behavior | Verdict | Note / deferral target |
|---|---|---|---|
| M1 | Submenu flyouts: hover-open w/ 200ms `HOVER_OPEN_DELAY_MS` grace (`menu.js:147`) | **WILL-IMPLEMENT** | Slice B |
| M2 | Triangle safe-zone: `beginSafeZone`/`safeOpen`/`cancelPending`, `pointInTriangle`, 300ms deferred-if-inside (`menu-triangle.js`) | **WILL-IMPLEMENT** | Slice B |
| M3 | Submenu pointerdown-immediate open (`menu.js:153-158`) | **WILL-IMPLEMENT** | Slice B |
| M4 | Leaf-row hover closes sibling flyout via safe-zone (`menu.js:163-165`) | **WILL-IMPLEMENT** | Slice B |
| M5 | ArrowRight → `expand()` open flyout (`menu-keyboard-nav.ts:expand` slot, currently omitted) | **WILL-IMPLEMENT** | Slice B (wire `expand` in `buildNavItems`) |
| M6 | ArrowLeft → collapse flyout (`onLeft` at depth>0, not consumed at root) | **WILL-IMPLEMENT** | Slice B |
| M7 | `.is-open` parent-row accent tint while flyout open (`css/cb-menu.css:119-133`) | **WILL-IMPLEMENT** | Slice B |
| M8 | `.safe-zone-active` sibling-hover suppression (`css/cb-menu.css:48-50`) | **WILL-IMPLEMENT** | Slice B |
| M9 | Lazy `items` (`() => items` / Promise) resolution (`menu.js:127`) | **WILL-IMPLEMENT** | Slice A (type) + Slice B (resolve) |
| M10 | Radio indicator: `circle.svg`(0.35)/`radio-on.svg`(1.0), flex space-between (`cb-menu.css:64-103`) | **WILL-IMPLEMENT** | Slice C |
| M11 | Check indicator: `checkbox.svg`(0.45)/`checkbox-on.svg`(1.0) (`cb-menu.css:64-103`) | **WILL-IMPLEMENT** | Slice C |
| M12 | `.is-current` accent bg + trailing check mask (`cb-menu.css:51`) | **MATCHED** (already in `menu-host.ts:81-95`) | — verify only |
| M13 | Disabled item: text-only dim `color: rgb(var(--c-fg)/0.35)`, NOT whole-row opacity (`cb-menu.css:109-113`) | **WILL-IMPLEMENT** | Slice A (fix `ITEM_DISABLED`) |
| M14 | Header `border-top` on `:not(:first-child)` (`cb-menu.css:34-36`) | **WILL-IMPLEMENT** | Slice A (fix `HEADER_STYLE`) |
| M15 | Off-screen: choose side w/ more room (`menu.js:254-302`) | **MATCHED** (opposite-flip in `computePlacement`) | — verify only |
| M16 | Off-screen: `max-height` + `overflow-y:auto` fallback for over-tall menus | **WILL-IMPLEMENT** | Slice A (`maxHeight` return) |
| M17 | 8px `EDGE_MARGIN` final clamp (`menu.js`) | **WILL-IMPLEMENT** | Slice A (pad=8 at menu call site) |
| M18 | Open anim scale(0.94)→scale(1)+opacity, 100ms; close reverse (`cb-menu.css:23-26`) | **MATCHED** (`menu-host.ts:59-68,250-265`) | — verify only |
| M19 | Separator 1px / 2px margin (`cb-menu.css`) | **MATCHED** (`menu-host.ts:109-115`) | — verify only |
| M20 | Keyboard: ArrowUp/Down/Home/End/Enter/Space/Esc/Tab/typeahead (`context-menu-keyboard.js`) | **MATCHED** (`menu-keyboard-nav.ts`) | — verify only |
| M21 | `labelStyle` per-row inline (cb-select font preview) (`menu.js:114-116`) | **DEFERRED** → backlog "cb-select font-picker port" (no v2 cb-select consumer yet; add when Select widget is ported) |

### Dialogs + sheets

| # | v1 behavior | Verdict | Note / deferral target |
|---|---|---|---|
| D1 | Modal dialog = Window(modal) + scrim + center + Enter/Esc → resolve | **MATCHED** (`dialog-host.ts`) | — verify only |
| D2 | Scrim-click (mousedown on scrim) → cancel/dismiss (`dialog-host.js:40-43,86`) | **WILL-IMPLEMENT** | Slice D (audit row 54) |
| D3 | Modal z above taskbar (native `<dialog>` top-layer) (audit row 55) | **WILL-IMPLEMENT** | Slice D (`Z.modalScrim` band) |
| D4 | Sheet (parented) dialog: attach to active window, body dim, no titlebar | **WILL-IMPLEMENT** | Slice E |
| D5 | Sheet scrim `rgb(var(--c-fg)/0.18)` over parent BODY only (not titlebar), 140ms (`cb-dialog.css:170-178`, audit row 56) | **WILL-IMPLEMENT** | Slice E |
| D6 | Sheet parent-slide 180ms ease-out to make room; slide back on close (`dialog-host.js:108-152`) | **WILL-IMPLEMENT** | Slice E (`slideWindowTo`) |
| D7 | Sheet rAF glue: track parent each frame, drag-follow (`dialog-host.js:syncGeom`) | **WILL-IMPLEMENT** | Slice E (`sheet-host.ts`) |
| D8 | Sheet parent body `inert=true` while sheet open (`dialog-host.js`) | **WILL-IMPLEMENT** | Slice E |
| D9 | Sheet `MutationObserver`: parent removed → dismiss (`dialog-host.js:170`) | **MATCHED-equivalent** via popup/WM cascade — sheet is a child Window; `closeOwnedByWindow`/cluster cascade closes it when parent closes. Slice E wires the sheet as a lifecycle child (parentKey). | — (no MutationObserver needed; WM owns parent-close) |
| D10 | Dialogs default to SHEET on the active window (desktop-modal only when no active window / mobile) (`dialog.js:65-69`) | **WILL-IMPLEMENT** | Slice E (the facade resolves active window → sheet) |
| D11 | One dialog per target (`parentWin._cbSheet?.reject()` / `screenDialog.reject()`) (`dialog.js:71-73`) | **WILL-IMPLEMENT** | Slice E (per-instanceKey + per-screen slot; opening cancels prior) |
| D12 | Mobile → always full-screen modal, never sheet (`dialog.js`) | **DEFERRED** → backlog "mobile chrome pass" (no mobile-attribute plumbing in v2 chrome yet; the sheet/modal split lands desktop-correct, mobile override added in the mobile pass) |
| D13 | Dialog button look `.cb-dialog-btn` 15px/3px-16px/72px-min + `.primary` accent (`cb-dialog.css`) | **MATCHED** (`dialogButtonRecipe`) | — verify only |
| D14 | Body padding 16/16/18, font 17px (`cb-dialog.css`) | **MATCHED** (`dialog-host.ts:108-111`) | — verify only |
| D15 | Auto-focus first input/textarea else OK button (`dialog.js`) | **MATCHED** (`dialog-host.ts:161-178`) | — verify only |
| D16 | Backdrop fade-in 120ms (`dialog-host.js`) | **MATCHED** (`window-dom.ts:99`) | — verify only |

### Document menu (canonical builder)

| # | v1 behavior | Verdict | Note / deferral target |
|---|---|---|---|
| DM1 | Host-owned `openDocumentMenu(win, cfg, anchor)` canonical builder (`document-window.js:150-202`) | **WILL-IMPLEMENT** | Slice F (`pc-os/documents.openDocumentMenu`) |
| DM2 | Order: New / Open… / Recents-submenu / sep / [Undo/Redo + sep] / Save…(draft) or Move…(saved) / Export / Duplicate / extraMenuItems | **WILL-IMPLEMENT** | Slice F |
| DM3 | Recents as a SUBMENU parent (disabled when empty), basename rows → `open(p)` (`document-window.js:160-167`) | **WILL-IMPLEMENT** | Slice F (needs Slice B submenus) |
| DM4 | Undo/Redo (gated on history hooks; live `canUndo/canRedo` disabled state) (`document-window.js:174-180`) | **WILL-IMPLEMENT** | Slice F (`DocumentConfig.history`) |
| DM5 | Save… for drafts (disabled if no path) (`document-window.js:182`) | **WILL-IMPLEMENT** | Slice F |
| DM6 | Move… for saved docs (disabled if !writable) → directory picker → `vfs.move` (`document-window.js:184`) | **WILL-IMPLEMENT** | Slice F (`documents.move()` already wraps `vfsMove`) |
| DM7 | Exactly one unconditional separator after Recents (no double-sep) (`document-window.js:168`) | **WILL-IMPLEMENT** | Slice F (canonical builder fixes topology) |
| DM8 | Duplicate (disabled if no path) (`document-window.js:190`) | **WILL-IMPLEMENT** | Slice F |
| DM9 | Export item via `buildExportMenuItem` (PDF + per-app) (`document-window.js:188-189`) | **WILL-IMPLEMENT (item + hook)** | Slice F adds the `exporter?` config field + Export item; the **PDF render pipeline itself is DEFERRED** → backlog "doc export pipeline" (no v2 exporter exists for any app yet — the item appears only when `cfg.exporter` is set, which no current app sets, so this is correctly a no-op-until-an-app-opts-in hook, matching v1's "absent → no item") |
| DM10 | `extraMenuItems(win)` per-app extension hook (`document-window.js:194-200`) | **WILL-IMPLEMENT** | Slice F (`DocumentConfig.extraMenuItems`) |
| DM11 | Anchor at `{x: rect.left, y: rect.bottom}` of the title button (`document-window.js:201`) | **MATCHED** — `onTitleClick`'s projected `SynthEvent` already delivers `clientX=rect.left, clientY=rect.bottom` (`window.tsx:1292`) | — (app passes those scalars to `openDocumentMenu`) |

**Counts: WILL-IMPLEMENT = 35, DEFERRED = 3** (M21 cb-select font preview;
D12 mobile full-screen override; DM9 PDF render pipeline — the menu item/hook
IS implemented, only the converter is deferred). MATCHED-already = 11 (verify only).

---

## 3. IMPLEMENTATION SEQUENCE

Six dependency-ordered slices. **Slices marked ⚠ BOUNDARY touch the SES
membrane — Eric re-verifies those himself** (new crossing → escape probe
required). Each slice is a completable workflow unit.

### Slice A — Menu style/placement parity (NO submenus) ⚠ no boundary

Pure host-realm parity fixes; unblocks everything else by getting the flat menu
pixel-correct first.

- **Files:** `js/runtime/renderer/menu-host.ts`, `js/runtime/renderer/popover-placement.ts`, `js/ui/widgets/menu.tsx` (drop `submenu?: boolean`; add `items?` type — see Slice A type note), `js/ui/widgets/dialog.tsx` (Q11: `DialogButton.onClick` → `() => void`).
- **Changes:**
  - `ITEM_DISABLED`: `{ color: "rgb(var(--c-fg) / 0.35)", cursor: "var(--cursor-default)", pointerEvents: "none" }` — drop `opacity: 0.4` (M13).
  - `HEADER_STYLE`: add `"&:not(:first-child)": { borderTop: "1px solid rgb(var(--c-accent) / 0.4)" }` (M14).
  - `computePlacement`: add optional viewport-height-aware `maxHeight?: number` to `PlacementResult` (returned when the menu exceeds available space on the chosen side) (M16). Pure — no DOM.
  - `menu-host.ts`: call `computePlacement(..., gap=0, pad=8)` (M17); apply returned `maxHeight` → `contentEl.style.maxHeight` + `overflowY: "auto"`.
  - `MenuItem` type: replace `submenu?: boolean` with `items?: MenuEntry[] | (() => MenuEntry[] | Promise<MenuEntry[]>)` (M9 type; rendering lands in B).
- **Capability surface:** none changed (still `pc-os/menu`).
- **SES crossings:** none new (the `items` type is data-only; not yet rendered/resolved).
- **Verify focus:** pixel-overlay vs v1 flat context menu (disabled row text-dim, header border-top between two sections, over-tall menu scrolls within 8px of edge); element-rect (panel min-width 120, item padding 6/10, header padding 4/10, 8px edge clamp); behavioral (disabled row not clickable, current row shows check).

### Slice B — Submenu flyouts + safe-zone + keyboard expand/collapse ⚠ no boundary (host-internal data resolution only)

The keystone — Recents-submenu (DM3) and the doc-menu builder (Slice F) depend on this.

- **Files:** `js/runtime/renderer/menu-host.ts` (flyout stack), `js/runtime/renderer/menu-triangle.ts` (NEW, pure), `js/runtime/renderer/menu-keyboard-nav.ts` (wire `expand`/`onLeft`), `js/runtime/boot/popup-registry.ts` (flyout records set `parent: rootMenuId`, `kind: "menu"`).
- **Changes:**
  - `menu-host.ts`: a depth-indexed flyout controller. A row with `items` renders a trailing "▸" chevron; hover (after 200ms grace) / pointerdown / ArrowRight resolves `items` (lazy: `await Promise.resolve(typeof items === "function" ? items() : items)`) and opens a second `mountInBody` flyout positioned `right-start` (flip `left-start` near edge) against the parent row rect. Parent row gets `.is-open` accent tint (M7). Register the flyout in popup-registry with `parent: rootId` — closing root cascades (already supported by `closeRecords` depth-order).
  - `menu-triangle.ts`: pure port of `beginSafeZone`/`safeOpen`/`cancelPending`/`pointInTriangle` taking plain rects + cursor coords; returns whether to open immediately or defer 300ms. `.safe-zone-active` suppresses sibling `:hover` while a flyout opens (M8) — applied as an inline-style/attr toggle on the parent panel.
  - `menu-keyboard-nav.ts`: `buildNavItems` now sets `expand` on rows with `items` (M5); `onLeft` collapses the current flyout at depth>0 (M6).
- **Capability surface:** none changed.
- **SES crossings:** none new — lazy `items` thunk runs host-side and MUST return plain `MenuEntry[]` (no DOM). The thunk is a compartment closure already crossing as data; it is called with zero args and its return is treated as inert data. **Risk note in §4.**
- **Verify focus:** pixel-overlay vs v1 submenu (chevron, flyout panel position, `.is-open` tint, safe-zone sibling-hover suppression); element-rect (flyout left = parent panel right, top = parent row top); behavioral (hover-grace timing, sweep-toward-flyout doesn't preempt, ArrowRight opens / ArrowLeft collapses / Esc closes flyout-then-root, click-outside cascades all).

### Slice C — Radio/check indicator menu variants ⚠ no boundary

- **Files:** `js/ui/widgets/menu.tsx` + `js/ui/widgets/context-menu.tsx` (add `indicator?: "radio" | "check"` to `MenuItem`), `js/runtime/renderer/menu-host.ts` (render the right-aligned masked glyph), `js/ui/recipes/menu.ts` (indicator styles).
- **Changes:** a row with `indicator` renders flex `space-between` + a trailing masked glyph (`maskImage: url(img/icons/pixelarticons/{circle|radio-on|checkbox|checkbox-on}.svg)`, `background: currentColor`, opacity per state — radio off 0.35 / on 1.0, check off 0.45 / on 1.0). `current` drives the on/off state. Emotion-only, no `px-*`/`has-radio` class.
- **Capability surface:** `MenuItem.indicator` added to the data union (data-only).
- **SES crossings:** none new (data-only field).
- **Verify focus:** pixel-overlay vs v1 radio/check rows (glyph, opacity on/off); element-rect (glyph 0.9em right-aligned); behavioral (toggling `current` flips the glyph).

### Slice D — Modal scrim dismiss + z-band ⚠ BOUNDARY (dialog facade unchanged, but scrim/WM touched; Eric re-verifies the modal-block behavior)

- **Files:** `js/runtime/chrome-host/window-manager/index.ts` (`ModalEntry.onDismiss`), `js/runtime/chrome-host/window-manager/window-dom.ts` (`createScrim` calls `onDismiss` on mousedown; `Z.modalScrim`), `js/runtime/chrome-host/window-manager/focus-stack.ts` (`Z.modalScrim ≥ Z.taskbar`), `js/runtime/capabilities/windows.ts` (`pushScrim` threads `onDismiss`), `js/runtime/renderer/widgets/window.tsx` (`onScrimDismiss` prop → `pushModal`), `js/runtime/boot/dialog-host.ts` (pass `onScrimDismiss: () => settle(cancelValue)`).
- **Changes:** `createScrim` for a desktop modal (parentKey null) uses `z = Z.modalScrim` (covers taskbar, D3/row 55) and `mousedown → onDismiss?.()` (D2/row 54). Sheet scrims keep parent-z + no dismiss-on-click change here (sheet dismiss is the dim in Slice E).
- **Capability surface:** `windows.pushScrim` gains an `onDismiss` arg; `Window` gains `onScrimDismiss?: () => void` (a plain void callback — NO DOM arg).
- **SES crossings:** `onScrimDismiss` is a host→host closure in the dialog host's case; if an app ever sets `Window onScrimDismiss`, it crosses as a zero-arg void callback (no DOM). **Escape probe: confirm the scrim mousedown handler never passes the `MouseEvent` to the callback.**
- **Verify focus:** pixel (scrim covers taskbar for desktop modal); behavioral (mousedown on scrim cancels the dialog with cancelValue; Enter/Esc/× still work; taskbar not clickable under a desktop modal).

### Slice E — Sheet (parented) dialogs ⚠ BOUNDARY (`slideWindowTo` is a new WM cap; the dialog facade now resolves active window — Eric re-verifies)

Depends on Slice D (scrim plumbing) being landed.

- **Files:** `js/runtime/capabilities/windows.ts` (NEW `slideWindowTo`), `js/runtime/chrome-host/window-manager/window-dom.ts` (sheet scrim color `rgb(var(--c-fg)/0.18)` 140ms over BODY only — D5/row 56), `js/runtime/boot/sheet-host.ts` (NEW — rAF glue, parent slide, dim, inert), `js/runtime/boot/dialog-host.ts` (sheet mode), `js/runtime/capabilities/dialog.ts` (resolve active window → sheet by default — D10).
- **Changes:**
  - `slideWindowTo(instanceKey, {left, top}, durationMs)`: WM-owned geometry write with a CSS transition, resolving the el via the key→el map (D6).
  - `sheet-host.ts`: ports `attachSheet` — sizes the dim to the parent body region (below titlebar) via the parent rect; one-time parent slide to make room (`slideWindowTo`); per-frame rAF glue positioning the sheet centered below the parent titlebar; parent `cb-body` (shadow body host) `inert=true`; dim mousedown → settle(cancel) (D7/D8). Sheet Window is `sheet: { instanceKey: parentKey }` (D9 — WM owns parent-close cascade; sheet is a lifecycle child, no MutationObserver).
  - `dialog.ts`/`dialog-host.ts`: `openDialog` resolves `activeWindow()?.instanceKey`; if present (and not mobile — D12 deferred), open as a sheet; else desktop modal. Per-target single-dialog: opening a sheet on a window with an open sheet cancels the prior (D11).
- **Capability surface:** `windows.slideWindowTo` (NEW, host); `pc-os/dialog` behavior changes (default sheet) but signature unchanged.
- **SES crossings:** no NEW app→host data shape (dialog facade signature unchanged); the active-window resolution is host-internal (`activeWindow()` returns a host `WindowEntry`, only its `instanceKey` string is used). **Escape probe: confirm no `WindowEntry`/`HTMLElement` leaks through the dialog facade return or the sheet host; the rAF glue reads rects host-side only.**
- **Verify focus:** pixel-overlay vs v1 sheet (dim color `--c-fg/0.18` over body only, titlebar interactive above dim, parent slid into place, sheet centered below titlebar); element-rect (dim top = parent titlebar bottom, sheet centered); behavioral (dim mousedown dismisses; dragging parent moves the pair; parent slides back on close; second dialog on same window cancels the first).

### Slice F — Canonical `openDocumentMenu` builder ⚠ BOUNDARY (new `pc-os/documents` export + `DocumentConfig` fields — Eric re-verifies)

Depends on Slice B (Recents-submenu) and Slice A (separator topology).

- **Files:** `js/runtime/capabilities/documents.ts` (NEW `openDocumentMenu` + `DocumentConfig.history`/`exporter`/`extraMenuItems` fields + `move` directory-picker action), `js/apps/text/index.tsx` (DELETE `openTitleMenu`; call `docs.openDocumentMenu({ x, y, ownerWindow, config })`).
- **Changes:**
  - `DocMenuConfig` (plain data): `{ open(path), fileIcon, history?: HistoryHooks, exporter?: (() => void) | { label, run }, extraMenuItems?: () => MenuEntry[] }` — all inert callbacks/data, no DOM types.
  - `openDocumentMenu(args)`: builds the v1 canonical ordered menu (DM2) host-side — reads recents (`loadRecents`), current path (`currentPath`), draft/writability — and calls `openMenuAt({ x, y, items, ownerWindow, kind: "menu" })`. Recents is a submenu (DM3, Slice B). Move… (DM6) uses a directory `pickPath` → `documents.move`. Undo/Redo gated on `config.history` with live `canUndo/canRedo` (DM4). Exactly one separator after Recents (DM7).
  - `text/index.tsx`: `onTitleClick={(e) => docs.openDocumentMenu({ x: e.clientX, y: e.clientY, ownerWindow: INSTANCE_KEY, config: { open: load, fileIcon: CFG.fileIcon, history: { canUndo, undo, canRedo, redo } } })}`.
- **Capability surface:** `pc-os/documents` gains `openDocumentMenu`, `move`; `DocumentConfig` gains `history`, `exporter`, `extraMenuItems`.
- **SES crossings:** `openDocumentMenu` takes `{x, y}` scalars + `ownerWindow: string` (machine id) + an inert `DocMenuConfig` (callbacks are zero-arg void/boolean; `open(path)` takes a string). **Escape probe: confirm no DOM type in the `openDocumentMenu` signature or `HistoryHooks`; the anchor is scalars not an `Element`; the menu callbacks fire in-compartment with no host args.**
- **Verify focus:** pixel-overlay vs v1 document menu (full order, Recents submenu, Undo/Redo disabled states, single separator); behavioral (New/Open/Recents-row/Save/Move/Duplicate/Undo/Redo all fire correctly; Move opens a directory picker; menu owned by the doc window — closes when it closes); element-rect (menu anchored at title-button bottom-left).

### Slice dependency graph

```
A (flat parity, type) ──┬─> B (submenus) ──┬─> DM3/F (Recents submenu, builder)
                        │                  │
                        └─> C (indicators) │
D (modal scrim/z) ──────────────────────> E (sheets)
                                           F (depends on A + B)
```

A first (everything else assumes pixel-correct flat menus). B before C/F. D
before E. C, D parallel-able after A. F last (needs A + B).

---

## 4. RISKS

### Host-object-leak risk in new crossings

- **Lazy submenu `items` thunk (Slice B):** the compartment passes
  `() => MenuEntry[] | Promise<…>`. The host calls it zero-arg and consumes the
  return as data. **Risk:** a buggy/malicious thunk could return objects holding
  host refs IF the compartment had captured one — but it cannot (it has no host
  ref to capture; everything it sees is inert). The host MUST NOT pass the thunk
  any host object. Probe: call a thunk that tries `return [{ label: globalThis.document }]`
  — assert it cannot reach a live `document` (compartment globals exclude DOM).
- **`onScrimDismiss` (Slice D):** a zero-arg void callback. **Risk:** the scrim
  `mousedown` handler must call `onDismiss?.()` with NO args — never forward the
  `MouseEvent`. Probe: assert the dismiss callback receives `undefined`/no args.
- **`openDocumentMenu` anchor + `HistoryHooks` (Slice F):** anchor is `{x, y}`
  scalars (NOT an `Element` — the v1 `anchorEl.getBoundingClientRect()` step is
  done compartment-side via the projected `SynthEvent`, so the host gets numbers).
  `HistoryHooks` are `() => boolean`/`() => void`. Probe: assert the
  `openDocumentMenu` signature names no DOM-lib type; assert `undo()/redo()` fire
  in-compartment with no host arg.
- **Sheet rAF glue + `slideWindowTo` (Slice E):** all parent-rect reads and the
  geometry write are host-side via `windows.ts` (key→el). **Risk:** `activeWindow()`
  returns a host `WindowEntry` — only its `.instanceKey` string may be used; the
  entry object must never reach the dialog facade's return or the compartment.
  Probe: confirm `pc-os/dialog` still returns only primitives/promises-of-primitives.

### Keyed-reconcile dependency (task #54)

Task #54 fixes the renderer's **non-keyed list reconcile** (`renderer.ts:129-135`
re-realizes a whole list on any change — the cause of the taskbar task-button
enter/leave fake). **Submenu/menu rendering does NOT depend on #54:** menus are
built ONCE per open (`renderMenu` → `mountInBody`) and never reconciled — a menu's
rows are static for its lifetime; closing disposes the whole floater. Each flyout
is its own `mountInBody`, also built-once. There is no reactive list being
diffed inside a menu, so the non-keyed reconcile cannot misfire here. **Sheets**
likewise build a Window once. So #50 is independent of #54 and can land before or
after it. (If #54 lands first, no menu change is needed; if #50 lands first, #54
won't regress menus.)

### Placement / stacking-context gotchas

- **Flyout z-index:** flyouts share the `mountInBody` `z-index:110000` layer;
  DOM order is the tiebreaker (a flyout mounted after its parent paints above it
  — same as the parent menu over windows). No per-flyout z math needed.
- **Modal-scrim z-band (Slice D):** raising desktop-modal scrim to `Z.modalScrim`
  ≥ `Z.taskbar` (1100) means a desktop modal covers the taskbar (intended, v1
  parity). **Gotcha:** menus open at z 110000 — far above any modal — so a menu
  opened from within a dialog body still floats above the scrim correctly. Sheets
  stay at parent-z (below chrome) so the taskbar stays interactive when a sheet is
  open over one window — matching v1 (a sheet is window-scoped, not desktop-modal).
- **Sheet rAF + emotion scope:** the sheet dim is created in `window-dom.ts`
  (host, document-level inline styles, no emotion shadow scope) — correct, it's
  chrome not app content. The sheet Window mounts in its own shadow like any
  dialog; the rAF glue only writes `left/top/width/height` inline (geometry,
  not emotion) so there's no cross-shadow style concern.
- **`max-height` measurement order (Slice A):** the menu is measured once after
  `mountInBody`, then `maxHeight` is applied — a single extra style write, no
  second measurement (the cap is computed from the first measured size vs
  viewport, so no reflow loop). If applying `maxHeight` shrinks the menu below
  its measured height, the already-clamped `top` stays valid (we clamped to fit).
```
