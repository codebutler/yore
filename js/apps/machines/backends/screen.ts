// screen.ts — Shared guest-screen mount for the Machines backends (v86 /
// minivmac / mock): a wrapper that absolute-fills the VM window's screen host
// (giving the guest a DEFINITE size — a plain flex parent's height is
// indefinite, so the canvas's max-height would be ignored and the guest would
// overflow) and letterbox sizing on the canvas (scale to fit, preserve
// aspect, never upscale past the guest's native resolution, never scroll).
//
// Widget modifiers style Canvas-owned screens. The remaining blit hosts still
// supply native canvases through the temporary compatibility branch below,
// while guest geometry is published as plain values for window fitting.
//
// DOM-free: uses HTMLElement primitives from sdk/platform/dom.ts.

import { Box, Canvas } from "../../../../sdk/gui/toolkit.ts";

import { ATTR_CAPTURE_INPUT } from "../../../input-capture.ts";
import type { GuestDisplay } from "./backend-types.ts";

export interface GuestScreenMount extends GuestDisplay {
  setSize(width: number, height: number): void;
  dispose(): void;
}

class MountedGuestScreen implements GuestScreenMount {
  readonly #listeners = new Set<(size: { width: number; height: number }) => void>();
  #size: { width: number; height: number };

  constructor(
    readonly root: Box,
    initialSize: { width: number; height: number },
  ) {
    this.#size = initialSize;
  }

  size(): { width: number; height: number } {
    return { ...this.#size };
  }

  setSize(width: number, height: number): void {
    const next = { width: Math.max(1, width), height: Math.max(1, height) };
    if (next.width === this.#size.width && next.height === this.#size.height) return;
    this.#size = next;
    for (const listener of this.#listeners) listener(this.size());
  }

  onSizeChange(callback: (size: { width: number; height: number }) => void): void {
    this.#listeners.add(callback);
  }

  dispose(): void {
    this.#listeners.clear();
    this.root.dispose();
  }
}

/**
 * Wrap `canvas` in a centering letterbox and mount it into `container`.
 * Canvas widgets remain owned by the Widget tree; existing native blit
 * canvases retain their current driver ownership until those hosts migrate.
 */
export function mountGuestScreen(
  container: Box,
  canvas: Canvas | HTMLElement,
  initialSize: { width: number; height: number },
): GuestScreenMount {
  const screen = new Box().absolute().inset(0).flexRow().items("center").justify("center");

  if (canvas instanceof Canvas) {
    canvas.w("auto").h("auto").maxW("100%").maxH("100%").pixelated();
    // Host Start-menu shortcuts (Meta tap / Ctrl+Esc) must yield while this
    // canvas holds keyboard focus — see isInputCaptured() in input-capture.ts.
    canvas.capturesInput();
    screen.child(canvas);
  } else {
    canvas.style.setProperty("display", "block");
    canvas.style.setProperty("width", "auto");
    canvas.style.setProperty("height", "auto");
    canvas.style.setProperty("max-width", "100%");
    canvas.style.setProperty("max-height", "100%");
    canvas.style.setProperty("image-rendering", "pixelated");
    canvas.setAttribute(ATTR_CAPTURE_INPUT, "");
    screen.__deprecated_el.append(canvas);
  }
  container.child(screen);
  return new MountedGuestScreen(screen, initialSize);
}
