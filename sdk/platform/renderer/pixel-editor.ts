// Private Paint pixel realization. The public CanvasPixelEditor carries only
// semantic operations; this module is the renderer boundary where those
// operations touch the native bitmap.

type PixelContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export function stampLine(
  context: PixelContext,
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
  let err = dx - dy;
  let x = x0;
  let y = y0;
  const half = Math.floor(size / 2);
  for (;;) {
    context.fillRect(x - half, y - half, size, size);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

export function strokeRect(
  context: PixelContext,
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

export function strokeEllipse(
  context: PixelContext,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  color: string,
  size: number,
): void {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const rx = Math.abs(x1 - x0) / 2;
  const ry = Math.abs(y1 - y0) / 2;
  if (rx < 0.5 || ry < 0.5) return;
  context.fillStyle = color;
  const half = Math.floor(size / 2);
  const stamp = (x: number, y: number) =>
    context.fillRect(Math.round(x) - half, Math.round(y) - half, size, size);
  const steps = Math.max(32, Math.ceil(Math.PI * (rx + ry)));
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    stamp(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry);
  }
}

export function floodFill(context: PixelContext, x: number, y: number, targetHex: string): void {
  const width = context.canvas.width;
  const height = context.canvas.height;
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const image = context.getImageData(0, 0, width, height);
  const data = image.data;
  const at = (px: number, py: number) => (py * width + px) * 4;
  const seedIndex = at(x, y);
  const seed = [data[seedIndex], data[seedIndex + 1], data[seedIndex + 2], data[seedIndex + 3]];
  const n = parseInt(targetHex.slice(1), 16);
  const target = [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  if (seed.every((value, index) => value === target[index])) return;
  const matches = (index: number) =>
    seed.every((value, channel) => data[index + channel] === value);
  const stack = [x, y];
  while (stack.length) {
    const py = stack.pop()!;
    const px = stack.pop()!;
    let left = px;
    while (left >= 0 && matches(at(left, py))) left--;
    left++;
    let above = false;
    let below = false;
    let right = left;
    while (right < width && matches(at(right, py))) {
      const index = at(right, py);
      data[index] = target[0];
      data[index + 1] = target[1];
      data[index + 2] = target[2];
      data[index + 3] = target[3];
      if (py > 0) {
        const match = matches(at(right, py - 1));
        if (!above && match) {
          stack.push(right, py - 1);
          above = true;
        } else if (above && !match) above = false;
      }
      if (py < height - 1) {
        const match = matches(at(right, py + 1));
        if (!below && match) {
          stack.push(right, py + 1);
          below = true;
        } else if (below && !match) below = false;
      }
      right++;
    }
  }
  context.putImageData(image, 0, 0);
}

export function pickColor(context: PixelContext, x: number, y: number): string {
  const data = context.getImageData(x, y, 1, 1).data;
  return `#${[data[0], data[1], data[2]].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}
