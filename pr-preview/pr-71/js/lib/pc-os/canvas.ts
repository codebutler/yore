// pc-os/canvas — narrow drawing facade for visual-kind apps (wallpapers, savers).
//
// The SES compartment has no DOM access, so a visual app cannot hold a reference
// to the host canvas element. This facade is injected per-visual-launch into the
// compartment's module map (by launch-visual.ts) and exposes exactly two
// capabilities:
//
//   getSize(): { w: number; h: number }   — current canvas dimensions (CSS px)
//   redraw(fn: (ctx: unknown) => void): void  — request one paint frame
//
// The draw callback receives a FROZEN SURFACE (not the raw CanvasRenderingContext2D)
// via `makeDrawSurface` from pc-ui-dom/primitives-impl.ts — the same sanitization
// the windowed Canvas primitive uses. The surface has NO `.canvas` property, so
// a wallpaper draw callback cannot walk `ctx.canvas.ownerDocument.defaultView`
// to reach the host realm (the vector a raw ctx would expose).
//
// Each visual launch creates a FRESH instance of this facade bound to its own
// canvas element (buildCanvasFacade in launch-visual.ts). The instance is
// hardened before insertion into the module map.
import { makeDrawSurface } from "/js/lib/pc-ui-dom/primitives-impl.ts";

/** Resolved canvas dimensions in CSS pixels. */
export interface CanvasSize {
  w: number;
  h: number;
}

/** The per-visual-launch canvas facade injected into the app's module map. */
export interface CanvasFacade {
  /** Current canvas dimensions (CSS pixels). Re-read each draw frame to handle resize. */
  getSize(): CanvasSize;
  /**
   * Invoke `fn` with a frozen draw surface (NOT the raw CanvasRenderingContext2D).
   * The surface exposes only safe 2D drawing methods and props — no `.canvas`
   * property, so the host-realm escape chain is severed.
   */
  redraw(fn: (ctx: unknown) => void): void;
}

/**
 * Build a `CanvasFacade` bound to `canvas`. Called once per visual launch.
 *
 * `redraw` passes a frozen `makeDrawSurface` to the app callback — never the raw
 * context — so the app cannot reach `ctx.canvas.ownerDocument.defaultView`.
 * `getSize` reads backing-store dimensions (set by the resize observer in
 * visual-manager.ts) without exposing any DOM reference.
 */
export function buildCanvasFacade(canvas: HTMLCanvasElement): CanvasFacade {
  return {
    getSize(): CanvasSize {
      // Read backing-store dimensions (set by the DPR-aware resize observer).
      return { w: canvas.width, h: canvas.height };
    },
    redraw(fn: (ctx: unknown) => void): void {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      try {
        fn(makeDrawSurface(ctx));
      } catch (err) {
        console.error("[pc-os/canvas] draw callback threw", err);
      }
    },
  };
}
