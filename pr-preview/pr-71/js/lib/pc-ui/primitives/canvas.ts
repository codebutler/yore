// Canvas — <canvas> drawing surface. Phase 1 wires the element + a 2D-context
// fallback draw path; the Skia binding (`draw(skCanvas)`) arrives with the
// canvas backend. `draw` is carried so Viewer (Phase 7) can use it now; the DOM
// impl hands it a CanvasRenderingContext2D. Returns an inert ElementSpec (see
// ./spec.ts for the sandbox invariant).
import { buildSpec } from "./spec.ts";
import type { ElementSpec, StyleObject, StandardEventProps, CanvasController, WidgetTree } from "../types.ts";

export interface CanvasProps extends Pick<StandardEventProps,
  "onClick" | "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onWheel"> {
  style?: StyleObject;
  class?: string;
  width?: number;
  height?: number;
  // Host-realm draw callback. The DOM backend passes a 2D context; the canvas
  // backend will pass an SkCanvas. Apps treat it as opaque draw target.
  draw?: (ctx: unknown) => void;
  // Receives a CanvasController (BoxController + redraw()) once realized — call
  // redraw() from a frame/interval loop (pc-os/time) to animate.
  controllerRef?: (c: CanvasController) => void;
  children?: WidgetTree;
}

export function Canvas(props: CanvasProps = {}): ElementSpec {
  const spec = buildSpec("canvas", props as Record<string, unknown>, ["width", "height"]);
  // `draw` is a host-realm callback, not a DOM attribute — it goes on the typed
  // `host` channel (NOT `attrs`), so the inert DOM-attr bag never carries an
  // executable callback (the impl reads spec.host.draw directly).
  if (typeof props.draw === "function") {
    spec.host = { ...(spec.host ?? {}), draw: props.draw };
  }
  return spec;
}
