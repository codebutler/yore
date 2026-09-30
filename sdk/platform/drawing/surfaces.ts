// The drawing surfaces of THIS thread: the ids a Painter names, the backend
// that draws on each, and the frame each is on. `sdk/gui/drawing.ts`'s
// Painter looks its surface up here; the CanvasKit implementation
// (canvaskit-surface.ts) registers surfaces as a page hands them over. In a
// thread with no surfaces (the page, a test) every lookup fails with a
// message a script can act on.
//
// DOM-free and CanvasKit-free: plain values and one interface.

/** How a shape is drawn, as the backend receives it. Colours are the
 *  `Color` text form (`accent`, `#336699`, `#336699/#88aadd`), resolved at
 *  draw time so a theme colour is never frozen. */
export interface PaintSpec {
  readonly color: string;
  readonly alpha: number;
  readonly mode: "fill" | "stroke";
  readonly strokeWidth: number;
  readonly cap: "butt" | "round" | "square";
  readonly join: "miter" | "round" | "bevel";
  readonly antialias: boolean;
}

/** A face, size and styles, as `std/font`'s Font carries them. */
export interface FontSpec {
  readonly name: string;
  readonly size: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

/** What one surface can do. Coordinates are CSS pixels; the backend owns the
 *  device scale underneath. */
export interface DrawingBackend {
  clear(color: string | null): void;
  drawRect(x: number, y: number, width: number, height: number, paint: PaintSpec): void;
  drawCircle(x: number, y: number, radius: number, paint: PaintSpec): void;
  drawLine(x0: number, y0: number, x1: number, y1: number, paint: PaintSpec): void;
  drawText(text: string, x: number, y: number, paint: PaintSpec, font: FontSpec | null): void;
  save(): void;
  restore(): void;
  translate(dx: number, dy: number): void;
  rotate(degrees: number): void;
  scale(sx: number, sy: number): void;
}

/** A surface as a thread's registry holds it. */
export interface DrawingSurface {
  /** The backend for a painter of `frame`: begins that frame (a fresh,
   *  cleared picture) the first time it is asked. Throws for a frame the
   *  surface already presented (a painter kept past its Paint event). */
  begin(frame: number): DrawingBackend;
}

const surfaces = new Map<number, DrawingSurface>();

export function registerSurface(id: number, surface: DrawingSurface): void {
  surfaces.set(id, surface);
}

export function unregisterSurface(id: number): void {
  surfaces.delete(id);
}

/** The backend a painter draws through. Throws for a surface this thread
 *  does not hold, and for a painter from a frame that already ended. */
export function drawingBackend(surface: number, frame: number): DrawingBackend {
  const s = surfaces.get(surface);
  if (!s)
    throw new Error(
      "Painter: this canvas is not drawn here (paint in the canvas's Paint event, in a program that runs in a worker).",
    );
  return s.begin(frame);
}
