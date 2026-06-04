// Body-level overlay contract — the transient toast surface a platform target
// provides. The pc-os/overlay facade (chrome-compartment-facing) delegates to
// the active platform's implementation. DOM impl: js/platform/dom/surfaces/
// overlay-engine.ts. Type-only (DOM-banned at the value level).
//
// The payload types are DEFINED here (the contract owns its vocabulary); the DOM
// impl + the facade import them — the arrow points dom/facade → contract. Every
// field is a scalar or an argument-less inert callback, so nothing host-derived
// crosses the host→compartment seam.

/** Options for {@link OverlayHost.toast}. */
export interface ToastOpts {
  /** The message to display. Coerced to string host-side. */
  text: string;
  /** Auto-dismiss after `durationMs` milliseconds. Default 4000. */
  durationMs?: number;
  /** Optional action button rendered inside the toast. */
  action?: {
    label: string;
    /**
     * Called with ZERO arguments when the action button is clicked.
     * No click Event is forwarded — there is nothing for a malicious callback
     * to walk toward the host realm.
     */
    onAction(): void;
  };
}

/** Handle returned by {@link OverlayHost.toast}. */
export interface ToastHandle {
  /** Remove the toast immediately (before auto-dismiss fires). */
  dismiss(): void;
}

/** Body-level transient toasts surfaced above all windows. */
export interface OverlayHost {
  /** Show a transient toast above all windows. Returns a dismiss handle. */
  toast(opts: ToastOpts): ToastHandle;
}
