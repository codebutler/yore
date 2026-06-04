// pc-os/overlay — body-level toast notifications for chrome compartments.
//
// A toast is NOT a platform surface — it is AGNOSTIC policy over the one float
// primitive: an inert Toast spec (js/ui/widgets/toast.tsx) + a stacking offset +
// an auto-dismiss timer, mounted through activePlatform().renderer.mountInBody.
// There is no DOM-specific overlay engine and no OverlayHost in the platform
// contract — the renderer's float primitive is the only host dependency.
//
// ELEVATED CAP (chrome-only): regular apps use pc-os/dialog for in-dialog
// messaging; this surface-level toast is desktop-chrome UI. The compartment
// supplies only scalar strings, an optional numeric duration, and an optional
// ZERO-ARG callback; nothing host-derived crosses the seam (the Toast spec's
// action onClick ignores its event and calls onAction() with no arguments).
import { activePlatform } from "/js/platform/contract/index.ts";
import { timeout } from "/js/runtime/capabilities/time.ts";
import { popupZ } from "/js/runtime/chrome-host/window-manager/index.ts";
import { Toast } from "/js/ui/widgets/toast.tsx";

/** Options for {@link toast}. */
export interface ToastOpts {
  /** The message to display. Coerced to string. */
  text: string;
  /** Auto-dismiss after `durationMs` milliseconds. Default 4000. */
  durationMs?: number;
  /** Optional action button rendered inside the toast. */
  action?: {
    label: string;
    /** Called with ZERO arguments when the action button is clicked — no click
     *  Event is forwarded, so there is nothing for a callback to walk toward the
     *  host realm. */
    onAction(): void;
  };
}

/** Handle returned by {@link toast}. */
export interface ToastHandle {
  /** Remove the toast immediately (before auto-dismiss fires). */
  dismiss(): void;
}

// Stack offset so simultaneous toasts don't overlap (approx toast height + gap).
let stackOffset = 0;
const TOAST_GAP = 52;
const BASE_BOTTOM = 40;

/** Show a transient toast above all windows. Returns a dismiss handle. */
export function toast(opts: ToastOpts): ToastHandle {
  const text = String(opts.text ?? "");
  const duration =
    typeof opts.durationMs === "number" && isFinite(opts.durationMs) ? opts.durationMs : 4000;

  const myOffset = stackOffset;
  stackOffset += TOAST_GAP;

  let dismissed = false;
  let cancelTimer: (() => void) | null = null;
  // mountInBody returns a FloatHandle; we only need to dispose it.
  let handle: { dispose: () => void } | null = null;

  const dismiss = (): void => {
    if (dismissed) return;
    dismissed = true;
    cancelTimer?.();
    stackOffset = Math.max(0, stackOffset - TOAST_GAP);
    handle?.dispose();
  };

  const spec = Toast({
    text,
    bottom: BASE_BOTTOM + myOffset,
    action: opts.action
      ? { label: String(opts.action.label ?? ""), onAction: opts.action.onAction }
      : undefined,
    onDismiss: dismiss,
  });

  // The float wrapper carries the WM popup-band z (the single z-authority); the
  // Toast spec no longer sets its own z.
  handle = activePlatform().renderer.mountInBody(spec, popupZ());
  cancelTimer = timeout(duration, dismiss);

  return {
    dismiss(): void {
      dismiss();
    },
  };
}
