// pc-os/visual — full-window visual mount for chrome compartments.
//
// Lets the future NO-DOM desktop compartment own a viewport-sized z-indexed
// canvas for its OWN wallpaper or screensaver rendering WITHOUT being a
// separate visual-kind app. The compartment drives frames via pc-os/time.frame
// (already in the base map), calling surface.redraw each tick.
//
// The host creates the full-viewport position:fixed canvas, manages DPR sizing
// via ResizeObserver, and exposes only a frozen DrawSurface (the SAME frozen
// projection used by pc-os/canvas and the windowed Canvas primitive —
// makeDrawSurface from primitives-impl.ts:298). The compartment NEVER receives
// the canvas element or the CanvasRenderingContext2D.
//
// REUSES the existing machinery:
//   - VisualHandle.draw: projects the host ctx into the frozen 2D surface that
//     severs ctx.canvas.ownerDocument.defaultView — the SAME sanitizer the
//     windowed Canvas (applyCanvasDraw) and pc-os/canvas use.
//   - visual-manager.ts:startVisual/stopVisual: the full-viewport canvas
//     lifecycle (position:fixed, Z.background/Z.saver, pointer-events:none,
//     DPR ResizeObserver + onResize fan-out, mutual-exclusion `active` slot,
//     grid hide/restore). The canvas/ctx never leave that module.
//   - Z from focus-stack.ts: canonical z-index band values.
//
// ELEVATED CAP (chrome-only): the desktop compartment uses this to paint its
// blueprint grid / wallpaper layer. Regular apps use pc-os/canvas instead
// (injected per-launch by launch-visual.ts into a visual-kind app's module map).
//
// SES SAFETY — inert-data contract:
//   INTO the host:  string layer kind, inert callbacks (void/void).
//   OUT to compartment: frozen DrawSurface (no .canvas — severs the escape
//     chain the windowed-Canvas visual-escape-probe already validates),
//     {w,h} number pairs, and a cancel fn (void).
//   NO HTMLCanvasElement, CanvasRenderingContext2D, ResizeObserverEntry, or
//   Event is named in any exported signature or passed across the seam.
import type { DrawSurface } from "/js/ui/types.ts";
import { activePlatform } from "/js/platform/contract/index.ts";

/** {w,h} backing-store size in CSS pixels (after DPR scaling). */
export interface VisualSize {
  w: number;
  h: number;
}

/**
 * Handle returned by {@link mount} — the compartment's only interface to the
 * host canvas. All methods deal in numbers, inert callbacks, or void — never
 * a DOM node, canvas element, or event object.
 */
export interface VisualSurface {
  /** Current backing-store dimensions (CSS px). Re-read each draw frame to handle resize. */
  getSize(): VisualSize;
  /**
   * Invoke `fn` with a frozen {@link DrawSurface} — the same sanitized 2D
   * projection the windowed Canvas and pc-os/canvas facades use. The surface
   * exposes only safe drawing methods; it carries NO `.canvas` property, so
   * `surface.canvas.ownerDocument.defaultView` is not a reachable path.
   */
  redraw(fn: (s: DrawSurface) => void): void;
  /**
   * Register a callback that fires when the viewport (and therefore the canvas)
   * is resized. Returns a cancel function. `cb` receives only {w,h} numbers —
   * never a ResizeObserverEntry or Event.
   */
  onResize(cb: (size: VisualSize) => void): () => void;
  /** Remove the canvas and release all resources. */
  unmount(): void;
}

/** Options for {@link mount}. */
export interface VisualMountOpts {
  /**
   * `'background'` — rendered at Z.background (0), hides the desktop grid.
   * `'saver'`      — rendered at Z.saver (2000), above taskbar + all windows.
   */
  layer: "background" | "saver";
}

/**
 * Mount a full-viewport canvas for the chrome compartment's wallpaper or
 * screensaver. The host creates the canvas, sizes it DPR-accurately, and
 * returns an opaque {@link VisualSurface} the compartment drives via
 * `pc-os/time.frame`.
 *
 * Enforces mutual exclusion via visual-manager — only one visual is active at
 * a time (wallpaper or saver). Calling `mount` while another visual is active
 * stops the previous one first.
 *
 * Returns a {@link VisualSurface} with `getSize / redraw / onResize / unmount`.
 */
export function mount(opts: VisualMountOpts): VisualSurface {
  const kind = opts.layer === "saver" ? "saver" : "wallpaper";
  let unmounted = false;

  // Start the visual via visual-manager.ts — same path launch-visual.ts uses.
  // The displacement callback (another visual taking over) flips `unmounted` so
  // this surface's redraw/getSize become no-ops; the handle's onResize
  // subscribers are released by visual-manager's stopVisual().
  const surface = activePlatform().renderer.startVisual("chrome-desktop", kind, () => {
    unmounted = true;
  });

  const dpr = (): number => window.devicePixelRatio || 1;

  return {
    getSize(): VisualSize {
      // CSS pixels (backing-store px / DPR) so compartment draw code works in
      // CSS-px units matching the DPR-scaled ctx — mirrors v1's canvas-grid.js
      // ctx.setTransform(dpr,...) pattern.
      const { w, h } = surface.size();
      const d = dpr();
      return { w: w / d, h: h / d };
    },
    redraw(fn: (s: DrawSurface) => void): void {
      if (unmounted) return;
      try {
        // The DPR scale is applied host-side (inside surface.draw) before the
        // frozen DrawSurface reaches the compartment, so all compartment
        // coordinates are CSS pixels (matching v1 canvas-grid.js setTransform).
        surface.draw(fn, { scale: dpr() });
      } catch (err) {
        console.error("[pc-os/visual] redraw callback threw", err);
      }
    },
    onResize(cb: (size: VisualSize) => void): () => void {
      // The handle fires backing-store {w,h} numbers (never a ResizeObserverEntry
      // or canvas el); pass through unchanged.
      return surface.onResize(cb);
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      activePlatform().renderer.stopVisual();
    },
  };
}
