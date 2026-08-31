// screen-host.ts — mounting a running VM's guest screen (the backend's
// `boot()` attaches a `<canvas>` that the emulator paints into directly) into
// vm-view's `screenHost` (`Widget.hostEl`'s opaque element), and fitting the
// yore-window to the guest's native resolution afterward. Also the one lookup
// that finds the "Machines" manager window among the app's live handles by
// `WindowHandle.name()`, for the gallery sheet's `sheet:` anchor.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The screen container arrives as a `Host` handle
// (`host.query`, `sdk/platform/dom.ts`); the yore-window is a WindowHandle
// resized through `setFrame(...)` — neither side of this file names a DOM type.

import { appWindows } from "../../app-registry.ts";
import { viewport, observeElementAttrs } from "../../../sdk/platform/dom.ts";
import type { Box } from "../../../sdk/gui/toolkit.ts";
import { windowHandle } from "../../../sdk/platform/window.ts";
import type { BootProgress } from "./backends/backend-types.ts";

// The VM backend seam (js/apps/machines/backends/*.js — checkJs:false, so the
// inferred surface is loose). Typed structurally to what this file calls.
interface VmBackend {
  boot(
    container: unknown,
    profile: unknown,
    savedState: unknown,
    onProgress?: (p: BootProgress) => void,
    diskOverlay?: unknown,
  ): Promise<unknown>;
}

/** The one "Machines" manager yore-window among the app's live windows —
 *  which also includes every running-VM window (same app id, instance-
 *  keyed). `mountWindow` sets a window's name from its manifest title, so
 *  the manager is the one titled "Machines". Used as the gallery sheet's
 *  `sheet:` anchor. */
export function findManagerWindow(): unknown {
  for (const w of appWindows("machines")) {
    if (w.name() === "Machines") return w;
  }
  return null;
}

// Size the VM window to the guest's native screen resolution (capped to the
// viewport) so it opens at a sensible size instead of a fixed default with
// scrollbars. v86 sets the <canvas> width/height attributes when the guest
// changes video mode, so we watch those and re-fit; the inline letterbox
// sizing from backends/screen.ts scales the screen to contain within the
// host, so it's never clipped or scrolled. Ported from the classic
// vm-window.js. `win` is an opaque yore-window handle, resized through
// `windowHandle(win).setFrame(...)`; `host` is the screenHost `.hostEl()`
// box — `host.query`/`observeElementAttrs`/`canvasSize` do the actual DOM work.
function fitWindowToGuest(win: unknown, host: Box): void {
  const canvas = host.__deprecated_el.querySelector("canvas");
  if (!(canvas instanceof HTMLCanvasElement)) return;
  const CHROME_W = 6; // borders
  const CHROME_H = 58; // toolbar + statusbar + borders
  const apply = () => {
    const { width: gw, height: gh } = { width: canvas.width, height: canvas.height };
    if (!gw || !gh) return;
    const vp = viewport();
    const w = Math.min(gw + CHROME_W, Math.round(vp.width * 0.95));
    const h = Math.min(gh + CHROME_H, Math.round(vp.height * 0.92));
    windowHandle(win).setFrame({ width: w, height: h });
  };
  apply();
  // Re-fit when the guest switches resolution (e.g. text → graphical).
  observeElementAttrs(canvas, ["width", "height"], apply);
}

/**
 * Boot `backend` into `hostEl` (vm-view's `screenHost` — a `Box().hostEl()`
 * element) and fit `winEl` (the yore-window) to the guest's resolution once
 * booted. Returns the backend's `VmHandle` (opaque to the DOM-free caller).
 */
export async function bootGuestScreen(
  hostEl: Box,
  winEl: unknown,
  backend: unknown,
  profile: unknown,
  savedState: unknown,
  onProgress?: (p: BootProgress) => void,
  diskOverlay?: unknown,
): Promise<unknown> {
  const handle = await (backend as VmBackend).boot(
    hostEl,
    profile,
    savedState,
    onProgress,
    diskOverlay,
  );
  fitWindowToGuest(winEl, hostEl);
  return handle;
}
