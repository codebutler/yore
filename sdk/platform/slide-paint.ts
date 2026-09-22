// Renderer-private Slide paint canvases and pointer painting.
import type { SlideLayer, SlidePaintChange, SlidePaintTool } from "./renderer/slide-contract.ts";

/** What a stroke needs to know; supplied live by the owning surface. */
export interface SlidePaintState {
  readonly width: number;
  readonly height: number;
  readonly layer: SlideLayer;
  readonly paintTool: SlidePaintTool;
  readonly paintColor: string;
  readonly paintSize: number;
}

const ERASER = "#ffffff";

export function appendPaint(
  target: HTMLElement,
  dataUrl: string | undefined,
  width: number,
  height: number,
  layer: SlideLayer,
): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.className = "slide-paint";
  canvas.dataset.layer = layer;
  canvas.width = width;
  canvas.height = height;
  if (!dataUrl) {
    target.append(canvas);
    return Promise.resolve();
  }
  const loaded = new Promise<void>((resolve) => {
    const image = new Image();
    image.onload = () => {
      canvas.getContext("2d")?.drawImage(image, 0, 0);
      resolve();
    };
    image.onerror = () => resolve();
    image.src = dataUrl;
  });
  target.append(canvas);
  return loaded;
}

export class SlidePaint {
  readonly #card: HTMLDivElement;
  readonly #state: () => SlidePaintState;
  readonly #onPaintChange: ((change: SlidePaintChange) => void) | undefined;
  #paintDrawing = false;
  #paintLast = { x: 0, y: 0 };
  #paintStart = { x: 0, y: 0 };
  #paintSnapshot: ImageData | null = null;

  constructor(
    card: HTMLDivElement,
    state: () => SlidePaintState,
    onPaintChange?: (change: SlidePaintChange) => void,
  ) {
    this.#card = card;
    this.#state = state;
    this.#onPaintChange = onPaintChange;
  }

  get drawing(): boolean {
    return this.#paintDrawing;
  }

  canvas(layer: SlideLayer): HTMLCanvasElement | null {
    return this.#card.querySelector<HTMLCanvasElement>(`canvas.slide-paint[data-layer="${layer}"]`);
  }

  down(event: PointerEvent): void {
    const canvas = this.canvas(this.#state().layer);
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    event.preventDefault();
    const point = this.#paintPoint(event);
    this.#paintDrawing = true;
    this.#paintLast = point;
    this.#paintStart = point;
    const tool = this.#state().paintTool;
    const color = tool === "eraser" ? ERASER : this.#state().paintColor;
    if (tool === "pencil" || tool === "brush" || tool === "eraser")
      stampLine(
        context,
        point.x,
        point.y,
        point.x,
        point.y,
        color,
        tool === "pencil" ? 1 : this.#state().paintSize,
      );
    else if (tool === "line" || tool === "rect" || tool === "ellipse")
      this.#paintSnapshot = context.getImageData(0, 0, canvas.width, canvas.height);
    else if (tool === "fill") {
      floodFill(context, point.x, point.y, color);
      this.#paintDrawing = false;
      this.#emitPaint(canvas);
    }
  }

  move(event: PointerEvent): void {
    if (!this.#paintDrawing) return;
    const canvas = this.canvas(this.#state().layer);
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const point = this.#paintPoint(event);
    const tool = this.#state().paintTool;
    const color = tool === "eraser" ? ERASER : this.#state().paintColor;
    if (tool === "pencil" || tool === "brush" || tool === "eraser") {
      const size = tool === "pencil" ? 1 : this.#state().paintSize;
      stampLine(context, this.#paintLast.x, this.#paintLast.y, point.x, point.y, color, size);
      this.#paintLast = point;
    } else if (this.#paintSnapshot) {
      context.putImageData(this.#paintSnapshot, 0, 0);
      if (tool === "line")
        stampLine(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state().paintSize,
        );
      if (tool === "rect")
        strokeRect(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state().paintSize,
        );
      if (tool === "ellipse")
        strokeEllipse(
          context,
          this.#paintStart.x,
          this.#paintStart.y,
          point.x,
          point.y,
          color,
          this.#state().paintSize,
        );
    }
  }

  up(): void {
    if (!this.#paintDrawing) return;
    this.#paintDrawing = false;
    this.#paintSnapshot = null;
    const canvas = this.canvas(this.#state().layer);
    if (canvas) this.#emitPaint(canvas);
  }

  #paintPoint(event: PointerEvent): { x: number; y: number } {
    const rect = this.#card.getBoundingClientRect();
    return {
      x: clamp(Math.round(event.clientX - rect.left), 0, this.#state().width - 1),
      y: clamp(Math.round(event.clientY - rect.top), 0, this.#state().height - 1),
    };
  }

  #emitPaint(canvas: HTMLCanvasElement): void {
    this.#onPaintChange?.({
      layer: this.#state().layer,
      paint: canvas.toDataURL("image/png"),
    });
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function stampLine(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  context.fillStyle = color;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx - dy;
  let x = x0;
  let y = y0;
  const half = Math.floor(size / 2);
  for (;;) {
    context.fillRect(x - half, y - half, size, size);
    if (x === x1 && y === y1) break;
    const twice = 2 * error;
    if (twice > -dy) {
      error -= dy;
      x += sx;
    }
    if (twice < dx) {
      error += dx;
      y += sy;
    }
  }
}

function strokeRect(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  stampLine(context, x0, y0, x1, y0, color, size);
  stampLine(context, x1, y0, x1, y1, color, size);
  stampLine(context, x1, y1, x0, y1, color, size);
  stampLine(context, x0, y1, x0, y0, color, size);
}

function strokeEllipse(
  context: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;
  const radiusX = Math.abs(x1 - x0) / 2;
  const radiusY = Math.abs(y1 - y0) / 2;
  if (radiusX < 0.5 || radiusY < 0.5) return;
  context.fillStyle = color;
  const half = Math.floor(size / 2);
  const steps = Math.max(32, Math.ceil(Math.PI * (radiusX + radiusY)));
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    context.fillRect(
      Math.round(centerX + Math.cos(angle) * radiusX) - half,
      Math.round(centerY + Math.sin(angle) * radiusY) - half,
      size,
      size,
    );
  }
}

function floodFill(context: CanvasRenderingContext2D, x: number, y: number, color: string): void {
  const width = context.canvas.width;
  const height = context.canvas.height;
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const at = (px: number, py: number): number => (py * width + px) * 4;
  const seedIndex = at(x, y);
  const seed = [data[seedIndex], data[seedIndex + 1], data[seedIndex + 2], data[seedIndex + 3]];
  const match = (index: number): boolean =>
    data[index] === seed[0] &&
    data[index + 1] === seed[1] &&
    data[index + 2] === seed[2] &&
    data[index + 3] === seed[3];
  const parsed = parseColor(color);
  if (seed.every((value, index) => value === parsed[index])) return;
  const pending = [x, y];
  while (pending.length) {
    const py = pending.pop()!;
    const px = pending.pop()!;
    let left = px;
    while (left >= 0 && match(at(left, py))) left--;
    left++;
    let above = false;
    let below = false;
    for (let right = left; right < width && match(at(right, py)); right++) {
      const index = at(right, py);
      data[index] = parsed[0];
      data[index + 1] = parsed[1];
      data[index + 2] = parsed[2];
      data[index + 3] = parsed[3];
      if (py > 0) {
        const isMatch = match(at(right, py - 1));
        if (isMatch && !above) pending.push(right, py - 1);
        above = isMatch;
      }
      if (py < height - 1) {
        const isMatch = match(at(right, py + 1));
        if (isMatch && !below) pending.push(right, py + 1);
        below = isMatch;
      }
    }
  }
  context.putImageData(image, 0, 0);
}

export function parseColor(color: string): [number, number, number, number] {
  const value = Number.parseInt(color.replace(/^#/, ""), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
}
