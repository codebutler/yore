// DialogController — the AGNOSTIC dialog-session policy (no DOM). It owns the
// settle-once guard, the resolve, the one-sheet-per-parent registry (opening a
// second dialog on a focused window cancels the prior sheet), and the
// Escape→cancel / Enter→accept key decision. It drives a DialogSurface (the DOM
// adapter — dialog-host.tsx — that builds the modal Window, mounts it in a fresh
// shadow, wires the keydown + buttons + focus + sheet glue, and provides the DOM
// teardown). The same host-policy shape as MenuController: this module touches no
// node; the surface owns every DOM resource.

/** The DOM resources the controller tears down on settle (in order) — supplied
 *  by the surface, which owns them. */
export interface DialogSurface {
  /** Drop the capture-phase key listener. */
  offKeys(): void;
  /** Detach the sheet glue (dim + parent-follow), if this is a sheet. */
  detachSheet(): void;
  /** Trigger the WM close (onBeforeClose guard → popModal → unregister → remove). */
  closeWindow(): void;
  /** Dispose the Solid mount root. */
  disposeMount(): void;
  /** Remove the host div from the document. */
  removeHost(): void;
}

/** A live dialog session — the surface reports button clicks + keys here. */
export interface DialogSession {
  /** Resolve the dialog with `value` and tear it down — runs once. */
  settle(value: unknown): void;
  /** A key was pressed while the dialog is up — Escape cancels, Enter accepts. */
  onKey(key: string): void;
}

export interface DialogSessionOpts {
  /** Resolved on Escape / titlebar-× / scrim-dismiss. */
  cancelValue: unknown;
  /** Resolved on Enter (the caller pre-resolves acceptValue ?? last button). */
  acceptValue: unknown;
  /** The parent window's instanceKey when this is a SHEET, else null (desktop modal). */
  parentKey: string | null;
  /** Settle the host's promise with the chosen value. */
  resolve: (value: unknown) => void;
}

// One open sheet per parent window (D11): instanceKey → the prior sheet's cancel.
// Module-global so a second dialog on the same focused window cancels the first.
const openSheets = new Map<string, () => void>();

/**
 * Begin a dialog session over `surface`. Registers the sheet (cancelling any
 * prior on the same parent) and returns the settle/onKey hooks the surface wires
 * to its buttons + key listener. settle() runs the teardown order once:
 * offKeys → detachSheet → closeWindow → disposeMount → removeHost → resolve.
 */
export function createDialogSession(surface: DialogSurface, opts: DialogSessionOpts): DialogSession {
  let settled = false;

  const settle = (value: unknown): void => {
    if (settled) return;
    settled = true;
    if (opts.parentKey) openSheets.delete(opts.parentKey);
    surface.offKeys();
    surface.detachSheet();
    surface.closeWindow();
    surface.disposeMount();
    surface.removeHost();
    opts.resolve(value);
  };

  // Cancel any prior sheet on this parent, then claim the slot.
  if (opts.parentKey) {
    openSheets.get(opts.parentKey)?.();
    openSheets.set(opts.parentKey, () => settle(opts.cancelValue));
  }

  return {
    settle,
    onKey: (key: string): void => {
      if (key === "Escape") settle(opts.cancelValue);
      else if (key === "Enter") settle(opts.acceptValue);
    },
  };
}
