// screen-host.ts — Machines' genuinely DOM-owning residue: mounting a
// running VM's guest screen (the backend's `boot()` attaches a `<canvas>`
// etc. that the emulator paints into directly — v86/minivmac are real DOM-
// owning engines, not expressible through the no-DOM toolkit gate) into
// vm-view's `screenHost` (`Widget.hostEl`'s opaque element), and fitting the
// cb-window to the guest's native resolution afterward. Also the one lookup
// that needs a live DOM attribute read (finding the "Machines" manager
// window among `appWindows("machines")` by its `name` attribute, for the
// gallery sheet's `sheet:` anchor). index.ts stays DOM-free by treating
// every cb-window handle this file returns as an opaque value (same
// contract as atlas's map-canvas.ts / stickies' stickies-window.ts).
//
// Note the no-DOM app gate (tsconfig.nodom.json via check-app-nodom.mjs)
// still type-checks this file: it's reached transitively from index.ts, so
// the file not being named in the "files" list does not exempt it (see
// atlas's map-canvas.ts / stickies' stickies-window.ts for the established
// precedent). This file survives that gate the same way those do — by never
// spelling a DOM lib type/global by name (`document`, `HTMLElement`,
// `MutationObserver`, …). Every DOM value crossing the `.hostEl()` boundary
// is `any` from there on, so the file degrades to `any`-typed plumbing under
// the no-dom lib and resolves to real DOM behavior under the root
// tsconfig.json (which has the "dom" lib) — both configs type-check it clean.

import { appWindows } from "../../app-registry.js";

// Never spell `window`/`MutationObserver` as bare globals (they don't exist
// under the no-DOM lib) — reach them off `globalThis` cast to `any` instead.
const g: any = globalThis;

/** The one "Machines" manager cb-window among `appWindows("machines")` —
 *  which also includes every running-VM window (same app id, instance-
 *  keyed). `mountWindow` sets a window's `name` attr from its manifest
 *  title, so the manager is the one titled "Machines". Used as the gallery
 *  sheet's `sheet:` anchor. */
export function findManagerWindow(): any {
  return appWindows("machines").find((w: any) => w.getAttribute("name") === "Machines") ?? null;
}

// Size the VM window to the guest's native screen resolution (capped to the
// viewport) so it opens at a sensible size instead of a fixed default with
// scrollbars. v86 sets the <canvas> width/height attributes when the guest
// changes video mode, so we watch those and re-fit; the inline letterbox
// sizing from backends/screen.js scales the screen to contain within the
// host, so it's never clipped or scrolled. Ported from the classic
// vm-window.js.
function fitWindowToGuest(winEl: unknown, hostEl: unknown): void {
  const win: any = winEl;
  const host: any = hostEl;
  const canvas = host.querySelector("canvas");
  if (!canvas) return;
  const CHROME_W = 6; // borders
  const CHROME_H = 58; // toolbar + statusbar + borders
  const apply = () => {
    const gw = canvas.width;
    const gh = canvas.height;
    if (!gw || !gh) return;
    const w = Math.min(gw + CHROME_W, Math.round(g.innerWidth * 0.95));
    const h = Math.min(gh + CHROME_H, Math.round(g.innerHeight * 0.92));
    win.style.width = w + "px";
    win.style.height = h + "px";
  };
  apply();
  // Re-fit when the guest switches resolution (e.g. text → graphical).
  new g.MutationObserver(apply).observe(canvas, {
    attributes: true,
    attributeFilter: ["width", "height"],
  });
}

/**
 * Boot `backend` into `hostEl` (vm-view's `screenHost` — a `Box().hostEl()`
 * element) and fit `winEl` (the cb-window) to the guest's resolution once
 * booted. Returns the backend's `VmHandle`.
 */
export async function bootGuestScreen(
  hostEl: unknown,
  winEl: unknown,
  backend: any,
  profile: any,
  savedState: unknown,
): Promise<any> {
  const host: any = hostEl;
  const handle = await backend.boot(host, profile, savedState);
  fitWindowToGuest(winEl, host);
  return handle;
}
