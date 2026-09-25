// v86-abs-pointer.ts — pure helper for v86's seamless (absolute) mouse (#727).
//
// v86 emulates VMware's absolute pointing device ("vmmouse", the `vmware`
// device in libv86.js on I/O port 0x5658). When a guest's vmmouse driver
// activates the absolute protocol the device raises a `vmware-absolute-mouse`
// bus event, and thereafter consumes `mouse-absolute [x, y, w, h]` events —
// scaling x/w and y/h into the 0..0xFFFF VMMouse range guest-side. Wiring that
// up lets the desktop track the host pointer 1:1 with NO click-to-capture / Esc
// dance — the same seamless UX QEMU gets from usb-tablet.
//
// The machines backend disables v86's own DOM mouse adapter (it runs the engine
// in a worker with its own canvas capture), so this path is otherwise dark. The
// backend (v86.ts) now auto-switches to seamless mode on that guest signal —
// nicer than a static per-profile flag, since a guest that only enables vmmouse
// once its GUI starts flips mid-session. This module is the DOM-free math:
// clamp the host pointer to the canvas and produce the payload v86's device
// expects. Pure (no DOM), so it loads under `bun test`.

/** A minimal rect — a DOMRect satisfies this structurally, but we avoid the DOM
 *  type so this module stays importable headless. */
export interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** v86's `mouse-absolute` bus payload: pointer offset within the canvas plus the
 *  canvas dimensions (the device scales x/w, y/h to the absolute range). */
export type AbsPayload = [x: number, y: number, w: number, h: number];

/**
 * Map a host pointer position to v86's `mouse-absolute` payload: the pointer
 * offset within the canvas (clamped to it) plus the canvas dimensions. The
 * guest-side device divides x by w and y by h, so a degenerate 0-size rect is
 * coerced to 1 to keep that division finite.
 */
export function v86AbsPayload(clientX: number, clientY: number, rect: CanvasRect): AbsPayload {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const x = Math.max(0, Math.min(w, clientX - rect.left));
  const y = Math.max(0, Math.min(h, clientY - rect.top));
  return [x, y, w, h];
}
