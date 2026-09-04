// Focus preservation capability for shell takeover surfaces.

export interface FocusRestoreToken {
  readonly kind: "focus-restore";
}

const targets = new WeakMap<FocusRestoreToken, HTMLElement>();

/** Capture the currently focused page element, if it is not the body. */
export function captureFocus(): FocusRestoreToken | null {
  if (typeof document === "undefined") return null;
  const target = document.activeElement;
  if (!target || target === document.body) return null;
  const token: FocusRestoreToken = { kind: "focus-restore" };
  targets.set(token, target as HTMLElement);
  return token;
}

/** Restore a previously captured focus target when it is still usable. */
export function restoreFocus(token: FocusRestoreToken | null): void {
  if (!token) return;
  const target = targets.get(token);
  if (!target?.isConnected) return;
  try {
    target.focus();
  } catch {
    // The target may have been detached between the connectivity check and focus.
  }
}
