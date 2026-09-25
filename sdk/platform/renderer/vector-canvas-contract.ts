// Renderer-neutral contract for a value-backed vector drawing surface.
//
// This is intentionally a domain vocabulary. Applications describe shapes,
// paint, text, and input targets; the renderer decides whether those become
// SVG, a native canvas, or another implementation. Native element names,
// attributes, namespaces, and tree mutation APIs must not cross this seam.

import type { ThemeColor } from "./types.ts";

/**
 * A colour in a vector scene: a CSS colour literal (`"#1e90ff"`, `"none"`), or
 * a retained `ThemeColor` — a theme token or a light/dark pair — which the
 * renderer keeps live, so it follows the accent and the colour scheme without
 * the scene being rebuilt. Export (SVG/PNG) writes the colour it paints now.
 */
export type VectorCanvasColor = string | ThemeColor;

export type VectorCanvasPaint =
  | { readonly type: "solid"; readonly color: VectorCanvasColor }
  | {
      readonly type: "linear-gradient";
      readonly angle: number;
      readonly stops: readonly VectorCanvasColorStop[];
    }
  | { readonly type: "radial-gradient"; readonly stops: readonly VectorCanvasColorStop[] };

export interface VectorCanvasColorStop {
  readonly offset: number;
  readonly color: VectorCanvasColor;
}

export interface VectorCanvasStroke {
  readonly color: VectorCanvasColor;
  readonly width: number;
  readonly alignment?: "center" | "inside" | "outside";
  readonly cap?: "butt" | "round" | "square";
  readonly join?: "miter" | "round" | "bevel";
  readonly dash?: readonly number[];
}

export type VectorCanvasEffect =
  | {
      readonly type: "shadow";
      readonly color: VectorCanvasColor;
      readonly blur: number;
      readonly dx: number;
      readonly dy: number;
    }
  | { readonly type: "glow"; readonly color: VectorCanvasColor; readonly blur: number }
  | { readonly type: "blur"; readonly amount: number }
  | { readonly type: "adjust"; readonly brightness: number; readonly saturation: number };

export type VectorCanvasTransform =
  | { readonly type: "rotate"; readonly degrees: number; readonly cx: number; readonly cy: number }
  | {
      readonly type: "scale";
      readonly x: number;
      readonly y: number;
      readonly sx: number;
      readonly sy: number;
    };

export interface VectorCanvasPathPoint {
  readonly x: number;
  readonly y: number;
  readonly handleIn?: readonly [number, number];
  readonly handleOut?: readonly [number, number];
}

interface VectorCanvasNodeBase {
  /** A caller-owned semantic key retained by the renderer for hit testing. */
  readonly key?: string;
  readonly hit?: VectorCanvasHit;
  readonly paint?: VectorCanvasPaint;
  readonly stroke?: VectorCanvasStroke;
  readonly effects?: readonly VectorCanvasEffect[];
  readonly opacity?: number;
  readonly transform?: VectorCanvasTransform;
}

export type VectorCanvasNode =
  | (VectorCanvasNodeBase & {
      readonly kind: "group";
      readonly children: readonly VectorCanvasNode[];
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "rectangle";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly radius?: number;
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "ellipse";
      readonly cx: number;
      readonly cy: number;
      readonly radiusX: number;
      readonly radiusY: number;
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "line";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "path";
      readonly points?: readonly VectorCanvasPathPoint[];
      readonly rings?: readonly (readonly { readonly x: number; readonly y: number }[])[];
      readonly closed?: boolean;
      readonly evenOdd?: boolean;
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "image";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly source: string;
    })
  | (VectorCanvasNodeBase & {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly value: string;
      readonly fontFamily: string;
      readonly fontSize: number;
      readonly fontWeight?: number;
      readonly alignment?: "left" | "center" | "right";
      readonly lineHeight?: number;
    });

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
  readonly color?: VectorCanvasColor;
}

export interface VectorCanvasState {
  readonly width: number;
  readonly height: number;
  /** Optional logical coordinates independent of the painted pixel size. */
  readonly viewBox?: VectorCanvasBounds;
  readonly content: readonly VectorCanvasNode[];
  readonly overlay: readonly VectorCanvasNode[];
  readonly cursor?: "default" | "crosshair";
  readonly textEditor?: VectorCanvasTextEditor;
  /** `checker` (default): the artwork at its own size on a transparency
   *  checkerboard, flush at the widget's top-left — the host supplies any
   *  backdrop and scrolling (Burst hosts it on an `Artboard`). `plain`: no
   *  checkerboard, stretched to the widget. */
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
  | { readonly type: "measure"; readonly key: string }
  | { readonly type: "export-svg" }
  | {
      readonly type: "export-png";
      readonly scale: number;
      readonly region?: VectorCanvasBounds;
    };

export interface VectorCanvasTextEdit {
  readonly key: string;
  readonly text: string;
  readonly reason: "enter" | "escape" | "blur";
}
