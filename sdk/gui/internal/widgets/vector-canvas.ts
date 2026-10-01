import type { RenderResult } from "../../../platform/renderer/types.ts";
import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasPngOptions,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
} from "../../../platform/renderer/vector-canvas-contract.ts";
import { Widget } from "./widget.ts";

export type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasEllipse,
  VectorCanvasGroup,
  VectorCanvasHandleRef,
  VectorCanvasImage,
  VectorCanvasLine,
  VectorCanvasPath,
  VectorCanvasPngOptions,
  VectorCanvasPoint,
  VectorCanvasRectangle,
  VectorCanvasShape,
  VectorCanvasText,
  VectorCanvasColorStop,
  VectorCanvasDoubleClick,
  VectorCanvasEffect,
  VectorCanvasHit,
  VectorCanvasModifiers,
  VectorCanvasNode,
  VectorCanvasPointerSample,
  VectorCanvasPaint,
  VectorCanvasPathPoint,
  VectorCanvasState,
  VectorCanvasStroke,
  VectorCanvasTextEdit,
  VectorCanvasTextEditor,
  VectorCanvasTransform,
} from "../../../platform/renderer/vector-canvas-contract.ts";

const EMPTY_STATE: VectorCanvasState = { width: 640, height: 480, content: [], overlay: [] };

/**
 * A vector drawing: rectangles, ellipses, lines, paths, images and text,
 * given as a scene of values and drawn crisp at any size. An overlay of
 * outlines and handles sits above the artwork, presses report the shape or
 * handle under the pointer, and the artwork exports as SVG or PNG. Burst is
 * built on it.
 *
 * @example
 * ```wren
 * import "gui/vector" for VectorCanvas
 * import "std/color" for Color
 * var poster = VectorCanvas.new()
 * poster.scene = {
 *   "width": 200, "height": 120, "overlay": [],
 *   "content": [
 *     {"kind": "rectangle", "x": 10, "y": 10, "width": 180, "height": 100, "radius": 12,
 *      "paint": {"type": "solid", "color": Color.accent}},
 *     {"kind": "text", "x": 100, "y": 66, "value": "Hello", "fontFamily": "VT323",
 *      "fontSize": 32, "alignment": "center", "paint": {"type": "solid", "color": Color.window}}
 *   ]
 * }
 * ```
 *
 * @example
 * ```ts
 * import { Color, VectorCanvas } from "../../sdk/gui/toolkit.ts";
 * const poster = new VectorCanvas({
 *   width: 200,
 *   height: 120,
 *   overlay: [],
 *   content: [{ kind: "ellipse", cx: 100, cy: 60, radiusX: 80, radiusY: 40,
 *     paint: { type: "solid", color: Color.accent } }],
 * });
 * ```
 *
 * @wren-control icon=shapes size=320x240 min=40x30 event=VectorPointer
 * @wren-category Pictures
 */
export class VectorCanvas extends Widget {
  #state: VectorCanvasState;

  /** A canvas showing a scene (an empty 640×480 one if none is given). */
  constructor(state: VectorCanvasState = EMPTY_STATE) {
    super("vector-canvas");
    this.#state = state;
    this.content({ vectorCanvas: state });
    // A scene bigger than the box (the empty 640×480 one, in a small box)
    // is cut at the box's edge rather than drawn over its neighbours.
    this.grow().flexCol().minW(0).minH(0).clip();
  }

  /** Shows a scene: its size, artwork, overlay, cursor and any open text field. */
  scene(state: VectorCanvasState): this {
    this.#state = state;
    return this.content({ vectorCanvas: state });
  }

  /** The scene showing. */
  getScene(): VectorCanvasState {
    return this.#state;
  }

  /** Puts the keyboard focus on the canvas (its open text field, if any). */
  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  /** Where the shape with this key is drawn, in scene units (null: no such shape, or not shown). */
  measureNode(key: string): VectorCanvasBounds | null {
    const result = this.#command({ type: "measure", key });
    return result?.type === "vector-canvas-measure" ? result.bounds : null;
  }

  /** The artwork as an SVG document (theme colours written as they paint now). */
  exportSvg(): string {
    const result = this.#command({ type: "export-svg" });
    if (result?.type !== "vector-canvas-svg") {
      throw new Error("VectorCanvas must be mounted before it can be exported");
    }
    return result.source;
  }

  /** The artwork as a PNG `data:` URL, at `scale` pixels per unit, optionally one region of it. */
  exportPng(options: VectorCanvasPngOptions = {}): Promise<string> {
    const result = this.#command({
      type: "export-png",
      scale: options.scale ?? 1,
      ...(options.region === undefined ? {} : { region: options.region }),
    });
    if (result?.type !== "vector-canvas-png") {
      return Promise.reject(new Error("VectorCanvas must be mounted before it can be exported"));
    }
    return result.dataUrl;
  }

  /**
   * A pointer went down, moved, came up or was lost over the scene: where,
   * which buttons and modifiers, and the overlay handle under it.
   *
   * @wren-design
   */
  onVectorPointer(handler: (sample: VectorCanvasPointerSample) => void): this {
    return this.onVectorCanvasPointerEvent((event) => handler(event.sample));
  }

  /** The scene was double-clicked. */
  onVectorDoubleClick(handler: (click: VectorCanvasDoubleClick) => void): this {
    return this.onVectorCanvasDoubleClickEvent((event) => handler(event.click));
  }

  /** The open text field closed: the shape's key, its text, and how the edit ended. */
  onTextEdit(handler: (edit: VectorCanvasTextEdit) => void): this {
    return this.onVectorCanvasTextEditEvent((event) => handler(event.edit));
  }

  #command(action: VectorCanvasAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "vector-canvas", id: this.id, action });
  }
}
