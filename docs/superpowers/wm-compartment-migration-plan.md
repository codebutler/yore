# Window Manager: compartment vs host-policy — DECISION (#49)

**Verdict: host-policy.** The window-manager STAYS host-realm agnostic policy at
`js/runtime/chrome-host/window-manager/`, a direct peer of
`chrome-host/menu-controller.ts`. It is NOT moved into a `js/chrome/` compartment.
`pc-os/apps` (`js/runtime/capabilities/apps.ts`) is the compartment-facing
capability seam, and that already satisfies #49's "compartment + capability"
intent. #49 is **satisfied by structure** — no move, no rename, no new capability.

Decided 2026-06-04 from a 4-reader + opus-synthesis evidence workflow. This file
records the decision + its rationale; the prior compartment-migration plan it
replaces is preserved below as the evidence trail.

## Why host-policy is the correct end-state (not the easy one)

The north-star is renderer-agnostic chrome: a chrome COMPARTMENT renders (produces
inert `ElementSpec`) and reaches the host ONLY through `pc-os/*` capabilities —
inert data in, fire-and-forget commands out, never a synchronous host read
mid-logic. The WM does not have that shape, and forcing it in is negative-value:

1. **The WM is orchestration, not a renderer.** It exports ~30 imperative
   functions (`registerWindow`/`activate`/`pushModal`/`installDragHandlers`/…),
   produces ZERO ElementSpec, and is *called into* by other host code. Same
   category as the MenuController (settled this session as host-realm policy in
   `chrome-host/`, not a compartment). Treating the WM differently would be
   inconsistent with a decision already shipped.
2. **It is already renderer-agnostic.** It holds no DOM node and routes every
   DOM op through the `WindowingHost` contract (`activePlatform().windowing`).
   Swap the windowing backend at one point → zero WM changes. That is the actual
   north-star, and it is already met — the el-free / WindowingHost stages of the
   old plan (below) landed in P5–P7.
3. **6 hot sync-read-decide sites** would each need a host-side shadow mirror to
   survive a membrane: `isConnected` (every activate/unregister/setMinimized via
   `isEligible`), `offsetLeft`+`offsetTop` (the synchronous group-member z-sort
   inside every `activate()` — `Array.sort` cannot await), `isAnimating` ×2,
   `readGeometry` (maximize snapshot), `window.innerWidth/Height` (maximize).
4. **5 consumer call sites need a synchronous return** and are synchronous by
   behavioral necessity: `activeWindow()` in the keyboard broker (resolves the
   routing target on every keydown), in dialog-host (sheet-vs-modal branch before
   the spec is built), and in `menu.ts` `ownerKey()` (async would force every
   `openMenu`/`openContextMenu` to return a Promise); `focusedKey()` in the
   taskbar snapshot; `listWindows()` ×3 (launch-dedup, appId tag, toggleVisibility).
   Moving the WM behind a membrane forces a host-side sync cache it pushes to via
   the change-notifier — re-implementing host state in the host realm with a
   membrane in the middle, for no gain.
5. **The capability seam already exists and is complete.** `pc-os/apps` projects
   the entire compartment-facing surface: a reactive `windows()` → 14-field inert
   `TaskWindow[]` snapshot (all primitives, no DOM), `onWindowsChange` push bridge,
   and every per-window op keyed by `string` instanceKey
   (`activateWindow`/`minimize`/`restore`/`maximize`/`toggleMaximize`/`close`/
   `deactivateWindows`/`requestAttention`) plus lifecycle (`launch`/`quit`/
   `toggleVisibility`/`launchVisual`/`openUrl`) and Start-menu toggle. Its
   documented contract — "no window handle, HTMLElement, or host object in any
   return type" — holds across every signature. The taskbar + Start-menu
   compartments already consume it and work.

Net: a compartment move would manufacture 6 shadow mirrors + a host-side sync
cache for 5 return sites + ~30 async re-plumbings, to gain nothing the
`WindowingHost` contract + `pc-os/apps` don't already provide.

## What this leaves open (NOT part of #49)

A future **WM-as-renderer/window-decorator** rebuild (drag handles, resize grips
projected as inert events) could add a rendering surface that legitimately belongs
in a compartment — that is a different, larger refactor with its own task, not
#49. The `apps.ts` module-map comment already scopes that projection as deferred.

---

## Evidence trail — the superseded compartment-migration plan

The analysis below is the original plan that presumed a compartment move. Its own
stage-1 investigation surfaced the friction ("The WM is a LOGIC compartment, not a
rendering one"; a "host shim" would forward the synchronous consumer calls) — which
is exactly the evidence the decision above acts on. Stages 1–2 (el-free WM +
host DOM-service → the `WindowingHost` contract) already landed in P5–P7; stage 3
(decision logic INTO a compartment) is the part declined as negative-value.

### Current shape
- **Pure already:** `focus-stack.ts` (z-banding/raise/drop/topMost) + `clusters.ts`
  (cluster reflow math) — bun-tested, no DOM.
- **Decision state (DOM-free):** `entries` registry, `stack`, `activeKey`, the
  modal stack registry, activation logic, eligibility, focus-handoff.
- **DOM mechanics (now behind the `WindowingHost` contract, keyed by instanceKey):**
  geometry, z-index, active/attention attrs, resize-grip, rect reads
  (`offsetLeft`/`offsetTop`/`isConnected`/`readGeometry`), modal scrim, drag bridge.
- **Bidirectional:** host pointer events (titlebar drag, defocus) → WM decisions →
  DOM ops. The drag bridge calls back into the WM with a string key only.

### Consumers (all host-realm; none would survive a compartment move without re-plumbing)
`boot.ts`, `window.tsx` widget, `menu.ts` (`activeWindow`), `dialog-host.tsx`
(`pushModal`/`popModal`/`closeWindow`), `overlay-engine.ts`, `visual-manager.ts`.

### Stage-1 findings that drove the decision
- **Cluster reflow is irreducibly DOM-coupled** (`legacy/window-clusters.js` does
  `document.querySelectorAll` + live geometry reads) — cannot live in a no-DOM
  compartment; it is a `WindowingHost` method the host runs.
- **The WM is a LOGIC compartment, not a rendering one** — it has no `Chrome()`
  spec; a compartment move needs a host shim forwarding synchronous consumer calls
  (the `window.tsx` register-during-realize, `boot.windows()`), which is the
  smell that it belongs host-realm.
- **The drag bridge** projects only `shouldDrag(key)`/`onActivate(key)`/
  `onMoved(key)` back across — host-owned mechanics, decision callbacks by key.
