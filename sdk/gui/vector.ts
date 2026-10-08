// vector.ts — the toolkit's vector drawing widget, a Wren module of its own
// ("gui/vector") so a program that does not use it does not compile its
// scene vocabulary. TypeScript imports it from toolkit.ts, which re-exports
// this file.

/**
 * Vector drawing: `VectorCanvas`, a scene of shapes given as values — drawn crisp at any size, with an overlay of handles, hit-tested presses and SVG/PNG export.
 *
 * @example
 * ```wren
 * import "gui/vector" for VectorCanvas
 * var canvas = VectorCanvas.new()
 * ```
 *
 * @example
 * ```ts
 * import { VectorCanvas } from "../../sdk/gui/toolkit.ts";
 * const canvas = new VectorCanvas();
 * ```
 *
 * @wren-service
 */
export {
  VectorCanvas,
  vectorText,
  type VectorCanvasTextContent,
  type VectorCanvasAction,
  type VectorCanvasBounds,
  type VectorCanvasColorStop,
  type VectorCanvasDoubleClick,
  type VectorCanvasEffect,
  type VectorCanvasEllipse,
  type VectorCanvasGroup,
  type VectorCanvasHandleRef,
  type VectorCanvasHit,
  type VectorCanvasImage,
  type VectorCanvasLine,
  type VectorCanvasModifiers,
  type VectorCanvasNode,
  type VectorCanvasPaint,
  type VectorCanvasPath,
  type VectorCanvasPathPoint,
  type VectorCanvasPngOptions,
  type VectorCanvasPoint,
  type VectorCanvasPointerSample,
  type VectorCanvasRectangle,
  type VectorCanvasShape,
  type VectorCanvasState,
  type VectorCanvasStroke,
  type VectorCanvasText,
  type VectorCanvasTextEdit,
  type VectorCanvasTextEditor,
  type VectorCanvasTransform,
} from "./internal/widgets/vector-canvas.ts";
