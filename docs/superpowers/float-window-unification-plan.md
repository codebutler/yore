# Float / Window unification — ONE mount primitive, WM owns all z (Eric, option b)

> **END STATE = ELIMINATION, not thinning (Eric, 2026-06-04, emphatic).** Menu,
> dialog, sheet, toast, popover, tooltip are all WINDOWS. `js/platform/dom/` ends
> with the window backend ONLY — there is **no `menu-surface.tsx`, no
> `dialog-host.tsx`, no `sheet-host.ts`**; those files are DELETED. Each
> decomposes into: appearance → inert spec (`js/ui`); behavior → agnostic policy
> (`js/runtime`); "DOM" → window capabilities (mount, `measure`, geometry, z,
> attach-to-parent, focus, dismiss) + inert-spec handlers `realize()` wires + the
> popup-registry. The target per-surface-file line count is ZERO, not "thinner".
> Do NOT stop at thinning. See the [[everything-floating-is-a-window]] memory.

**Decision (Eric, 2026-06-04):** collapse the two parallel "floating layer"
mechanisms into one. Today the codebase has TWO mount paths + TWO z-authorities +
TWO lifecycle coordinators for things that are all "a positioned layer with a
z-order and a dispose":

| Concern | Windows (+ modal dialogs) | Popups (menu / toast / popover / tooltip) |
|---|---|---|
| mount | `mountWindow` → cb-window frame | `mountInBody` (bare float) |
| z | WM `createZAllocator` bands | hardcoded `Z.*` constants (`Z.modal`) |
| lifecycle | WM (focus stack, close cascade) | `popup-registry` (Esc / click-outside / focus-loss) |

A modal **dialog is already a window** (`mountWindow({ modal: true })`), which
proves popups *can* be windows — so the split is an inconsistency, not a law.

**The chosen shape (option b):** the **bare float is the one irreducible mount
primitive** (`mountInBody` — create a positioned layer, realize a spec inside,
return `{ dispose }`); a **window = float + chrome + WM-registration**; a
**popup = float + WM-z + dismiss policy**. The **WM becomes the single z-authority
for ALL bands** (window / sticky / alwaysOnTop / modal / **popup**) — the separate
`Z.*` popup constants die. Popups stay lightweight (no chrome frame); only their
z + lifecycle route through the WM.

## Why (b) over (a) "everything is a literal window"
(a) would make a tooltip/menu carry the full cb-window frame (titlebar/resize/body
scaffolding) with most features flagged off — dead weight. (b) keeps the float
minimal and layers "window-ness" on top, while still giving the single z-authority
(b)'s real goal. Same end state for z; lighter popups.

## Target end-state
- `mountInBody(spec) → { el, contentEl, dispose }` stays as the bare primitive.
- The WM owns a `popup` z-band (above `modal`, below `saver`) and exposes
  `popupZ()`; every popup (menu / toast / popover / tooltip) gets its z from
  there. No `Z.modal`/hardcoded z in any popup path.
- Eventually the modal band also allocates through the WM (today it is
  `Z.modal + n*2` in index.ts) so the allocator is the sole z source.
- The `popup-registry` (Esc-topmost / click-outside-subtree / focus-loss cascade)
  reconciles with the WM as the popup-lifecycle arm — the WM is the one place that
  knows the full front-to-back order of windows AND popups.

## Stages (each gated + LIVE-verified; this is the desktop's most critical subsystem)
1. **Toast z via the WM (proof slice).** Add the `popup` band + `popupZ()` to the
   WM; the toast (already inert-spec + agnostic-policy over `mountInBody`) gets its
   z from `popupZ()` instead of `Z.modal`. Verify: toast renders above windows,
   stacks, auto-dismisses, action fires; escape-e2e BLOCKED. ← THIS COMMIT.
2. **Menus + popovers z via the WM.** `menu-surface` / any popover stop importing
   `Z.modal`; route through `popupZ()`. Flyouts alloc later → stack above parents.
   Verify menu-e2e 23/23 + flyout stacking.
3. **Modal band through the allocator.** Replace `Z.modal + n*2` in index.ts with
   a `modal` band in `createZAllocator` (keep the scrim = modalZ−1 pairing).
4. **Reconcile the popup-registry into the WM.** The biggest, most careful step —
   make the WM the single front-to-back authority for windows + popups, with the
   registry's dismiss semantics (Esc-topmost, click-outside-subtree, focus-loss)
   as WM popup-lifecycle. Adversarial-review before commit.
5. **Delete the dead `Z.*` popup constant** once nothing references it.

## Stage 6 — dialog-host folds into the base window mount (Eric, 2026-06-04)

"Why does dom/ have a dialog-host at all? — it should be base window handling."
Correct: after the DialogController + DialogWindow-spec extractions, `dialog-host`'s
remaining mount is a VERBATIM duplicate of the base app mount —
`boot.ts:104-125` (`createElement` → `attachShadow` → `adoptResetSheet` →
`makeEmotionInstance` → `mountWidget`) and `dialog-host.tsx` do the identical five
steps. `dialog-host` exists only because dialogs historically mounted themselves.

Fix: extract ONE `mountWindowHost(specThunk) → { host, shadow, dispose }`
primitive (the shared body-shadow window mount) into the renderer
(js/platform/dom/renderer/), and have BOTH `boot.mountAppWindow` AND the dialog
path use it. Then a dialog is: build the `DialogWindow` spec → `mountWindowHost`
→ wire `DialogController` + the window `captureKeyboard`/`pushWindowHandler` seam
(NOT the bespoke `document.keydown` listener — same seam Filer uses) + sheet glue.
`dialog-host`'s bespoke mount + key listener disappear; `openDialog` becomes a
thin composition over base window handling (it can live wherever the dialog
capability is wired, no separate host file). Touches the critical app-launch
path, so do it on fresh context + verify app-launch AND dialogs live before commit.

## Done criteria
No popup path hardcodes a z; `popupZ()` (WM) is the only popup z source; the
`Z.*` map carries only the structural band bases the allocator reads; menus /
toasts / dialogs / popovers all stack correctly relative to windows + each other
under one authority; escape-e2e BLOCKED throughout.
