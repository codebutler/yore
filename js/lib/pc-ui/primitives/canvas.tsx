// Canvas — <canvas> drawing surface. Phase 1 wires the element + a 2D-context
// fallback draw path; the Skia binding (`draw(skCanvas)`) arrives with the
// canvas backend. `draw` is carried so Viewer (Phase 7) can use it now; the DOM
// impl hands it a CanvasRenderingContext2D. Returns an inert ElementSpec (see
// ./spec.ts for the sandbox invariant).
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
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("canvas"), same attr allowlist (width/height
  // become attrs; everything else is style/class/controllerRef/children/events),
  // so the emitted spec is identical.
  const spec = (
    <canvas
      width={props.width}
      height={props.height}
      style={props.style}
      class={props.class}
      controllerRef={props.controllerRef}
      onClick={props.onClick}
      onContextMenu={props.onContextMenu}
      onPointerDown={props.onPointerDown}
      onPointerMove={props.onPointerMove}
      onPointerUp={props.onPointerUp}
      onPointerCancel={props.onPointerCancel}
      onWheel={props.onWheel}
    >
      {props.children}
    </canvas>
  ) as ElementSpec;
  // `draw` is a host-realm callback, not a DOM attribute — it goes on the typed
  // `host` channel (NOT `attrs`), so the inert DOM-attr bag never carries an
  // executable callback (the impl reads spec.host.draw directly).
  if (typeof props.draw === "function") {
    spec.host = { ...spec.host, draw: props.draw };
  }
  return spec;
}
