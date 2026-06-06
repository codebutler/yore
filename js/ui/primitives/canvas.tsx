// Canvas — <canvas> drawing surface. The DOM backend hands `draw` a frozen
// DrawSurface (the sanitized 2D facade); the Skia backend will hand it an
// SkCanvas-backed DrawSurface. The draw is REACTIVE: the host re-runs it inside
// a render-effect, so a signal read inside draw subscribes it and a signal
// change repaints — no imperative redraw() handle. Returns an inert ElementSpec
// (see ./spec.ts for the sandbox invariant).
import { dataAriaAttrs } from "./spec.ts";
import type { ElementSpec, StyleObject, StandardEventProps, BoxHandle, CanvasController, DrawSurface, WidgetTree } from "../types.ts";

export interface CanvasProps extends Pick<StandardEventProps,
  "onClick" | "onContextMenu" | "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerCancel" | "onWheel"> {
  style?: StyleObject;
  class?: string;
  width?: number;
  height?: number;
  /**
   * Host-realm draw callback, run against a frozen {@link DrawSurface}. REACTIVE:
   * any signal read inside `draw` subscribes it, so updating that signal repaints
   * the canvas — drive animation by writing a frame/time/state signal the draw
   * reads (from a pc-os/time loop), not by calling an imperative redraw.
   */
  draw?: (s: DrawSurface) => void;
  /**
   * Receives a {@link BoxHandle} once realized — for imperative ops the
   * draw can't do (getBoundingClientRect for client→canvas hit-testing, focus).
   * Painting is reactive via `draw`; this is NOT a repaint handle.
   */
  controllerRef?: (c: BoxHandle) => void;
  /**
   * Receives a {@link CanvasController} once realized — the IMPERATIVE paint
   * surface (persistent bitmap + pixel-draw + host-held undo snapshots +
   * toDataURL/image load). Use this instead of `draw` for paint-style apps that
   * accumulate strokes on pointermove; the big ImageData buffers stay host-side.
   */
  canvasRef?: (c: CanvasController) => void;
  children?: WidgetTree;
  /** `data-*` selector hooks set directly on JSX, forwarded to the <canvas>. */
  [key: `data-${string}`]: string | undefined;
  /** `aria-*` accessibility attributes set directly on JSX, forwarded to the <canvas>. */
  [key: `aria-${string}`]: string | undefined;
}

export function Canvas(props: CanvasProps = {}): ElementSpec {
  // Authored via the JSX intrinsic path, which delegates to the SAME buildSpec()
  // a direct call used — same tag ("canvas"), same attr allowlist (width/height
  // become attrs; everything else is style/class/controllerRef/children/events),
  // so the emitted spec is identical.
  const spec = (
    <canvas
      {...dataAriaAttrs(props)}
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
  );
  // `draw` is a host-realm callback, not a DOM attribute — it goes on the typed
  // `host` channel (NOT `attrs`), so the inert DOM-attr bag never carries an
  // executable callback (the impl reads spec.host.draw directly).
  if (typeof props.draw === "function") {
    spec.host = { ...spec.host, draw: props.draw };
  }
  // `canvasRef` is likewise a host-realm callback on the typed channel — the impl
  // hands it the CanvasController bound to the realized <canvas>.
  if (typeof props.canvasRef === "function") {
    spec.host = { ...spec.host, canvasRef: props.canvasRef };
  }
  return spec;
}
