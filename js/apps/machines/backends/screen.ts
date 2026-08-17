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
// DOM-free: uses HTMLElement primitives from sdk/platform/dom.ts.

import { type Host } from "../../../../sdk/platform/dom.ts";

import { ATTR_CAPTURE_INPUT } from "../../../input-capture.ts";

/**
 * Wrap `canvas` in a centering letterbox and mount it into `container`
 * (vm-view's screen host — an opaque `.hostEl()` handout). `canvas` is a
 * platform `HTMLElement` (every caller now builds its guest-screen canvas through
 * `sdk/platform/dom.ts`/`engine-host.ts`, never a raw element). Returns the
 * wrapper element.
 */
export function mountGuestScreen(container: Host, canvas: HTMLElement): HTMLElement {
  const screen = document.createElement("div");
  screen.style.setProperty("position", "absolute");
  screen.style.setProperty("inset", "0");
  screen.style.setProperty("display", "flex");
  screen.style.setProperty("alignItems", "center");
  screen.style.setProperty("justifyContent", "center");

  const canvasEl = canvas;
  canvasEl.style.setProperty("display", "block");
  canvasEl.style.setProperty("width", "auto");
  canvasEl.style.setProperty("height", "auto");
  canvasEl.style.setProperty("maxWidth", "100%");
  canvasEl.style.setProperty("maxHeight", "100%");
  canvasEl.style.setProperty("imageRendering", "pixelated");
  // Host Start-menu shortcuts (Meta tap / Ctrl+Esc) must yield while this
  // canvas holds keyboard focus — see isInputCaptured() in input-capture.ts.
  canvasEl.setAttribute(ATTR_CAPTURE_INPUT, "");

  screen.append(canvasEl);
  container.mount(screen);
  return screen;
}
