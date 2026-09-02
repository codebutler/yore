// screen.ts — Shared guest-screen mount for the Machines backends (v86 /
// minivmac / mock): a wrapper that absolute-fills the VM window's screen host
// (giving the guest a DEFINITE size — a plain flex parent's height is
// indefinite, so the canvas's max-height would be ignored and the guest would
// overflow) and letterbox sizing on the canvas (scale to fit, preserve
// aspect, never upscale past the guest's native resolution, never scroll).
//
// Guest geometry is published as plain values for window fitting; every
// backend supplies a retained Canvas and native realization stays private.

import { RBox as Box } from "../../../../sdk/gui/widgets/box.ts";
import { RCanvas as Canvas } from "../../../../sdk/gui/widgets/canvas.ts";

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
 * The Canvas remains owned by the retained Widget tree.
 */
export function mountGuestScreen(
  container: Box,
  canvas: Canvas,
  initialSize: { width: number; height: number },
): GuestScreenMount {
  const screen = new Box().absolute().inset(0).flexRow().items("center").justify("center");

  canvas.w("auto").h("auto").maxW("100%").maxH("100%").pixelated();
  // Host Start-menu shortcuts (Meta tap / Ctrl+Esc) must yield while this
  // canvas holds keyboard focus — see isInputCaptured() in input-capture.ts.
  canvas.capturesInput();
  screen.child(canvas);
  container.child(screen);
  return new MountedGuestScreen(screen, initialSize);
}
