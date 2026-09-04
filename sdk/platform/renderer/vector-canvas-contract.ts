// Renderer-neutral contract for a value-backed SVG vector canvas.

export type VectorCanvasSvgTag =
  | "g"
  | "defs"
  | "linearGradient"
  | "radialGradient"
  | "stop"
  | "filter"
  | "feDropShadow"
  | "feGaussianBlur"
  | "feColorMatrix"
  | "feComponentTransfer"
  | "feFuncR"
  | "feFuncG"
  | "feFuncB"
  | "clipPath"
  | "mask"
  | "rect"
  | "circle"
  | "ellipse"
  | "line"
  | "path"
  | "polygon"
  | "polyline"
  | "text"
  | "textPath"
  | "tspan"
  | "image";

export interface VectorCanvasSvgAttributes {
  readonly x?: number | string;
  readonly y?: number | string;
  readonly x1?: number | string;
  readonly y1?: number | string;
  readonly x2?: number | string;
  readonly y2?: number | string;
  readonly cx?: number | string;
  readonly cy?: number | string;
  readonly r?: number | string;
  readonly rx?: number | string;
  readonly ry?: number | string;
  readonly width?: number | string;
  readonly height?: number | string;
  readonly d?: number | string;
  readonly points?: number | string;
  readonly viewBox?: number | string;
  readonly fill?: number | string;
  readonly stroke?: number | string;
  readonly "stroke-width"?: number | string;
  readonly "stroke-linecap"?: number | string;
  readonly "stroke-linejoin"?: number | string;
  readonly opacity?: number | string;
  readonly "fill-opacity"?: number | string;
  readonly "stroke-opacity"?: number | string;
  readonly transform?: number | string;
  readonly preserveAspectRatio?: number | string;
  readonly "font-family"?: number | string;
  readonly "font-size"?: number | string;
  readonly "font-weight"?: number | string;
  readonly "text-anchor"?: number | string;
  readonly startOffset?: number | string;
  readonly "dominant-baseline"?: number | string;
  readonly href?: number | string;
  readonly id?: number | string;
  readonly in?: number | string;
  readonly stdDeviation?: number | string;
  readonly "flood-color"?: number | string;
  readonly "flood-opacity"?: number | string;
  readonly result?: number | string;
  readonly type?: number | string;
  readonly values?: number | string;
  readonly slope?: number | string;
  readonly "fill-rule"?: number | string;
  readonly "stroke-dasharray"?: number | string;
  readonly "clip-path"?: number | string;
  readonly mask?: number | string;
  readonly dy?: number | string;
  readonly offset?: number | string;
  readonly gradientUnits?: number | string;
  readonly gradientTransform?: number | string;
  readonly "stop-color"?: number | string;
  readonly "stop-opacity"?: number | string;
  readonly filterUnits?: number | string;
  readonly filter?: number | string;
  readonly "color-interpolation-filters"?: number | string;
}

export interface VectorCanvasSvgNode {
  readonly tag: VectorCanvasSvgTag;
  /** A caller-owned semantic key. It is kept in a private renderer map and
   * never written into the DOM. */
  readonly key?: string;
  readonly hit?: VectorCanvasHit;
  readonly attrs?: VectorCanvasSvgAttributes;
  readonly text?: string;
  readonly children?: readonly VectorCanvasSvgNode[];
}

export type VectorCanvasHitKind = "rotate" | "handle" | "anchor" | "control";

export interface VectorCanvasHit {
  readonly key: string;
  readonly kind: VectorCanvasHitKind;
  readonly hpt?: { readonly index: number; readonly which: 1 | 2 };
  readonly anchor?: number;
}

export interface VectorCanvasModifiers {
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  readonly meta: boolean;
}

export interface VectorCanvasPointerSample {
  readonly phase: "down" | "move" | "up" | "cancel";
  readonly x: number;
  readonly y: number;
  readonly pointerId: number;
  readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
  readonly button: number;
  readonly buttons: number;
  readonly pressure: number;
  readonly modifiers: VectorCanvasModifiers;
  readonly hit: VectorCanvasHit | null;
}

export interface VectorCanvasDoubleClick {
  readonly x: number;
  readonly y: number;
  readonly button: number;
  readonly modifiers: VectorCanvasModifiers;
  readonly hit: VectorCanvasHit | null;
}

export interface VectorCanvasTextEditor {
  readonly key: string;
  readonly value: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly multiline?: boolean;
  readonly fontFamily?: string;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly color?: string;
}

export interface VectorCanvasState {
  readonly width: number;
  readonly height: number;
  /** Optional logical coordinates independent of the painted pixel size. */
  readonly viewBox?: VectorCanvasBounds;
  readonly content: readonly VectorCanvasSvgNode[];
  readonly overlay: readonly VectorCanvasSvgNode[];
  readonly cursor?: "default" | "crosshair";
  readonly textEditor?: VectorCanvasTextEditor;
  readonly appearance?: "plain" | "checker";
}

export interface VectorCanvasBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type VectorCanvasAction =
  | { readonly type: "focus" }
  | { readonly type: "measure"; readonly key: string };

export interface VectorCanvasTextEdit {
  readonly key: string;
  readonly text: string;
  readonly reason: "enter" | "escape" | "blur";
}
