// Burst's value-only vector scene builder.
//
// The app builds domain shapes and paint values. It never names a renderer
// element, attribute, namespace, selector, or mutable tree operation.

import type {
  VectorCanvasNode,
  VectorCanvasState,
} from "../../sdk/platform/renderer/vector-canvas-contract.ts";

export interface VectorSurfaceRoot {
  readonly nodes: readonly VectorCanvasNode[];
  readonly width: number;
  readonly height: number;
  readonly viewBox: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
}

export interface VectorSurfaceBuilder {
  readonly content: VectorSurfaceRoot;
  readonly overlay: VectorSurfaceRoot;
  setContent(nodes: readonly VectorCanvasNode[], width: number, height: number): void;
  setOverlay(nodes: readonly VectorCanvasNode[], width: number, height: number): void;
  state(options?: VectorSurfaceStateOptions): VectorCanvasState;
}

export interface VectorSurfaceStateOptions {
  readonly width?: number;
  readonly height?: number;
  readonly viewBox?: VectorCanvasState["viewBox"];
  readonly cursor?: VectorCanvasState["cursor"];
  readonly textEditor?: VectorCanvasState["textEditor"];
}

class Surface implements VectorSurfaceBuilder {
  #content: VectorSurfaceRoot = {
    nodes: [],
    width: 0,
    height: 0,
    viewBox: { x: 0, y: 0, width: 0, height: 0 },
  };
  #overlay: VectorSurfaceRoot = {
    nodes: [],
    width: 0,
    height: 0,
    viewBox: { x: 0, y: 0, width: 0, height: 0 },
  };

  get content(): VectorSurfaceRoot {
    return this.#content;
  }

  get overlay(): VectorSurfaceRoot {
    return this.#overlay;
  }

  setContent(nodes: readonly VectorCanvasNode[], width: number, height: number): void {
    this.#content = { nodes, width, height, viewBox: { x: 0, y: 0, width, height } };
  }

  setOverlay(nodes: readonly VectorCanvasNode[], width: number, height: number): void {
    this.#overlay = { nodes, width, height, viewBox: { x: 0, y: 0, width, height } };
  }

  state(options: VectorSurfaceStateOptions = {}): VectorCanvasState {
    const width = options.width ?? this.#content.width;
    const height = options.height ?? this.#content.height;
    return {
      width,
      height,
      ...(options.viewBox === undefined ? {} : { viewBox: options.viewBox }),
      content: this.#content.nodes,
      overlay: this.#overlay.nodes,
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.textEditor === undefined ? {} : { textEditor: options.textEditor }),
    };
  }
}

export function createVectorSurface(): VectorSurfaceBuilder {
  return new Surface();
}
