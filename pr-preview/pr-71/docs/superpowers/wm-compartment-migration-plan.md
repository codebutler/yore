# Window Manager → no-DOM compartment + capability (#49)

North star: chrome (incl. the window-manager) runs as privileged SES compartments;
the ONLY host-realm (DOM-touching) code is the renderer + the capability services.
Today the WM lives host-realm at `js/runtime/chrome-host/window-manager/` and
directly drives window DOM. This migrates the DECISION logic into a no-DOM
compartment (`js/chrome/window-manager/`) and leaves the DOM MECHANICS as a host
capability.

## Current shape (627-line index.ts)
- **Pure already:** `focus-stack.ts` (z-banding/raise/drop/topMost) + `clusters.ts`
  (cluster reflow math) — bun-tested, no DOM.
- **Decision state (DOM-free, belongs in the compartment):** `entries` registry,
  `stack`, `activeKey`, the modal stack registry, activation logic, eligibility,
  focus-handoff on close/minimize.
- **DOM mechanics (belong in a host capability), all keyed by a window's `el`:**
  - geometry: `el.style.left/top/width/height/display/opacity/boxShadow`
  - z-index: `el.style.zIndex`
  - active/attention attrs: `toggleAttribute/removeAttribute/hasAttribute("data-active"|"attention")`
  - resize-grip show/hide (`el.querySelector("[data-wm-resize]").style.display`)
  - rect reads: `getBoundingClientRect`, `offsetLeft/offsetTop`, `isConnected`
  - modal scrim: `document.createElement` + `body.appendChild` + position + remove
  - drag plumbing: document-level `pointerdown/move/up` (capture) walking `composedPath()`
    for `[data-wm-drag]`, moving the matched window's geometry
- **Bidirectional:** host pointer events (titlebar drag, defocus) → WM decisions →
  DOM ops. So the capability must call BACK into the compartment's decision fns
  (e.g. drag pointerdown → `activate(key)`; desktop click → `deactivateActive()`).

## Consumers (must keep working)
`boot.ts` (apps-host `windows()`, activate, min/restore/hide/show/maximize/toggleMax,
deactivateActive, focusedKey, setChangeNotifier), `window.tsx` widget (registerWindow,
unregisterWindow, activate, minimizeWindow, toggleMaximize, pushModal, popModal,
installDragHandlers, reflowCluster), `menu.ts` (activeWindow), `dialog-host.ts`
(closeWindow), `overlay.ts`, `visual-manager.ts`.

## Target architecture
- **Host capability `pc-os/windows` (NEW, host-impl in `js/runtime/capabilities/windows.ts`):**
  owns the `key → el` map (the el is registered by the renderer's Window widget,
  which is the legitimate host-realm DOM owner) and EVERY DOM op by key:
  `register(key, el)`, `unregister(key)`, `setGeometry`, `setZ`, `setActive`,
  `setAttention`, `setGripVisible`, `getRect(key)`, `setDisplay/setOpacity`,
  `pushScrim/popScrim/sizeScrim`, `installDragBridge(onDragActivate, onDragMove)`.
  Inert-only across the membrane: takes/returns strings + plain number rects;
  NEVER hands an `el` or `Event` to the compartment (the drag bridge projects the
  matched key + delta as numbers — reuse the existing pointer projection).
- **WM compartment `js/chrome/window-manager/` (no-DOM):** the registry (metadata
  only, no `el`), stack, `activeKey`, modal registry, activation/eligibility logic,
  importing `focus-stack.ts`/`clusters.ts` (pure) + calling `pc-os/windows` for DOM
  ops. Exposes the same decision API (`activate`, `register`, …) the consumers use.
- **The Window widget (renderer, host)** realizes the el, calls
  `windows.register(key, el)` (host→host), and notifies the WM compartment of the
  window's metadata (title/icon/group/flags) so it can decide z/active.

## Staging (commit + verify each; verify EVERY WM behavior live: drag, focus,
## maximize, minimize, hide/show, close, modal scrim, cluster, attention, defocus)
1. **Extract host DOM-service** `window-manager/window-dom.ts` — a host module
   holding `key→el` + all DOM ops by key; `index.ts` delegates to it (no behavior
   change, no realm change). Pure prerequisite. VERIFY all WM behaviors unchanged.
2. **Promote the DOM-service to the `pc-os/windows` capability** (inert boundary:
   key+number rects only; drag bridge projects key+delta). VERIFY unchanged.
3. **Move `index.ts` decision logic into `js/chrome/window-manager/` compartment**
   calling `pc-os/windows`; wire via `loadChrome` (elevated map). Migrate consumers
   (boot/window.tsx/menu/dialog-host/overlay/visual-manager) to the compartment's
   API. Delete the host `chrome-host/window-manager/index.ts`. VERIFY unchanged +
   SES escape-e2e (no el/Event crosses; the drag bridge projects numbers).

## Findings from stage-1 investigation (refine the plan)
- **Cluster reflow is irreducibly DOM-coupled** — `chrome-host/window-manager/clusters.ts`
  delegates to `legacy/window-clusters.js`, which does `document.querySelectorAll('cb-window[group]')`
  + reads each member's live geometry. It CANNOT move into the no-DOM compartment. So
  `reflowCluster(group)` becomes a **`pc-os/windows` capability method** (host runs the
  DOM reflow); the compartment's `activate()`/drag-move call `windows.reflowCluster(group)`.
- **The WM is a LOGIC compartment, not a rendering one** — `loadChrome()` is for chrome
  units that return a `Chrome()` spec to realize. The WM has no UI. So it loads via
  `loadCompartmentModule` directly and a **host shim** (the current
  `chrome-host/window-manager/index.ts`, slimmed) holds the loaded compartment's API and
  forwards the synchronous consumer calls (`window.tsx` registerWindow during realize,
  `boot.windows()`); boot awaits the WM-compartment load before mounting any app.
- **The drag bridge is host-owned mechanics + decision callbacks** — geometry (origin
  capture on pointerdown, origin+delta on move) is pure DOM and stays in the capability;
  only `shouldDrag(key)` (← isBlockedByModal), `onActivate(key)` (← activate), and
  `onMoved(key)` (← reflowCluster) cross back into the decision layer as callbacks.
- **The scrim moves into the capability keyed by modal id** — `pushScrim(id, parentKey, z)` /
  `popScrim(id)`; the modal REGISTRY (`modals[]` + `isBlockedByModal`) stays a decision.
- **`boot.windows()` reads window metadata off the el today** (iconImg/task-label/attention/
  no-minimize/no-maximize/no-close) — these become register-time metadata on the entry so
  the compartment registry can answer `windows()` without an el.

## Risk + why staged
The WM is the desktop's most critical subsystem — a subtle break (z-order, drag,
focus-handoff, scrim click-through) breaks every window. Each stage is behavior-
preserving and independently live-verifiable; commit only a stage that passes the
full WM-behavior sweep + the committed-subset build. Stage 3 is the SES-boundary
stage (escape-e2e: confirm the drag bridge hands the compartment only a key +
numeric delta, never the live pointer event or el).
