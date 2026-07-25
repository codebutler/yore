// screen-host.ts — Machines' genuinely DOM-owning residue: mounting a
// running VM's guest screen (the backend's `boot()` attaches a `<canvas>`
// etc. that the emulator paints into directly — v86/minivmac are real DOM-
// owning engines, not expressible through the no-DOM toolkit gate) into
// vm-view's `screenHost` (`Widget.hostEl`'s opaque element), and fitting the
// cb-window to the guest's native resolution afterward. Also the one lookup
// that needs a live DOM attribute read (finding the "Machines" manager
// window among `appWindows("machines")` by its `name` attribute, for the
// gallery sheet's `sheet:` anchor). index.ts stays DOM-free by treating
// every cb-window handle this file returns as an opaque value.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.
// Values crossing the `.hostEl()` boundary arrive as `unknown` and are cast
// ONCE at entry to their real DOM type.

import { appWindows } from "../../app-registry.ts";
import type { BootProgress } from "./backends/backend-types.ts";

// The VM backend seam (js/apps/machines/backends/*.js — checkJs:false, so the
// inferred surface is loose). Typed structurally to what this file calls.
interface VmBackend {
  boot(
    host: HTMLElement,
    profile: unknown,
    savedState: unknown,
    onProgress?: (p: BootProgress) => void,
    diskOverlay?: unknown,
  ): Promise<unknown>;
}

/** The one "Machines" manager cb-window among `appWindows("machines")` —
 *  which also includes every running-VM window (same app id, instance-
 *  keyed). `mountWindow` sets a window's `name` attr from its manifest
 *  title, so the manager is the one titled "Machines". Used as the gallery
 *  sheet's `sheet:` anchor. Returned as `unknown` so DOM-free callers keep
 *  treating the handle as opaque. */
export function findManagerWindow(): unknown {
  return appWindows("machines").find((w) => w.getAttribute("name") === "Machines") ?? null;
}

// Size the VM window to the guest's native screen resolution (capped to the
// viewport) so it opens at a sensible size instead of a fixed default with
// scrollbars. v86 sets the <canvas> width/height attributes when the guest
// changes video mode, so we watch those and re-fit; the inline letterbox
// sizing from backends/screen.ts scales the screen to contain within the
// host, so it's never clipped or scrolled. Ported from the classic
// vm-window.js.
function fitWindowToGuest(win: HTMLElement, host: HTMLElement): void {
  const canvas = host.querySelector("canvas");
  if (!canvas) return;
  const CHROME_W = 6; // borders
  const CHROME_H = 58; // toolbar + statusbar + borders
  const apply = () => {
    const gw = canvas.width;
    const gh = canvas.height;
    if (!gw || !gh) return;
    const w = Math.min(gw + CHROME_W, Math.round(window.innerWidth * 0.95));
    const h = Math.min(gh + CHROME_H, Math.round(window.innerHeight * 0.92));
    win.style.width = w + "px";
    win.style.height = h + "px";
  };
  apply();
  // Re-fit when the guest switches resolution (e.g. text → graphical).
  new MutationObserver(apply).observe(canvas, {
    attributes: true,
    attributeFilter: ["width", "height"],
  });
}

/**
 * Boot `backend` into `hostEl` (vm-view's `screenHost` — a `Box().hostEl()`
 * element) and fit `winEl` (the cb-window) to the guest's resolution once
 * booted. Returns the backend's `VmHandle` (opaque to the DOM-free caller).
 */
export async function bootGuestScreen(
  hostEl: unknown,
  winEl: unknown,
  backend: unknown,
  profile: unknown,
  savedState: unknown,
  onProgress?: (p: BootProgress) => void,
  diskOverlay?: unknown,
): Promise<unknown> {
  const host = hostEl as HTMLElement;
  const handle = await (backend as VmBackend).boot(
    host,
    profile,
    savedState,
    onProgress,
    diskOverlay,
  );
  fitWindowToGuest(winEl as HTMLElement, host);
  return handle;
}
