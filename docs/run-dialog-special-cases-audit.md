# Run and dialog special-case audit

**Issue:** #2713

> **Superseded for current planning (2026-09-19).** This dated audit preserves
> the evidence that led to later fixes, but item 3's pending sheet assessment was
> completed by #994. Use the
> [2026-09-19 renderer reorientation](renderer-reorientation-20260919.md) for the
> current Run/sheet status. Run-specific presentation selectors still exist and
> require fresh evidence before removal.

Read-only audit performed 2026-09-13 across `shell/run-dialog.ts`, `sdk/system/dialog.ts`,
`sdk/system/windows/mount.ts`, `sdk/system/windows.ts`, and the dialog/window-effect renderer
hosts. The groups below distinguish confirmed active bypasses from latent failure
handling gaps and legitimate renderer behavior.

1. **Run close lifecycle — shared-policy fix active.** The former Run-only
   140 ms delayed `WindowHandle.remove()` bypass skipped shared frame state,
   effects, process notification, retained-widget disposal, and focus repair.
   `shell/run-dialog.ts:99-114` now routes the Run close through
   `destroyWindowGroup()`. Keep that shared policy call and its regression
   coverage; do not restore an app-owned removal timer.

2. **Run app-name presentation overrides — confirmed active, likely obsolete special case.**
   `sdk/platform/renderer/window-frame-renderer.ts:459-480` branches on
   `.yore-run-dialog` to force visible opacity, button pointer events, titlebar
   striping, and title background when the window is outside the activation
   stack. `sdk/platform/renderer/base-styles.ts:154-177` repeats the Run-specific
   opacity and compositor-alpha exception for HTML-in-canvas hosts. These are
   app-name checks in shared frame rendering, rather than generic modal markers.
   Run is now a normal activation-stack participant: its mount at
   `shell/run-dialog.ts:502-516` does not set `noActivate`, and `:531-535`
   explicitly activates it. Therefore these legacy exceptions should be
   verified and removed for Run, rather than preserved behind a new
   transient/no-activate semantic option. Generic dialog presentation remains
   a separate policy. Run body layout is being reviewed separately and should
   not be inferred from these CSS rules.

3. **Shared sheet appearance/dismissal — fix active but not yet verified.**
   #971 removed both sheet-entry and sheet-exit genie behavior. The earlier
   hide-before-teardown ordering was itself part of the dismissal regression:
   the exit effect must capture live content before semantic hide. The current
   shared work at `sdk/system/windows/mount.ts:719-744` delegates to
   `sheetAttachment.dismiss(...)`, whose callback applies the accepted hidden
   state after capture. `sdk/platform/renderer/dialog-host.ts:222-223,303-311`
   also snapshots and restores the parent's prior `inert` value. These fixes
   are active in the working tree but remain pending their dedicated sheet
   validation; do not describe the previous ordering as already-correct
   ordinary-close ownership.

4. **Dialog mount failure — untriggered failure-handling gap.**
   `sdk/system/dialog.ts:213-303` starts dynamic imports and handles only the fulfilled
   `mountWindow()` path. An import or mount rejection leaves the returned dialog
   promise pending and retains its `screenDialog`/`sheetDialogs` concurrency
   slot. Route rejection through the existing single settlement/cleanup path
   and cover injected import/mount failure. No production trigger was observed
   during this audit.

5. **Genie and resize cleanup — untriggered renderer failure gaps.** In
   `sdk/platform/renderer/dom-window-effects.ts:88-103`, a genie-minimize failure
   after `onPrimed` can return without restoring member visibility or compositor
   participation. At `:165-199`, an exception from the supplied resize `apply()`
   callback can leave the window hidden, compositor-skipped, and marked
   animating. Put restoration and snapshot cleanup in shared failure/finally
   paths and test failures after priming and during apply. These are generic
   renderer gaps, not Run-specific behavior; no natural production trigger was
   established.

6. **Flip executor rejection — future-proofing gap with a narrow caveat.**
   `sdk/platform/renderer/dom-window-effects.ts:57-75` clears `animating` and
   calls completion only from `Promise.all(...).then(...)`. The current native
   `WindowHandle.runFrameAnimation()` implementation returns a promise that
   resolves, so a natural asynchronous rejection is not presently established.
   Synchronous setup/map errors can still escape, and a future rejecting
   executor would strand animation flags. Add bounded cleanup around setup and
   settlement when this path is hardened; do not characterize current native
   animation as naturally rejecting.

Renderer-local `_platformElement()` access in dialog/effect hosts, backdrop
class checks, semantic-parent normalization, and process registration gated by
the app registry are legitimate in the inspected call paths. They do not erase
the explicit `.yore-run-dialog` shared-renderer special cases above.
