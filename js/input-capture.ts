// Input-capture detection — leaf module (no listeners, safe under bun test).
//
// Machines guest canvases opt in with ATTR_CAPTURE_INPUT so host Start-menu
// shortcuts (Meta tap / Ctrl+Esc in meta-tracker + start-menu) yield while
// the guest owns the keyboard. Pointer lock alone is also enough signal
// ("cursor captured by guest").

/** Opt-in marker — set on Machines guest canvases via mountGuestScreen. */
export const ATTR_CAPTURE_INPUT = "data-capture-input";

/** Minimal document surface `isInputCaptured` reads — real `Document` or a test double. */
export type InputCaptureDoc = {
  pointerLockElement: { hasAttribute?: (name: string) => boolean } | null;
  activeElement: {
    hasAttribute: (name: string) => boolean;
    shadowRoot?: { activeElement: { hasAttribute: (name: string) => boolean } | null } | null;
  } | null;
};

/**
 * True when an app currently owns keyboard input — pointer-lock capture
 * (relative mouse / "cursor captured by guest") or a focused element
 * marked with {@link ATTR_CAPTURE_INPUT} (absolute-pointer guests keep
 * keyboard without a lock). Host Start-menu shortcuts must yield.
 *
 * `document.pointerLockElement` / `document.activeElement` both retarget
 * to the shadow host when the real target lives in a shadow root — a
 * non-null lock is enough; for focus we pierce one shadow to the canvas.
 */
export function isInputCaptured(doc: InputCaptureDoc = document): boolean {
  if (doc.pointerLockElement) return true;
  const host = doc.activeElement;
  if (!host) return false;
  const deep = host.shadowRoot?.activeElement ?? host;
  return !!deep?.hasAttribute(ATTR_CAPTURE_INPUT);
}
