import type { RenderResult } from "../../../platform/renderer/types.ts";
import type {
  VectorCanvasAction,
  VectorCanvasBounds,
  VectorCanvasDoubleClick,
  VectorCanvasPointerSample,
  VectorCanvasState,
  VectorCanvasTextEdit,
} from "../../../platform/renderer/vector-canvas-contract.ts";
import { Widget } from "./widget.ts";

export type {
  VectorCanvasAction,
  VectorCanvasBounds,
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

export class VectorCanvas extends Widget {
  constructor(state: VectorCanvasState = EMPTY_STATE) {
    super("vector-canvas");
    this.content({ vectorCanvas: state });
    this.grow().flexCol().minW(0).minH(0);
  }

  scene(state: VectorCanvasState): this {
    return this.content({ vectorCanvas: state });
  }

  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  measureNode(key: string): VectorCanvasBounds | null {
    const result = this.#command({ type: "measure", key });
    return result?.type === "vector-canvas-measure" ? result.bounds : null;
  }

  exportSvg(): string {
    const result = this.#command({ type: "export-svg" });
    if (result?.type !== "vector-canvas-svg") {
      throw new Error("VectorCanvas must be mounted before it can be exported");
    }
    return result.source;
  }

  exportPng(
    options: { readonly scale?: number; readonly region?: VectorCanvasBounds } = {},
  ): Promise<string> {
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

  onVectorPointer(handler: (sample: VectorCanvasPointerSample) => void): this {
    return this.onVectorCanvasPointerEvent((event) => handler(event.sample));
  }

  onVectorDoubleClick(handler: (click: VectorCanvasDoubleClick) => void): this {
    return this.onVectorCanvasDoubleClickEvent((event) => handler(event.click));
  }

  onTextEdit(handler: (edit: VectorCanvasTextEdit) => void): this {
    return this.onVectorCanvasTextEditEvent((event) => handler(event.edit));
  }

  #command(action: VectorCanvasAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "vector-canvas", id: this.id, action });
  }
}
