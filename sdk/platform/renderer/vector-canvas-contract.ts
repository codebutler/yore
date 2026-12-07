// Renderer-neutral contract for a value-backed vector drawing surface.
//
// This is intentionally a domain vocabulary. Applications describe shapes,
// paint, text, and input targets; the renderer decides whether those become
// SVG, a native canvas, or another implementation. Native element names,
// attributes, namespaces, and tree mutation APIs must not cross this seam.

import type { Color } from "../../std/color.ts";
import type { StyledTextState } from "./types.ts";

/**
 * How a vector shape is filled: one colour (`solid`), a gradient along an
 * angle (`linear-gradient`) or out from its centre (`radial-gradient`), or
 * not at all (`none`). A theme colour stays live: it follows the accent and
 * the colour scheme without the scene being rebuilt, and export (SVG/PNG)
 * writes the colour it paints now.
 */
export type VectorCanvasPaint =
  | {
      /** "solid", "linear-gradient", "radial-gradient" or "none". */
      readonly type: "solid";
      /** A solid fill's colour. */
      readonly color: Color;
    }
  | {
      readonly type: "linear-gradient";
      /** A linear gradient's direction, in degrees (90: left to right). */
      readonly angle: number;
      /** A gradient's colours, by offset. */
      readonly stops: readonly VectorCanvasColorStop[];
    }
  | { readonly type: "radial-gradient"; readonly stops: readonly VectorCanvasColorStop[] }
  | { readonly type: "none" };

/** One colour of a gradient. */
export interface VectorCanvasColorStop {
  /** Where the colour sits along the gradient, 0 to 1. */
  readonly offset: number;
  /** The colour. */
  readonly color: Color;
}

/** A shape's outline. */
export interface VectorCanvasStroke {
  /** The outline's colour. */
  readonly color: Color;
  /** Its width, in scene units. */
  readonly width: number;
  /** Where it sits on the shape's edge: "center" (default), "inside" or "outside". */
  readonly alignment?: "center" | "inside" | "outside";
  /** How open ends finish: "butt" (default), "round" or "square". */
  readonly cap?: "butt" | "round" | "square";
  /** How corners join: "miter" (default), "round" or "bevel". */
  readonly join?: "miter" | "round" | "bevel";
  /** Dash and gap lengths, repeating (none: a solid line). */
  readonly dash?: readonly number[];
}

/** A visual effect on a shape: a drop/inner shadow, a glow, a bevel, a blur, or a colour adjustment. */
export type VectorCanvasEffect =
  | {
      /** "shadow", "glow", "bevel", "blur" or "adjust". */
      readonly type: "shadow";
      /** A shadow's or glow's colour. */
      readonly color: Color;
      /** How far a shadow or glow spreads, or a blur's radius. */
      readonly blur: number;
      /** A shadow's horizontal offset. */
      readonly dx: number;
      /** A shadow's vertical offset. */
      readonly dy: number;
      /** Cast the shadow inside the shape instead of behind it. */
      readonly inner?: boolean;
    }
  | { readonly type: "glow"; readonly color: Color; readonly blur: number }
  | {
      readonly type: "bevel";
      /** Bevel style: "inner" (default, raised inner rim), "outer" (raised outer rim) or "inset" (sunken inner rim). */
      readonly mode?: "inner" | "outer" | "inset";
      /** The bevel rim's thickness, in scene units. */
      readonly depth: number;
      /** How softly the bevel rim blends, in scene units. */
      readonly soft: number;
      /** Light source angle, in degrees (135: top-left). */
      readonly angle?: number;
    }
  | {
      readonly type: "blur";
      /** A blur's radius. */
      readonly amount: number;
    }
  | {
      readonly type: "adjust";
      /** An adjustment's brightness (1: unchanged). */
      readonly brightness: number;
      /** An adjustment's contrast (1: unchanged). */
      readonly contrast?: number;
      /** An adjustment's saturation (1: unchanged). */
      readonly saturation: number;
    };

/** A shape's transform: a rotation about a point, or a scale from one. */
export type VectorCanvasTransform =
  | {
      /** "rotate" or "scale". */
      readonly type: "rotate";
      /** A rotation's angle, in degrees clockwise. */
      readonly degrees: number;
      /** The rotation's centre, x. */
      readonly cx: number;
      /** The rotation's centre, y. */
      readonly cy: number;
    }
  | {
      readonly type: "scale";
      /** The point a scale is from, x. */
      readonly x: number;
      /** The point a scale is from, y. */
      readonly y: number;
      /** The horizontal factor. */
      readonly sx: number;
      /** The vertical factor. */
      readonly sy: number;
    };

/** A point of a path, with its curve handles (relative to the point). */
export interface VectorCanvasPathPoint {
  /** The point's x. */
  readonly x: number;
  /** The point's y. */
  readonly y: number;
  /** The handle the curve arrives along, as [dx, dy]. */
  readonly handleIn?: readonly [number, number];
  /** The handle the curve leaves along, as [dx, dy]. */
  readonly handleOut?: readonly [number, number];
}

/** A point of a polygon ring. */
export interface VectorCanvasPoint {
  /** The point's x. */
  readonly x: number;
  /** The point's y. */
  readonly y: number;
}

/** What every vector shape can carry: its key, hit target, paint, outline, effects, opacity and transform. */
export interface VectorCanvasShape {
  /** A key of the caller's: pointer samples and `measureNode` name the shape by it. */
  readonly key?: string;
  /** A handle the shape stands for (a selection handle in an overlay). */
  readonly hit?: VectorCanvasHit;
  /** How the shape is filled. */
  readonly paint?: VectorCanvasPaint;
  /** The shape's outline. */
  readonly stroke?: VectorCanvasStroke;
  /** Effects on the shape, in order. */
  readonly effects?: readonly VectorCanvasEffect[];
  /** How opaque the shape is, 0 to 1. */
  readonly opacity?: number;
  /** The shape's transform. */
  readonly transform?: VectorCanvasTransform;
}

/** Shapes drawn together, transformed and faded as one. */
export interface VectorCanvasGroup extends VectorCanvasShape {
  /** The node's kind: "group", "rectangle", "ellipse", "line", "path", "image" or "text". */
  readonly kind: "group";
  /** A group's shapes, back to front. */
  readonly children: readonly VectorCanvasNode[];
}

/** A rectangle, its corners optionally rounded. */
export interface VectorCanvasRectangle extends VectorCanvasShape {
  readonly kind: "rectangle";
  /** The left edge (a rectangle's or an image's), or a text's anchor x. */
  readonly x: number;
  /** The top edge (a rectangle's or an image's), or a text's baseline y. */
  readonly y: number;
  /** A rectangle's or an image's width. */
  readonly width: number;
  /** A rectangle's or an image's height. */
  readonly height: number;
  /** A rectangle's corner radius. */
  readonly radius?: number;
}

/** An ellipse. */
export interface VectorCanvasEllipse extends VectorCanvasShape {
  readonly kind: "ellipse";
  /** An ellipse's centre, x. */
  readonly cx: number;
  /** An ellipse's centre, y. */
  readonly cy: number;
  /** An ellipse's horizontal radius. */
  readonly radiusX: number;
  /** An ellipse's vertical radius. */
  readonly radiusY: number;
}

/** A straight line. */
export interface VectorCanvasLine extends VectorCanvasShape {
  readonly kind: "line";
  /** A line's start, x. */
  readonly x1: number;
  /** A line's start, y. */
  readonly y1: number;
  /** A line's end, x. */
  readonly x2: number;
  /** A line's end, y. */
  readonly y2: number;
}

/** A path: curved points, or straight-edged rings (a polygon with holes). */
export interface VectorCanvasPath extends VectorCanvasShape {
  readonly kind: "path";
  /** A path's points, with their curve handles. */
  readonly points?: readonly VectorCanvasPathPoint[];
  /** A path's straight-edged rings (each closed). */
  readonly rings?: readonly (readonly VectorCanvasPoint[])[];
  /** The path's last point joins its first. */
  readonly closed?: boolean;
  /** Overlapping parts are filled by the even-odd rule (holes) instead of nonzero. */
  readonly evenOdd?: boolean;
}

/** A picture, by address. */
export interface VectorCanvasImage extends VectorCanvasShape {
  readonly kind: "image";
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** An image's address (a data: URL, or one the desktop serves). */
  readonly source: string;
}

/** A line or block of text. */
export interface VectorCanvasText extends VectorCanvasShape {
  readonly kind: "text";
  readonly x: number;
  readonly y: number;
  /** A text's words (a newline starts a line). */
  readonly value: string;
  /** A text's font family (CSS). */
  readonly fontFamily: string;
  /** A text's size, in scene units. */
  readonly fontSize: number;
  /** A text's weight (400 normal, 700 bold). */
  readonly fontWeight?: number;
  /** How a text sits on its anchor: "left" (default), "center" or "right". */
  readonly alignment?: "left" | "center" | "right";
  /** A text's line height, as a multiple of its size. */
  readonly lineHeight?: number;
  /** Where a text's `y` is: "em-top" (default) — the first baseline is one
   *  font size below it, SVG's convention; "line-top" — the top of the first
   *  line, its baseline the font's ascent below. A box read back with
   *  `measureNode` is a "line-top" text's own `x`/`y`, so storing it and
   *  drawing from it keeps the text in place. */
  readonly verticalOrigin?: "em-top" | "line-top";
  /** Bold, italic, underlined, struck-through, coloured or sized parts of
   *  the text: runs (sdk/gui/styled-text.ts) lowered by `vectorText` (`Vector.text` in Wren).
   *  A run's link, icon, background, font or baseline shift is refused. */
  readonly styled?: StyledTextState;
}

/** One shape of a vector scene. */
export type VectorCanvasNode =
  | VectorCanvasGroup
  | VectorCanvasRectangle
  | VectorCanvasEllipse
  | VectorCanvasLine
  | VectorCanvasPath
  | VectorCanvasImage
  | VectorCanvasText;

/** What a hit target is: a rotation knob, a resize handle, a path anchor, or a curve control point. */
export type VectorCanvasHitKind = "rotate" | "handle" | "anchor" | "control";

/** Which curve handle of a path point: the point's index and 1 (in) or 2 (out). */
export interface VectorCanvasHandleRef {
  /** The path point's index. */
  readonly index: number;
  /** 1: the handle the curve arrives along; 2: the one it leaves along. */
  readonly which: 1 | 2;
}

/** A hit target an overlay shape stands for: what a press on it grabs. */
export interface VectorCanvasHit {
  /** The target's key (a handle's name, "nw", "rotate"…). */
  readonly key: string;
  /** What the target is. */
  readonly kind: VectorCanvasHitKind;
  /** A curve control point's handle. */
  readonly hpt?: VectorCanvasHandleRef;
  /** A path anchor's index. */
  readonly anchor?: number;
}

/** The modifier keys held. */
export interface VectorCanvasModifiers {
  /** Shift is held. */
  readonly shift: boolean;
  /** Alt (Option) is held. */
  readonly alt: boolean;
  /** Control is held. */
  readonly ctrl: boolean;
  /** Command (or the Windows key) is held. */
  readonly meta: boolean;
}

/** A pointer pressed, moved, released or lost over the scene, in scene units. */
export interface VectorCanvasPointerSample {
  /** "down", "move", "up" or "cancel". */
  readonly phase: "down" | "move" | "up" | "cancel";
  /** Where, x (scene units). */
  readonly x: number;
  /** Where, y (scene units). */
  readonly y: number;
  /** Which pointer (one per finger or pen). */
  readonly pointerId: number;
  /** "mouse", "touch", "pen" or "unknown". */
  readonly pointerType: "mouse" | "touch" | "pen" | "unknown";
  /** The button that changed: 0 primary, 1 middle, 2 secondary. */
  readonly button: number;
  /** The buttons held, as bits (1 primary, 2 secondary, 4 middle). */
  readonly buttons: number;
  /** A pen's pressure, 0 to 1. */
  readonly pressure: number;
  /** The modifier keys held. */
  readonly modifiers: VectorCanvasModifiers;
  /** The overlay hit target under the pointer, or null. */
  readonly hit: VectorCanvasHit | null;
}

/** A double-click on the scene, in scene units. */
export interface VectorCanvasDoubleClick {
  /** Where, x (scene units). */
  readonly x: number;
  /** Where, y (scene units). */
  readonly y: number;
  /** The button: 0 primary. */
  readonly button: number;
  /** The modifier keys held. */
  readonly modifiers: VectorCanvasModifiers;
  /** The overlay hit target under the pointer, or null. */
  readonly hit: VectorCanvasHit | null;
}

/** An in-place text field over the scene, editing a text shape. */
export interface VectorCanvasTextEditor {
  /** The text shape's key (the edit reports it). */
  readonly key: string;
  /** The text to start from. */
  readonly value: string;
  /** The field's left edge (scene units). */
  readonly x: number;
  /** The field's top edge. */
  readonly y: number;
  /** The field's width. */
  readonly width: number;
  /** The field's height. */
  readonly height: number;
  /** Enter breaks a line (Escape or a click elsewhere ends the edit). */
  readonly multiline?: boolean;
  /** The text's font family (CSS). */
  readonly fontFamily?: string;
  /** The text's size. */
  readonly fontSize?: number;
  /** The text's line height. */
  readonly lineHeight?: number;
  /** The text's colour. */
  readonly color?: Color;
}

/** A vector scene: its size, its shapes, an overlay of handles, and an open text field. */
export interface VectorCanvasState {
  /** The scene's width, in pixels. */
  readonly width: number;
  /** The scene's height, in pixels. */
  readonly height: number;
  /** Optional logical coordinates independent of the painted pixel size. */
  readonly viewBox?: VectorCanvasBounds;
  /** The artwork, back to front (export writes it). */
  readonly content: readonly VectorCanvasNode[];
  /** Selection outlines and handles, drawn above the artwork (never exported). */
  readonly overlay: readonly VectorCanvasNode[];
  /** The pointer's look over the scene. */
  readonly cursor?:
    | "default"
    | "crosshair"
    | "grab"
    | "grabbing"
    | "zoom-in"
    | "zoom-out"
    | "move"
    | "copy"
    | "pointer"
    | "text";
  /** A text field editing a text shape in place. */
  readonly textEditor?: VectorCanvasTextEditor;
  /** `checker` (default): the artwork at its own size on a transparency
   *  checkerboard, flush at the widget's top-left — the host supplies any
   *  backdrop and scrolling (Burst hosts it on an `Artboard`). `plain`: no
   *  checkerboard, stretched to the widget. */
  readonly appearance?: "plain" | "checker";
}

/** What a renderer draws: the scene less its text field, which the toolkit
 *  places over it as an ordinary text area (sdk/gui VectorCanvas). */
export type VectorCanvasScene = Omit<VectorCanvasState, "textEditor">;

/** A rectangle in scene units. */
export interface VectorCanvasBounds {
  /** Its left edge. */
  readonly x: number;
  /** Its top edge. */
  readonly y: number;
  /** Its width. */
  readonly width: number;
  /** Its height. */
  readonly height: number;
}

/** How a scene is exported as a PNG. */
export interface VectorCanvasPngOptions {
  /** Pixels per scene unit (1 by default). */
  readonly scale?: number;
  /** The part of the scene to export (all of it by default). */
  readonly region?: VectorCanvasBounds;
}

/** A command to a mounted canvas's renderer. `rasterize` draws the artwork
 *  (never the overlay) as a PNG at `scale` pixels per unit, optionally one
 *  region of it; each renderer draws it as it paints the scene. */
export type VectorCanvasAction =
  | { readonly type: "focus" }
  | { readonly type: "measure"; readonly key: string }
  | {
      readonly type: "rasterize";
      readonly scale: number;
      readonly region?: VectorCanvasBounds;
    };

/** An in-place text edit ended. */
export interface VectorCanvasTextEdit {
  /** The edited text shape's key. */
  readonly key: string;
  /** The text as the user left it. */
  readonly text: string;
  /** How it ended: "enter" (commit), "escape" (cancel) or "blur" (a click elsewhere). */
  readonly reason: "enter" | "escape" | "blur";
}
