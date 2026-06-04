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
//   - makeDrawSurface (primitives-impl.ts:298): the frozen 2D surface that
//     severs ctx.canvas.ownerDocument.defaultView — the SAME sanitizer the
//     windowed Canvas (applyCanvasDraw line 331) and pc-os/canvas use.
//   - visual-manager.ts:startVisual/stopVisual: the full-viewport canvas
//     lifecycle (position:fixed, Z.background/Z.saver, pointer-events:none,
//     DPR ResizeObserver, mutual-exclusion `active` slot, grid hide/restore).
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
import { makeDrawSurface } from "/js/platform/dom/renderer/primitives-impl.ts";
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
  const resizeListeners: Array<(size: VisualSize) => void> = [];

  // Start the visual via visual-manager.ts — same path launch-visual.ts uses.
  // The stopFn here is a no-op because the canvas lifecycle is owned by this
  // VisualSurface (unmount() tears it down), not by visual-manager's stop().
  const canvas = activePlatform().visual.startVisual("chrome-desktop", kind, () => {
    // Called by visual-manager if another visual displaces this one.
    resizeListeners.length = 0;
    ro.disconnect();
  });

  // DPR-aware resize: re-run sizeToDpr + notify listeners whenever the viewport
  // size changes. The ResizeObserver target is the document root (same as
  // visual-manager's shared observer), but this instance is scoped to this
  // mount's lifetime and fires compartment callbacks with plain {w,h} numbers —
  // never the ResizeObserverEntry (which carries .target = the canvas element).
  const ro = new ResizeObserver(() => {
    sizeToDpr(canvas);
    const size: VisualSize = { w: canvas.width, h: canvas.height };
    for (const cb of resizeListeners) {
      try { cb(size); } catch (err) {
        console.error("[pc-os/visual] onResize callback threw", err);
      }
    }
  });
  ro.observe(document.documentElement);

  let unmounted = false;

  return {
    getSize(): VisualSize {
      // Return CSS pixels (not backing-store pixels) so compartment draw code
      // works in CSS-px units matching the DPR-scaled ctx — mirrors v1's
      // canvas-grid.js:57 ctx.setTransform(dpr,...) pattern.
      const dpr = window.devicePixelRatio || 1;
      return { w: canvas.width / dpr, h: canvas.height / dpr };
    },
    redraw(fn: (s: DrawSurface) => void): void {
      if (unmounted) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      try {
        // Apply the DPR scale transform host-side before handing the frozen
        // DrawSurface to the compartment, so all compartment coordinates are
        // in CSS pixels (matching v1 canvas-grid.js ctx.setTransform(dpr,...)).
        const dpr = window.devicePixelRatio || 1;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        fn(makeDrawSurface(ctx));
      } catch (err) {
        console.error("[pc-os/visual] redraw callback threw", err);
      }
    },
    onResize(cb: (size: VisualSize) => void): () => void {
      resizeListeners.push(cb);
      return (): void => {
        const i = resizeListeners.indexOf(cb);
        if (i >= 0) resizeListeners.splice(i, 1);
      };
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      ro.disconnect();
      resizeListeners.length = 0;
      activePlatform().visual.stopVisual();
    },
  };
}

// ── Internal helpers ─────────────────────────────────────────────────────────

function sizeToDpr(canvas: HTMLCanvasElement): void {
  // Size the backing store to device pixels; CSS size stays at CSS pixels so
  // the canvas fills the viewport. The DPR transform is applied in redraw()
  // (not here) to keep ctx state isolated to each draw call.
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  canvas.style.width = w + "px";
  canvas.style.height = h + "px";
}
