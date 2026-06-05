// Modal scrim — the pointer-blocking backdrop the window manager mounts behind a
// desktop modal. NOT a window-specific platform service: it is a body-level
// float (a styled Box) composed through the renderer's GENERIC `mountInBody`, so
// the platform backend stays concept-free (no scrim/modal concept in the
// contract). A desktop modal gets a full-viewport scrim that dismisses on a
// direct press (v1 dialog-host.js:40-43); sheets get no WM scrim — the sheet host
// owns a parent-tracking dim instead.
import { Box } from "/js/ui/primitives.ts";
import { activePlatform } from "/js/platform/contract/index.ts";

/**
 * Mount the modal scrim one z below `modalZ` (the modal window's z). Returns a
 * disposer the WM runs on popModal. `onDismiss` (desktop modals only) is called
 * with NO ARGS on a direct scrim press; the press is swallowed so it never
 * reaches the window beneath.
 */
export function mountModalScrim(id: string, modalZ: number, onDismiss?: () => void): { dispose: () => void } {
  const spec = (
    <Box
      data-modal-scrim={id}
      style={{
        position: "fixed",
        inset: "0",
        background: "rgba(0, 0, 0, 0.35)",
        cursor: "var(--cursor-not-allowed)",
        opacity: "0",
        transition: "opacity 120ms ease-out",
      }}
      // Dismiss on pointerdown (the first event of a real click); preventDefault
      // here suppresses the compatibility mousedown, and the scrim is childless so
      // the press is always a direct scrim hit (no e.target check needed). The
      // event is never forwarded — onDismiss takes NO args, so no host ref crosses.
      onPointerDown={(e: PointerEvent) => {
        if (onDismiss) onDismiss();
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
  const handle = activePlatform().renderer.mountInBody(spec, modalZ - 1);
  // Fade in on the next frame — opacity starts at 0 so the transition animates.
  requestAnimationFrame(() => handle.contentBox.setStyle("opacity", "1"));
  return { dispose: () => handle.dispose() };
}
