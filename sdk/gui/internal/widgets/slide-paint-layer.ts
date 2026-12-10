// One Slide paint layer: a pixel `Canvas` whose strokes are Painter
// operations on its persistent artwork (Brush's path), so both renderers
// draw it and neither knows it is a card's paint (renderer-boundary audit
// A2). The stroke tools are shared code: hard-edged stamps from
// sdk/std/pixel.ts, a flood fill over copied pixels, and the layer's PNG as
// a data URL — the format a stack stores and YoreLink carries.

import type { Color } from "../../../std/color.ts";
import { Color as ColorValue } from "../../../std/color.ts";
import {
  ellipseStamps,
  floodFill,
  lineStamps,
  rectStamps,
  stampBounds,
  type PixelStamp,
} from "../../../std/pixel.ts";
import { effect, type ReadSignal } from "../../../std/signal.ts";
import type { CanvasPixels } from "../../../platform/renderer/canvas-values-contract.ts";
import { Paint } from "../../drawing.ts";
import { CanvasDrawing } from "../canvas-drawing.ts";
import type { SlidePaintTool } from "../slide-document.ts";
import { Canvas, canvasModes } from "./canvas.ts";
import { resolveColorHex } from "./color-picker-panel.ts";
import { Widget, type PointerSample } from "./widget.ts";
import { Listeners } from "../listeners.ts";

/** What a paint layer shows and how a stroke on it draws. */
export interface SlidePaintLayerState {
  /** Its painting, as a PNG data URL (none: blank). */
  readonly paint?: string;
  /** Its width, px. */
  readonly width: number;
  /** Its height, px. */
  readonly height: number;
  /** Whether the pointer paints on it. */
  readonly active: boolean;
  /** The tool a stroke uses. */
  readonly tool: SlidePaintTool;
  /** The brush colour. A theme colour or a light/dark pair is resolved when
   *  a stroke starts — pixels cannot hold a token — so each new stroke
   *  follows the current accent and mode. */
  readonly color: Color;
  /** The brush size, px (the pencil is always 1). */
  readonly size: number;
}

/** The eraser paints the card's white, as a 1990s paint program does. */
const ERASER = "#ffffff";

interface Stroke {
  readonly tool: SlidePaintTool;
  readonly color: string;
  readonly size: number;
  readonly pointerId: number;
  readonly start: { readonly x: number; readonly y: number };
  last: { x: number; y: number };
  /** The artwork before a line, rectangle or ellipse: each move redraws
   *  the shape over it. */
  readonly before: CanvasPixels | null;
}

function imageBytes(source: string): Uint8Array | null {
  const match = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+/=]*)$/i.exec(source);
  if (!match) return null;
  const encoded = match[1];
  if (encoded === undefined) return null;
  const binary = atob(encoded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function pngDataUrl(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
  return `data:image/png;base64,${btoa(binary)}`;
}

/**
 * A card's paint layer, sized by its parent: a pixel canvas the pointer
 * paints on while `active`. Each finished stroke reports the whole layer as
 * a PNG data URL (`onPaintChange`).
 *
 * @wren-after-release Slide's authoring surface (a card's paint layer in the designer) comes to
 * Wren after the release.
 */
export class SlidePaintLayer extends Widget {
  readonly #canvas: Canvas;
  readonly #drawing: CanvasDrawing;
  #state: SlidePaintLayerState;
  /** The painting the artwork shows (or is loading). */
  #shown: string | undefined;
  #ready = false;
  #stroke: Stroke | null = null;
  readonly #changes = new Listeners<(paint: string) => void>();

  constructor(state: SlidePaintLayerState) {
    super("box");
    this.#state = state;
    this.#shown = state.paint;
    this.#canvas = new Canvas()
      .backing(state.width, state.height)
      .w(state.width)
      .h(state.height)
      .pixelated()
      .ownsTouch();
    canvasModes(this.#canvas).claimDrawing();
    this.#drawing = new CanvasDrawing(this.#canvas);
    this.fill().relative().child(this.#canvas);
    this.#canvas.onPointer((event) => this.#pointer(event));
    // The artwork exists once the canvas is realized: load the painting then.
    this.afterMount(() => {
      this.flush();
      void canvasModes(this.#canvas)
        .whenReady()
        .then(() => {
          if (this.lifecycle !== "mounted" || this.#ready) return;
          this.#ready = true;
          this.#load(this.#shown);
        });
    });
  }

  /** Shows a painting and sets how strokes draw. */
  configure(state: SlidePaintLayerState): this {
    const previous = this.#state;
    this.#state = state;
    const resized = state.width !== previous.width || state.height !== previous.height;
    const repaint = state.paint !== this.#shown;
    // A layer switched off, or reloaded under the pointer, finishes the
    // stroke first: it commits onto the painting it was drawn on.
    if (this.#stroke && (!state.active || resized || repaint)) this.#finish();
    if (resized) this.#canvas.backing(state.width, state.height).w(state.width).h(state.height);
    if (resized || state.paint !== this.#shown) {
      this.#shown = state.paint;
      if (this.#ready) this.#load(state.paint);
    }
    return this;
  }

  /** Follows a signal with the layer's state (see `configure`). */
  bindState(value: ReadSignal<SlidePaintLayerState>): this {
    return this.own(effect(() => this.configure(value.get())));
  }

  /** A stroke finished: the whole layer, as a PNG data URL. */
  onPaintChange(fn: (paint: string) => void): this {
    this.#changes.add(fn);
    return this;
  }

  /** A layer that goes away mid-stroke still reports the stroke. */
  override dispose(): void {
    if (this.#stroke) this.#finish();
    super.dispose();
  }

  #load(paint: string | undefined): void {
    this.#drawing.paint((painter) => {
      painter.clear();
    });
    const bytes = paint ? imageBytes(paint) : null;
    if (!bytes) return;
    try {
      const image = this.#drawing.decodeImage(bytes);
      this.#drawing.paint((painter) => {
        painter.drawImage(image, 0, 0);
      });
    } catch (error) {
      // An undecodable painting leaves the layer blank rather than failing
      // the card; say so, so it is never mistaken for an empty layer.
      console.warn("[slide-paint] could not show a paint layer:", error);
    }
  }

  #point(event: PointerSample): { x: number; y: number } {
    const clamp = (value: number, high: number) => Math.max(0, Math.min(high, value));
    return {
      x: clamp(Math.round(event.clientX - event.bounds.left), this.#state.width - 1),
      y: clamp(Math.round(event.clientY - event.bounds.top), this.#state.height - 1),
    };
  }

  #stamp(color: string, stamps: readonly PixelStamp[]): void {
    if (!stamps.length) return;
    const paint = new Paint().antialias(false).color(ColorValue.hex(color));
    this.#drawing.paint((painter) => {
      for (const stamp of stamps)
        painter.drawRect(stamp.x, stamp.y, stamp.width, stamp.height, paint);
    });
  }

  #pointer(event: PointerSample) {
    const state = this.#state;
    if (event.phase === "down") {
      if (!state.active || !this.#ready || event.button !== 0 || this.#stroke) return;
      this.#canvas.capturePointer(event.pointerId);
      const point = this.#point(event);
      const tool = state.tool;
      const color =
        tool === "eraser" ? ERASER : resolveColorHex(state.color, this.requireEnvironment());
      const size = tool === "pencil" ? 1 : Math.max(1, state.size);
      if (tool === "fill") {
        const pixels = this.#drawing.readPixels();
        if (floodFill(pixels, point.x, point.y, color)) {
          this.#drawing.writePixels(pixels);
          this.#report();
        }
        return { type: "prevent-default" } as const;
      }
      const shape = tool === "line" || tool === "rect" || tool === "ellipse";
      this.#stroke = {
        tool,
        color,
        size,
        pointerId: event.pointerId,
        start: point,
        last: point,
        before: shape ? this.#drawing.readPixels() : null,
      };
      if (!shape) this.#stamp(color, [stampBounds(point.x, point.y, size)]);
      return { type: "prevent-default" } as const;
    }
    const stroke = this.#stroke;
    if (!stroke || event.pointerId !== stroke.pointerId) return;
    if (event.phase === "move") {
      const point = this.#point(event);
      if (stroke.before) {
        this.#drawing.writePixels(stroke.before);
        const { x: x0, y: y0 } = stroke.start;
        const stamps =
          stroke.tool === "line"
            ? lineStamps(x0, y0, point.x, point.y, stroke.size)
            : stroke.tool === "rect"
              ? rectStamps(x0, y0, point.x, point.y, stroke.size)
              : ellipseStamps(x0, y0, point.x, point.y, stroke.size);
        this.#stamp(stroke.color, stamps);
      } else {
        const { x, y } = stroke.last;
        this.#stamp(stroke.color, lineStamps(x, y, point.x, point.y, stroke.size).slice(1));
      }
      stroke.last = point;
    } else if (event.phase === "up" || event.phase === "cancel") this.#finish();
    return;
  }

  #finish(): void {
    if (!this.#stroke) return;
    this.#stroke = null;
    this.#report();
  }

  #report(): void {
    const paint = pngDataUrl(this.#drawing.encodePng());
    this.#shown = paint;
    for (const change of this.#changes.values()) change(paint);
  }
}
