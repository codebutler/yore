// screen-host.ts — mounting a running VM's guest screen (the backend's
// `boot()` composes a retained Canvas or TerminalSurface) into vm-view's
// retained `screenHost`, and fitting the
// yore-window to the guest's native resolution afterward. Also the one lookup
// that finds the "Machines" manager window among the app's live windows by
// `Window.name()`, for the gallery sheet's `sheet:` anchor.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The screen container arrives as a `Host` handle
// (`host.query`); the yore-window is a semantic Window
// resized through `setGeometry(...)` — neither side of this file names a DOM type.

import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import { viewport } from "../../sdk/system/environment/host.ts";
import { effect } from "../../sdk/std/signal.ts";
import type { Box, Window } from "../../sdk/gui/toolkit.ts";
import type { BootProgress, GuestDisplay, VmHandle } from "./backends/backend-types.ts";

// The VM backend seam (apps/machines/backends/*.js — checkJs:false, so the
// inferred surface is loose). Typed structurally to what this file calls.
interface VmBackend {
  boot(
    container: unknown,
    profile: unknown,
    savedState: unknown,
    onProgress?: (p: BootProgress) => void,
    diskOverlay?: unknown,
    nvram?: unknown,
    vmId?: string,
  ): Promise<VmHandle>;
}

/** The one "Machines" manager yore-window among the app's live windows —
 *  which also includes every running-VM window (same app id, instance-
 *  keyed). `mountWindow` sets a window's name from its manifest title, so
 *  the manager is the one titled "Machines". Used as the gallery sheet's
 *  `sheet:` anchor. */
export function findManagerWindow(): Window | null {
  for (const w of getAllInstanceWindows("machines")) {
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
// `win.setGeometry(...)`; guest geometry comes from the backend's
// value-only GuestDisplay channel.
function fitWindowToGuest(win: Window, host: Box, display: GuestDisplay): void {
  let latest: { width: number; height: number } | null = null;
  let waiting: (() => void) | null = null;
  let disposed = false;

  const place = () => {
    if (!latest) return;
    const { width: gw, height: gh } = latest;
    if (!gw || !gh) return;
    // Ask for the screen host itself to BE the guest resolution: the window
    // system measures everything around it — its own titlebar/borders plus the
    // app's toolbar, statusbar and console split. Those used to be a pair of
    // hand-counted constants (6 / 58) that no chrome change would update.
    win.sizeToContent(host, gw, gh);
    // Then cap the whole window to the viewport; the letterbox sizing in
    // backends/screen.ts scales the guest to fit whatever room is left.
    const vp = viewport();
    const frame = win.frame();
    const w = Math.min(frame.width, Math.round(vp.width * 0.95));
    const h = Math.min(frame.height, Math.round(vp.height * 0.92));
    if (w !== frame.width || h !== frame.height) win.setGeometry({ width: w, height: h });
  };

  // A minimized frame is display:none, so measureLayout() is 0 and
  // sizeToContent would add the guest size on every pass. Wait until the
  // window is shown; the microtask runs after showWindowGroup settles.
  const apply = (size: { width: number; height: number }) => {
    if (!size.width || !size.height) return;
    latest = size;
    if (!win.isMinimized()) {
      place();
      return;
    }
    if (waiting) return;
    waiting = effect(() => {
      const hidden = win.isSuspended() || win.isMinimized();
      if (hidden) return;
      queueMicrotask(() => {
        if (disposed || !waiting) return;
        const stop = waiting;
        waiting = null;
        stop();
        place();
      });
    });
  };

  win.own(() => {
    disposed = true;
    waiting?.();
    waiting = null;
  });
  apply(display.size());
  display.onSizeChange(apply);
}

/**
 * Boot `backend` into vm-view's retained `screenHost` and fit `winEl` (the
 * yore-window) to the guest's resolution once
 * booted. Returns the backend's `VmHandle` (opaque to the DOM-free caller).
 */
export async function bootGuestScreen(
  host: Box,
  winEl: Window,
  backend: unknown,
  profile: unknown,
  savedState: unknown,
  onProgress?: (p: BootProgress) => void,
  diskOverlay?: unknown,
  nvram?: unknown,
  vmId?: string,
): Promise<VmHandle> {
  const handle = await (backend as VmBackend).boot(
    host,
    profile,
    savedState,
    onProgress,
    diskOverlay,
    nvram,
    vmId,
  );
  if (handle.display) fitWindowToGuest(winEl, host, handle.display);
  return handle;
}
