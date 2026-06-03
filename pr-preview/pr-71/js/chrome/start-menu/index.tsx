// Start menu chrome compartment — privileged NO-DOM SES compartment.
//
// Chrome() returns ONE full-viewport position:fixed Box (data-start-menu-layer)
// that acts as both the click-outside backdrop and the container for the panel
// + flyout. The host (boot.ts) realizes it and appends it to body.
//
// 0 DOM ops — no realize/document/withActiveCss/addEventListener, no
// globalThis.innerWidth. All host reach is through inert capabilities:
//   pc-os/apps  — isStartMenuOpen/onStartMenuChange/toggleStartMenu + appsByKind
//   pc-os/time  — timeout for close animation delay
//
// Open/close state is driven by the same seam the Start button uses:
// isStartMenuOpen() + onStartMenuChange(). The compartment subscribes to
// onStartMenuChange and reflects the state in a reactive signal. Click-outside
// and Esc-close route back through toggleStartMenu() so the host bool stays in
// sync with the compartment's rendered state.
import { Box } from "pc-ui";
import type { BoxController } from "pc-ui";
import { createSignal, createEffect } from "solid";
import {
  isStartMenuOpen,
  onStartMenuChange,
  toggleStartMenu,
} from "pc-os/apps";
import { timeout } from "pc-os/time";
import { LAYER_STYLE, CLOSE_MS } from "./start-menu-recipe.ts";
import { StartPanel } from "./panel.tsx";
import { createFlyoutController } from "./flyout.tsx";

// Placeholder hostname for the sidebar. Real net-fs identity is deferred
// (backlog: shell-identity-hostname). Boot passes this constant.
const HOST_NAME = "THE-DEN-LAPTOP";

/** Chrome factory — called once by loadChrome. Returns the backdrop+panel spec. */
export function Chrome() {
  // ── Open/mounted signals ──────────────────────────────────────────────────
  // `open` mirrors the host's start-menu bool.
  // `mounted` stays true through the close animation so the panel can play
  // translateY(100%) before unmounting.
  const [open, setOpen] = createSignal(isStartMenuOpen());
  const [mounted, setMounted] = createSignal(isStartMenuOpen());

  // ── Flyout controller ─────────────────────────────────────────────────────
  // Created here (not inside StartPanel) so the flyout can be rendered as a
  // DIRECT function child of the backdrop Box. A function child inside a nested
  // reactive slot (i.e., inside the mounted? check) would be processed by
  // toInsertable, which eagerly evaluates function children in arrays — meaning
  // the flyout would not re-render reactively when its own signals change.
  // By rendering it as a direct child of the layer, appendChildren wires it
  // with its own insert + marker, giving it a proper reactive slot.
  const flyout = createFlyoutController(() => { if (open()) toggleStartMenu(); });

  // Permanent subscription — the compartment lives for the process lifetime.
  onStartMenuChange((o: boolean) => {
    if (o) {
      setMounted(true);
      // One tick delay so the panel is in the DOM before the open transition.
      timeout(16, () => setOpen(true));
    } else {
      setOpen(false);
      flyout.close();
      // Keep mounted through the close animation, then unmount.
      timeout(CLOSE_MS, () => setMounted(false));
    }
  });

  // ── Backdrop layer ─────────────────────────────────────────────────────────
  // When open: pointerEvents:auto → captures click-outside.
  // When closed: pointerEvents:none → transparent.
  // Two direct function children:
  //   1. The panel (mounted only while open or closing).
  //   2. The flyout — a separate reactive slot so flyout signal changes re-render
  //      without a full panel remount.

  return (
    <Box
      style={LAYER_STYLE}
      data-start-menu-layer=""
      controllerRef={(ctrl: BoxController) => {
        createEffect(() => {
          // Toggle pointer-events reactively: capture clicks only when open.
          ctrl.setStyle("pointerEvents", open() ? "auto" : "none");
        });
      }}
      onPointerDown={() => {
        // Only close on direct backdrop clicks (not bubbled from the panel).
        // The panel stops propagation on its own onPointerDown so events that
        // reach here originated on the transparent backdrop.
        if (!open()) return;
        toggleStartMenu();
      }}
    >
      {() => mounted()
        ? (
          <StartPanel
            hostName={HOST_NAME}
            isOpen={open}
            close={() => { if (open()) toggleStartMenu(); }}
            flyout={flyout}
          />
        )
        : null
      }
      {() => flyout.renderFlyout()}
    </Box>
  );
}
