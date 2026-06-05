// pc-os/canvas — narrow drawing facade for visual-kind apps (wallpapers, savers).
//
// The SES compartment has no DOM access, so a visual app cannot hold a reference
// to the host canvas element. This facade is injected per-visual-launch into the
// compartment's module map (by launch-visual.ts) and exposes exactly two
// capabilities:
//
//   getSize(): { w: number; h: number }      — current canvas dimensions (CSS px)
//   redraw(fn: (s: DrawSurface) => void): void  — request one paint frame
//
// The draw callback receives a FROZEN DrawSurface (not the raw
// CanvasRenderingContext2D) via the VisualHandle's draw() — the same
// sanitization the windowed Canvas primitive uses. The surface has NO `.canvas`
// property, so a wallpaper draw callback cannot walk
// `ctx.canvas.ownerDocument.defaultView` to reach the host realm (the vector a
// raw ctx would expose). Unlike the windowed Canvas (whose draw is reactive),
// the visual-kind surface has no Solid render tree — apps run via start/stop, so
// redraw(fn) is the imperative paint primitive a pc-os/time loop drives.
//
// Each visual launch creates a FRESH instance of this facade bound to its own
// VisualHandle (buildCanvasFacade in launch-visual.ts). The instance is
// hardened before insertion into the module map. The facade holds the opaque
// VisualHandle, never a canvas element or 2D context.
import type { DrawSurface } from "/js/ui/types.ts";
import type { VisualHandle } from "/js/platform/contract/renderer.ts";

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
   * Invoke `fn` with a frozen {@link DrawSurface} (NOT the raw
   * CanvasRenderingContext2D). The surface exposes only safe 2D drawing methods
   * and props — no `.canvas` property, so the host-realm escape chain is severed.
   */
  redraw(fn: (s: DrawSurface) => void): void;
}

/**
 * Build a `CanvasFacade` bound to a {@link VisualHandle}. Called once per visual
 * launch.
 *
 * `redraw` drives the handle's `draw`, which projects the host ctx into a frozen
 * DrawSurface internally — never the raw context — so the app cannot reach
 * `ctx.canvas.ownerDocument.defaultView`. `getSize` reads backing-store
 * dimensions (the handle's `size()`) without exposing any DOM reference.
 */
export function buildCanvasFacade(surface: VisualHandle): CanvasFacade {
  return {
    getSize(): CanvasSize {
      // Read backing-store dimensions (kept current by the DPR-aware observer).
      return surface.size();
    },
    redraw(fn: (s: DrawSurface) => void): void {
      try {
        surface.draw(fn);
      } catch (err) {
        console.error("[pc-os/canvas] draw callback threw", err);
      }
    },
  };
}
