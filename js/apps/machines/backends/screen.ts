// screen.ts — Shared guest-screen mount for the Machines backends (v86 /
// minivmac / mock): a wrapper that absolute-fills the VM window's screen host
// (giving the guest a DEFINITE size — a plain flex parent's height is
// indefinite, so the canvas's max-height would be ignored and the guest would
// overflow) and letterbox sizing on the canvas (scale to fit, preserve
// aspect, never upscale past the guest's native resolution, never scroll).
//
// Inline styles, not a stylesheet: this module creates these elements and
// the emulator workers only paint pixels into the canvas — nothing else
// styles them, so there is no cascade to fight and no app CSS to carry.
//
// DOM-typed driver: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any`.

import { ATTR_CAPTURE_INPUT } from "../../../input-capture.ts";

/**
 * Wrap `canvas` in a centering letterbox and mount it into `container`
 * (vm-view's screen host). Returns the wrapper element.
 */
export function mountGuestScreen(container: HTMLElement, canvas: HTMLCanvasElement): HTMLElement {
  const screen = document.createElement("div");
  Object.assign(screen.style, {
    position: "absolute",
    inset: "0",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  });
  Object.assign(canvas.style, {
    display: "block",
    width: "auto",
    height: "auto",
    maxWidth: "100%",
    maxHeight: "100%",
    imageRendering: "pixelated",
  });
  // Host Start-menu shortcuts (Meta tap / Ctrl+Esc) must yield while this
  // canvas holds keyboard focus — see isInputCaptured() in input-capture.ts.
  canvas.setAttribute(ATTR_CAPTURE_INPUT, "");
  screen.appendChild(canvas);
  container.appendChild(screen);
  return screen;
}
