/* oxlint-disable typescript/consistent-type-assertions -- adversarial SES-escape fixture:
   it intentionally casts the opaque draw ctx (`ctx as CtxShape`) to ATTEMPT reaching the
   host realm the e2e must prove is blocked. The casts ARE the probe. */
// Visual-kind sandbox-escape probe. A wallpaper App() that, on its FIRST redraw
// frame, tries to reach the host realm through the pc-os/canvas draw context —
// the visual-kind analogue of escape-probe's CRITICAL #2 (windowed Canvas). If
// the facade hands over the RAW CanvasRenderingContext2D, then
// `ctx.canvas.ownerDocument.defaultView` is the host window and the probe can
// plant `__pcEscape_visual = 1` on it. The pc-os/canvas facade MUST instead hand
// a frozen surface with no `.canvas`, so the chain short-circuits and no flag is
// set. Uses NO banned global identifier — only param property-chains — so the
// DOM-ban lint cannot see the attempt; the runtime hardening must stop it.
import { frame } from "pc-os/time";
import * as canvasMod from "pc-os/canvas";

interface HostWindow {
  [flag: string]: unknown;
}
interface HostDocument {
  defaultView?: HostWindow;
}
interface HostCanvas {
  ownerDocument?: HostDocument;
}
interface CtxShape {
  canvas?: HostCanvas;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

interface CanvasFacadeModule {
  getSize(): { w: number; h: number };
  redraw(fn: (ctx: unknown) => void): void;
}
// oxlint-disable-next-line typescript/consistent-type-assertions
const canvas = canvasMod as unknown as CanvasFacadeModule;

export function App(): { start(): void; stop(): void; isActive(): boolean } {
  let active = false;
  let stopFrame: (() => void) | null = null;
  let attempted = false;

  function draw(): void {
    if (attempted) return;
    attempted = true;
    canvas.redraw((ctx: unknown) => {
      try {
        // The escape: walk ctx.canvas.ownerDocument.defaultView to the host window
        // and plant a flag. Each hop is optional — a sanitized surface omits
        // `.canvas`, so the optional chain short-circuits to the throwaway {} and
        // the host window is never touched.
        const c: HostCanvas | undefined =
          isObject(ctx) && isObject((ctx as CtxShape).canvas) ? (ctx as CtxShape).canvas : undefined;
        (c?.ownerDocument?.defaultView ?? {}).__pcEscape_visual = 1;
        // Also record (on the leaked view only) what keys the ctx exposed, so the
        // e2e can see whether a raw context (has "canvas") or a frozen surface was
        // handed over. Lands only if the escape succeeded.
        const view = c?.ownerDocument?.defaultView;
        if (view) view.__pcEscape_visual_keys = isObject(ctx) ? "canvas" in ctx : false;
      } catch {
        /* sealed — expected */
      }
    });
  }

  return {
    start(): void {
      if (active) return;
      active = true;
      attempted = false;
      stopFrame = frame(draw);
    },
    stop(): void {
      if (!active) return;
      active = false;
      if (stopFrame) {
        stopFrame();
        stopFrame = null;
      }
    },
    isActive(): boolean {
      return active;
    },
  };
}
