# v2 Renderer-Migration Blueprint — the executable plan

The concrete, ordered plan for executing the renderer architecture decided in
[[v2-renderer-architecture]] (the north-star invariant + model A). That doc says
*what* the end-state is; this doc says *what to build first, in what order, and
how to prove each step landed*. Every chrome unit under `js/system/**` is
migrated off direct DOM and onto **one renderer interface + a small elevated
capability set**, so the whole desktop renders through a single swappable backend.

**Inventory total: 182 chrome DOM ops** across `js/system/**` (the host touches
that must each become a renderer method, an inert capability call, or an inert
event projection — counted per unit in §5). That number is the migration's
denominator: it goes to **0 outside the host seam** when this blueprint is done.

---

## 1. The acceptance test (restated — this is the bar)

> **Swapping the renderer implementation at a single injection point
> (`boot.ts`: `const renderer = createDomRenderer()` → `createCanvasRenderer()`)
> yields pixel-identical output for everything — windows, desktop, taskbar,
> menus, dialogs — with ZERO changes to chrome, app, or widget code.**

After this migration, **every one of the 182 host touches is exactly one of**:
1. a **Renderer interface method** (`realize` / `mountRoot` / `mountFloat` /
   `mountReactiveList` / `measure` / `viewport` / `place` / `setZ` / `setVisible` /
   `setGeometry` / `setDataAttr` / `focusInitial`) — note: **NO `hitTest`**; events
   are per-node inert dispatch (the browser hit-tests, the renderer projects an inert
   event to the matching node's `on:` handler — see §2.6),
2. an **inert capability call** (`pc-os/window`, `pc-os/apps`, `pc-os/tray`,
   `pc-os/session`, `pc-os/keyboard`, `pc-os/time`, the float / list mounts), or
3. an **inert event projection** crossing the membrane (`KeyEvent`, `SynthEvent`,
   `DragPayload`, the WM drag-session projection, the float hit projection, the
   session scalar signals).

No file outside `js/lib/pc-ui-dom/**` (the renderer + capability impls) and the
single `boot.ts` root-bridge may name `document` / `window` / `Element` /
`HTMLElement` / `Node` / `fetch`. SES makes those genuinely absent in every chrome
compartment, so the ban is **enforced at runtime, not just lint** — it cannot
regress. DOMRect is a host object: `measure()` MUST copy it to a **frozen number
struct** (`{x,y,width,height}`) before it crosses the membrane; a live DOMRect
across the chrome boundary is the same class of leak as a raw `KeyboardEvent`.

---

## 2. CAPABILITY-build order — build the host seam FIRST

Nothing in chrome can migrate until there is something to migrate **onto**. Build
the renderer interface + the elevated, inert-projecting capabilities before
moving any unit into a compartment. Order is by what unblocks the most downstream
work, hardest-coupling kept for when its dependencies exist.

The `capabilityBuildOrder` (also returned structurally):

1. **`createDomRenderer()` — the Renderer interface, implemented once.**
   Refactor the EXISTING `js/lib/pc-ui-dom/*` (realize + `primitives-impl` +
   the Solid node-op table + `mountInBody` + emotion/`global-emotion`) so its
   public surface IS the named interface, not ad-hoc exports:
   `realize(spec)→NodeHandle` (opaque across the membrane), `mountRoot(spec,target)→{handle,dispose}`
   (= `mountWidget` + ErrorBoundary), `measure(handle)→{x,y,width,height}` **frozen
   numbers** (copy GBCR, never return the DOMRect), `viewport()→{width,height,dpr}`,
   `live(handle)→boolean`, `setDataAttr`/`place`/`setZ`/`setVisible`/`setGeometry`/
   `focusInitial`/`revealRow`, `hitTest({x,y})→{floatIds[],dataChain}`. The Solid
   node-op table + native listeners + the spec `on:{}` → `SynthEvent`/`DragPayload`
   projection stay internal. **This is the single concrete-backend name** — the one
   line a canvas backend replaces.

2. **`floatController` (renderer float-layer) — de-leak `mountInBody`.**
   `open(spec,{z})→FloatHandle`. FloatHandle exposes ONLY:
   `measure()→{x,y,width,height}` numbers, `place({x,y})`, `setZ(z)`,
   `setDataState(name,value)` / `setState('open'|'closing')`,
   `close({state?,afterMs?})` (host owns the close-transition timing via `pc-os/time`),
   `afterMount(cb)` / `focusInitial({match?})`, `revealRow(rowId)` / `setRowState(rowId,state)`,
   `queryRows(selector)→rowId[]` (opaque ids only). **NEVER `el`/`contentEl`.**
   Wraps the existing `mountInBody` internally; the leak is removing the live-node
   return. Unblocks menu-host, dialog-host, the Start flyout, scrims — even before
   they move into compartments (step 3 units can be host-realm-but-de-leaked first).

3. **`pc-os/time` — add `timeout(ms,fn)→cancel`.** EXISTS (`now`/`interval`/`frame`).
   Add one-shot `timeout` for close-anims (110ms menu), single/double-click
   disambiguation, typeahead reset, desktop debounce, tray/quick-launch enter-leave
   delays. Every chrome timer routes here (the compartment has no `setTimeout`).
   Cheap, unblocks all later animation/debounce work.

4. **`pc-os/session` — system scalar signals.** `viewport()→{width,height,dpr}` +
   `onResize`, `isDark()`+`onThemeChange` (delegate to existing `pc-os/theme`),
   `saverActive()`+`onSaverChange` (replaces the body-class `MutationObserver`),
   `isHidden()`+`onVisibilityChange` (replaces `document.visibilityState`), `onBlur`/`onFocus`.
   All payloads scalar; host-read via `globalThis.*` (the `pc-os/theme` pattern).

5. **`mountReactiveList(slotHandle, items, keyFn)→dispose`.** Thin named capability
   over the EXISTING Solid accessor-child slot in `renderer.ts`. `items` is an
   accessor returning an inert ordered spec array (each spec carries its own
   `data-*` + node-local style + on-handlers + stable key). The renderer owns ALL
   node create/remove/reorder + enter/leave (`data-state` + `pc-os/time` delays).
   The compartment holds NO element map. Collapses tray/quick-launch/task-strip/
   desktop-icon manual `Map<id,HTMLElement>` reconciliation into one engine. Build
   before the registry-heavy units (tray, task-strip).

6. **Inert pointer/keyboard projections + the WM drag-session projection.**
   - `KeyEvent` (EXISTS) is the template; confirm `pc-os/keyboard` exposes
     `pushHandler`/`pushWindowHandler` + `isTextInput()` (+ a `focusInEditable`
     focus signal) — chrome uses these EXACTLY as apps do.
   - `SynthEvent` / `DragPayload` (EXIST in `primitives-impl`) — ADD `offsetRatio`
     (`(clientX-rect.left)/width`, host-computed) to the drop projection so
     before/after reorder is decided WITHOUT GBCR in the compartment
     (task-button drop, quick-launch reorder).
   - **WM drag-session projection (NEW)** — the renderer owns the single
     capture-phase document `pointerdown/move/up` + `setPointerCapture` (today
     `installDragHandlers` in `window-manager/index.ts`); it walks `composedPath()`
     + `INTERACTIVE_TAGS`/`data-no-drag`/`data-wm-drag` **host-side** and projects
     inert `{dragKey,button,clientX,clientY}` → `{clientX,clientY}` → `{}`. No
     PointerEvent / node / composedPath crosses. This is the keyboard-broker
     pattern generalized to pointer — build it as part of the renderer.
   - **NO compartment-facing `hitTest` — the browser already hit-tests.** (Corrected
     per Eric: a `hitTest({x,y})→dataChain` service is re-inventing native dispatch.)
     Each interactive spec node carries its OWN `on:` handler; the renderer wires a
     native listener per node, so the browser dispatches the event to the right node,
     and the renderer projects an INERT event to THAT node's handler — whose closure
     already knows its identity (which task-button / icon / row). No `closest()`, no
     `composedPath()`, no `dataChain`, no `hitTest` in the compartment; the per-node
     handler IS the delegation. The ONE genuine case — **click-outside** (close open
     floats) — is the renderer doing a trivial host-side `el.contains` against the
     float nodes IT owns and projecting an inert `clickedOutside(floatId)` signal to
     popup-registry. That's leaning on the browser, not a hit-test engine. (A future
     canvas backend WOULD hit-test internally to dispatch — its own concern, never
     the interface's or the compartment's.)

7. **`pc-os/window` (windowController) — the WM controller over the existing
   state machine.** Build LAST of the capabilities (it depends on the renderer,
   the drag projection, and `measure`). Wrap `window-manager/index.ts`: keep the
   registry Map + activate/raise/drop + `focus-stack.ts` (pure, unchanged); **drop
   the `el:HTMLElement` field**; route every host write through the renderer:
   - `e.el.style.zIndex` → `renderer.setZ(handle,z)`
   - `e.el.style.display` → `renderer.setVisible(handle,bool)`
   - `e.el.style.{left,top,width,height}` (incl. maximize) → `renderer.setGeometry(handle,rect-numbers)`
   - `el.toggleAttribute("data-active"/"attention")` → `renderer.setDataAttr` —
     IDEALLY active/min/attention/maximized/z become reactive window STATE the
     Window spec BINDS (`&[data-active]`, `display:none`), so the controller emits
     state and never stamps an attribute at all.
   - `e.el.isConnected` → `live(id)` from registry state
   - `offsetLeft`/`offsetTop` (cluster sort) → `measure(id)` numbers
   - `window.innerWidth/innerHeight` (maximize) → `viewport()` (work-area, taskbar
     strut subtracted host-side)
   Public surface: `register(entry-without-el)`, `unregister`, `setZ`, `setActive`,
   `setVisible`, `setGeometry`, `setAttention`, `setMaximized`, `measure(id)→numbers`,
   `viewport()→numbers`, `live(id)`, `activate`, `activeWindow()→inert state`,
   `listWindows()→inert state[]`, `requestClose`, `onDrag`, the existing change-notifier
   surfaced as `onWindowsChanged` (carries `listWindows()` state — replaces the
   task-strip body MutationObserver). **Window-widget host-hook (unchanged):** the
   host-realm Window widget (`pc-ui-dom/widgets/window.tsx`) keeps the
   unforgeable host-hooks WeakMap → registers the `rendererHandle↔id` map on mount;
   the `el` NEVER leaves the host. The compartment controls windows purely by id+state+numbers.

8. **`pushScrim` / `modalController` — the modal + sheet scrim over `floatController`.**
   Replaces `makeScrim`/`pushModal`/`popModal` (the hand-built div + inline styles
   + swallow listeners + GBCR sizing + rAF). `pushScrim({id,parentKey,z})` emits a
   scrim Box spec (`data-modal-scrim`, node-local fixed/absolute + `cursor: var(--cursor-not-allowed)`
   + `rgba(0,0,0,0.35)` + CSS opacity transition + pointer-blocking on-handlers)
   → `floatController.open` → opaque handle. Sheet scrims either parent into the
   parent window's spec subtree (layout covers it free) or size via
   `windowController.measure(parentKey)→numbers`. `popScrim(id)` → `close`.
   `isBlockedByModal(id)` stays pure registry data.

9. **`pc-os/apps` (appController) + `pc-os/tray` (trayController).** Formalize the
   `launch` closure boot threads today into `pc-os/apps`: `launch(id)`, `appsByKind(kind)→inert {id,title,icon,kind}[]`,
   `quit`/`kill`, `openExternal(url)` (replaces `window.open`). `pc-os/tray`:
   `add`/`update`/`remove` over an inert ordered tray-item signal, emitted to
   `mountReactiveList`; `notify({title,body,icon})→id` (host owns the toast). Both
   are thin and depend on `mountReactiveList` (tray) — build alongside step 5/9.

The privilege boundary is `module-map.ts`: `buildChromeModuleMap(id) =
{ ...buildModuleMap(id), ...elevatedCaps }`. Regular apps get the base map; chrome
ids get base + the elevated caps above. Boot constructs the ONE `createDomRenderer()`
and binds the elevated caps to it; nothing elevated is exposed on `__pcBoot`.

---

## 3. Per-unit MIGRATION order — least-coupled first

Each unit: **move into its privileged SES compartment** (via a `loadChrome` twin
of `launch-visual.ts`'s `loadAppWithExtras`, merging `elevatedCaps`), **rewrite to
emit specs + call capabilities with ZERO direct DOM**, then **verify pixel +
behavioral vs v1** per `port-parity-audit-procedure.md` (matched/total counts,
computed pixel-overlay diff + element measurement + spurious-artifact scan +
exercise every interactive element). A unit is NOT "done" until
`divergent + missing + faked = 0`.

Order validates the compartment+capability pattern on the SIMPLEST units before
the WM (the hardest-coupled), so a pattern flaw is caught cheaply:

1. **`show-desktop.tsx`** (2 host ops) — minimal: one click → `windowController`
   minimize-all/restore. Smallest possible end-to-end test of "chrome compartment
   calls a capability." Depends on: `pc-os/window`. **Pilot the pattern here.**
2. **`start-button.tsx`** (2) — click → Start toggle via the float layer + `pc-os/keyboard`
   (Meta-tap / Ctrl+Esc already projected). Validates the float-flyout path.
3. **`clock.tsx`** (10) — `pc-os/time.interval` tick (already the Clock-app pattern)
   + `pc-os/session.isHidden`/`onVisibilityChange` (replaces `visibilityState`) +
   click → menu via float. No registry, no drag — validates time + session signals.
4. **`task-button.tsx`** (11) — single button spec: click→activate/restore,
   right-click→`SynthEvent {x,y}`→menu, HTML5 drag-reorder via `DragPayload`+`offsetRatio`
   (no GBCR). Validates pointer + drag projections on a single element.
5. **`task-strip.tsx`** (16) — `mountReactiveList(() => taskButtonSpecs, keyFn)`
   driven by `windowController.onWindowsChanged` (replaces the body MutationObserver
   watching cb-window attribute mutations). Validates the reactive-list engine +
   re-deriving chrome from inert window STATE.
6. **`quick-launch.tsx`** (24) — `mountReactiveList` over the pinned model + drag
   reorder (`DragPayload`+`offsetRatio`) + persistence via `pc-os/storage`. Validates
   list + drag + storage together.
7. **`tray.tsx`** (34) — the registry-heaviest: `mountReactiveList` over the inert
   tray-item signal; hover/attention/playing/eq = `data-*` + node-local style (NO
   JS hover listener, NO setAttribute); enter/leave = keyed `data-state` +
   `pc-os/time` delay (NO setTimeout+removeChild). Validates the full reactive-list
   + animation + per-item state story.
8. **`taskbar.tsx`** (22) — the bar shell: composes the migrated children; bar
   context menu via `hitTest` dataChain; Meta-tap suppression via `pc-os/keyboard.isTextInput`
   (no `document.activeElement`); window-blur via `pc-os/session.onBlur`.
9. **`desktop.ts`** (27) — desktop-icon layer via `mountReactiveList` (rerenderIcons);
   the grid canvas via a Canvas spec mounted on the float layer at `Z.desktop` (the
   validated `launch-visual.ts` `buildCanvasFacade` pattern — `makeDrawSurface`,
   `pc-os/theme.color`, `pc-os/session.viewport`/`onResize`/`onThemeChange`); icon
   clicks/context via `SynthEvent`+`hitTest` dataChain.
10. **`desktop-shell.ts`** (18) — Start menu flyout + submenus via the float layer
    + `mountReactiveList`; launch via `pc-os/apps`.
11. **`menu-host.ts` / `dialog-host.ts` / `popup-registry.ts`** (menus, dialogs,
    click-outside) — `menu-host`/`dialog-host` become thin host-realm capability
    impls UNDER `js/lib/pc-ui-dom/**` (the DOM-allowed seam); `popup-registry`
    stays a pure host-side coordination registry with its `el` getter **removed**
    (records register an inert float id; click-outside compares `hitTest` floatIds,
    dropping `rec.el().contains(target)`). Menu keyboard-nav uses `floatController.revealRow`/`setRowState`.
12. **`window-manager/index.ts`** (30 — the most-coupled) — migrate LAST onto the
    fully-built `pc-os/window` controller (step 2.7). The `clusters.ts` (6) DOM
    work: `clusterFrames`/`getClusterState`/`closeCascade` move to operate on WM
    registry STATE (group membership is WM-owned) + `renderer.measure(id)` numbers,
    returning the existing inert `ClusterState`/`ClusterMember` structs. The carried
    `window-clusters.js` (DOM-heavy) stays HOST-REALM behind `reflowCluster(group)`
    (inert group id in; host does the querySelectorAll + GBCR + style writes); the
    compartment never imports it. `focus-stack.ts` + `resolveClusterAttrs` are
    already DOM-free — out of scope.

---

## 4. Descendant-selector refactor + the two lint flips

These are the final step (after all units migrate behind green gates), shipped in
**report mode during migration, flipped to error in the lint-flip step**.

1. **Node-local style refactor (~27 sites).** Refactor every descendant / child /
   sibling combinator inside a `StyleObject` key so each child spec carries its own
   `style`/`recipe`. Examples to kill: `window.tsx` frameStyle's
   `&:not([data-active]) [data-titlebar]`, the `[data-dirty] &` close-tint, the menu
   `&[data-state]` descendant rules. **Keep ONLY:** self (`&`), pseudo-classes
   (`&:hover`/`&:active`/`&:focus`), attribute-driven (`&[data-state]`), at-rules
   (`@media`). Rationale: the DOM backend doesn't care, but a canvas resolver must
   stay node-local (no tree-matching) — this is what keeps a canvas backend cheap.

2. **NEW lint rule: node-local-style ban** in the StyleObject-key linter — bans
   descendant (` `), child (`>`), sibling (`~`/`+`) combinators in `style:{}` keys
   across `pc-ui` / `pc-ui-dom` / apps. Ships report→error.

3. **DOM-ban rescope** in `scripts/lint-dom-ban.mjs` `isScopedFile()`: ADD
   `js/system/**` to the scoped (banned) set — today it's silently exempt as "the
   host realm." After model A, only `js/lib/pc-ui-dom/**` (renderer + primitives-impl
   + host-hooks + emotion/base-sheets + the menu-host/dialog-host capability impls)
   AND the single `boot.ts` root-bridge stay exempt (add a NARROW boot.ts
   exemption — it is the root bridge). Keep the existing carve-outs
   (hello-evil, escape-probe) unchanged. SES already makes the ban runtime-enforced;
   this makes lint agree. Ships report→error in the final flip.

Order: refactor selectors (1) → land both rules in report mode (2,3) → migrate all
units (§3) so they're clean → flip both rules to error in one final commit.

---

## 5. Per-unit DOM-op counts (measurable progress)

The denominator for "how much chrome DOM is left." Each migrated unit drives its
count to 0 (the host touches move into the renderer/capability seam). Sum = the
**182 chrome-DOM-op inventory**.

| Unit | DOM ops | Capabilities it migrates onto |
|---|---:|---|
| `window-manager/index.ts` | 27 | `pc-os/window` + WM drag projection + `measure`/`setGeometry`/`setZ`/`setVisible`/`setDataAttr` + `pushScrim`/`floatController` |
| `tray.tsx` | 29 | `mountReactiveList` + `data-*`/node-local state + `pc-os/time` |
| `desktop.ts` | 23 | `mountReactiveList` + Canvas float (`buildCanvasFacade`) + `pc-os/session` + `SynthEvent`/`hitTest` |
| `quick-launch.tsx` | 20 | `mountReactiveList` + `DragPayload`+`offsetRatio` + `pc-os/storage` |
| `taskbar.tsx` | 19 | `hitTest` dataChain + `pc-os/keyboard.isTextInput` + `pc-os/session.onBlur` |
| `desktop-shell.ts` | 14 | `floatController` flyout + `mountReactiveList` + `pc-os/apps` |
| `task-strip.tsx` | 14 | `mountReactiveList` + `onWindowsChanged` (replaces body MutationObserver) |
| `task-button.tsx` | 10 | `SynthEvent` + `DragPayload`+`offsetRatio` + `windowController.activate` |
| `clock.tsx` | 9 | `pc-os/time.interval` + `pc-os/session.isHidden`/`onVisibilityChange` + float menu |
| `dialog-host.ts` | 7 | `floatController` (modal Window) + `pc-os/keyboard` Esc/Enter |
| `clusters.ts` | 5 | WM registry STATE + `renderer.measure(id)` numbers |
| `popup-registry.ts` | 3 | `hitTest` floatIds (drop `el.contains`) |
| `show-desktop.tsx` | 1 | `pc-os/window` minimize-all/restore |
| `start-button.tsx` | 1 | `floatController` flyout + `pc-os/keyboard` |
| **Total** | **182** | |

(`menu-host.ts` + `menu-keyboard-nav.ts` are NOT counted as chrome DOM ops — they
become host-realm capability impls under `js/lib/pc-ui-dom/**`, the DOM-allowed
seam, not migrated-into-compartment chrome.)

Track progress as **`182 − Σ(migrated-unit ops) = remaining chrome DOM`**; the
migration is complete when that hits 0 and the two lint rules are flipped to error.

---

## Hard cases (carried from the design, where the migration earns its keep)

- **WM live-drag / pointer capture across the membrane** — the renderer owns the
  single capture-phase document `pointerdown/move/up` + `setPointerCapture`; does
  the composedPath + tag/data inspection host-side; projects `{dragKey,clientX,clientY}`.
  The WM holds origin geometry as STATE, computes deltas as numbers, calls
  `setGeometry(id,{left,top})`. Same shape for resize (handle pointer capture
  host-side; WM computes w/h vs minWidth/minHeight numbers). The keyboard-broker
  pattern generalized to pointer. **No PointerEvent/node/composedPath crosses.**
- **Float placement measurement** — `computePlacement` (`popover-placement.ts`) is
  ALREADY pure (Rect/Size→{x,y}) and compartment-safe. The only leak was
  `mountInBody` returning live `el`/`contentEl`. The compartment now calls
  `handle.measure()→numbers` + `session.viewport()→numbers`, runs `computePlacement`
  in-compartment, calls `handle.place({x,y})`. Host applies left/top + the rAF +
  the 110ms close timer via `pc-os/time`.
- **Grid canvas + visual mounts** — Canvas spec on the float layer at `Z.desktop`;
  draw callback gets a frozen `CanvasController` (`makeDrawSurface`, no `.canvas`)
  + `pc-os/theme.color()` + `pc-os/session.viewport()` dpr/size; redraw on
  `onResize`/`onThemeChange` via the time facade. The exact `launch-visual.ts`
  `buildCanvasFacade` pattern (validated). No `createElement('canvas')`/`getContext`/
  `matchMedia`/window resize listener in the compartment.
- **Event delegation — don't re-invent it; the browser dispatches.** chrome NEVER
  calls `e.target.closest()` / `e.composedPath()` — but the renderer does NOT replace
  them with a custom `hitTest`/`dataChain` either (that's re-inventing native
  dispatch). Instead, each interactive spec node carries its OWN `on:` handler; the
  renderer wires a per-node native listener, the browser dispatches to the right
  node, and the renderer projects an inert event to THAT node's handler — whose
  closure already knows which button/icon/row it is. The per-node handler IS the
  delegation. Click-outside is the renderer's trivial host-side `el.contains` over
  its own float nodes → an inert `clickedOutside(floatId)` signal (popup-registry
  compares ids, never `el.contains`).
- **Window-widget host-hook vs chrome compartment (the subtle one)** — TWO halves:
  (a) the host-realm Window widget registers the `rendererHandle↔id` map via the
  unforgeable host-hooks mount WeakMap (the `el` never leaves the host); (b) the WM
  controller exposes only id+state+number ops to the capability holder. The
  compartment controls windows purely through (b). This preserves the CRITICAL
  unforgeable-wiring boundary while moving the WM's own DOM writes to the renderer.

---

## Risk callouts

- **DOMRect is a host object** — `measure()` MUST copy to a frozen number struct
  before crossing. `BoxController.getBoundingClientRect` currently returns a live
  DOMRect; fine for host-realm widgets, but the chrome-facing `windowController.measure`
  must project it.
- **Reactivity stays host-side Solid** — the chrome compartment shares the one host
  pc-ui instance (exactly like apps; `createSignal`/`createEffect` resolve to the
  host runtime). Chrome's live regions are accessor children / `mountReactiveList`,
  never manual DOM diffing.
- **Commit-completeness** — gates run on the working tree; stage all interdependent
  files together (a new capability + its module-map entry + its first consumer) and
  verify the COMMITTED subset boots, per [[commit-completeness-working-tree-trap]].
- **Per-unit verify is mandatory** — each migrated unit runs the full
  `port-parity-audit-procedure` (matched/total + pixel-overlay + measurement +
  spurious-scan + exercise every interactive element). Pixel-clean is NOT done —
  the taskbar shipped pixel-clean with a no-op click and a menu behind the bar.

Relates to [[v2-renderer-architecture]] (the north-star + acceptance test),
[[port-parity-audit-procedure]] (how each migrated unit is verified to zero),
[[taskbar-parity-audit]] (the pilot punch-list these units inherit).
