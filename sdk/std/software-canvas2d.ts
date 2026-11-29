/** Small pixel canvas for worker-only engines that use Canvas2D without a DOM.
 * It covers v86's dirty rectangles and its text-mode glyph compositing. The
 * pixels remain owned by the worker; the renderer only receives copied frames.
 */
export class SoftwareCanvas extends EventTarget {
  #width: number;
  #height: number;
  #pixels: Uint8ClampedArray;
  readonly #context: SoftwareCanvasContext;

  constructor(width: number, height: number) {
    super();
    this.#width = Math.max(0, width | 0);
    this.#height = Math.max(0, height | 0);
    this.#pixels = new Uint8ClampedArray(this.#width * this.#height * 4);
    this.#context = new SoftwareCanvasContext(this);
  }

  get width(): number {
    return this.#width;
  }
  set width(value: number) {
    this.#width = Math.max(0, value | 0);
    this.#reset();
  }
  get height(): number {
    return this.#height;
  }
  set height(value: number) {
    this.#height = Math.max(0, value | 0);
    this.#reset();
  }

  #reset(): void {
    this.#pixels = new Uint8ClampedArray(this.#width * this.#height * 4);
    this.#context.reset();
  }

  getContext(kind: string): SoftwareCanvasContext | null {
    return kind === "2d" ? this.#context : null;
  }

  pixels(): Uint8ClampedArray {
    return this.#pixels;
  }

  toDataURL(): string {
    return "";
  }
}

/** Glyph coverage for one run of text, placed relative to the point
 *  `fillText` was given (so `left`/`top` already account for the baseline). */
export interface SoftwareTextImage {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** One byte of coverage (0–255) per pixel, row-major. */
  readonly coverage: Uint8Array;
}

/** Shapes and rasterizes text for software canvases. Text needs fonts, which
 *  a pure library does not have, so a host installs one. */
export interface SoftwareTextRaster {
  /** The advance width of `text` in a CSS font ("bold 20px arial"). */
  measure(font: string, text: string): number;
  /** Coverage for `text` with its origin at (0, 0) on the given baseline. */
  draw(font: string, text: string, baseline: string): SoftwareTextImage;
}

let textRaster: SoftwareTextRaster | null = null;

/** Install the text rasterizer every SoftwareCanvas in this thread uses. */
export function installSoftwareTextRaster(raster: SoftwareTextRaster | null): void {
  textRaster = raster;
}

function requireTextRaster(): SoftwareTextRaster {
  if (!textRaster) throw new Error("SoftwareCanvas text needs a host text rasterizer");
  return textRaster;
}

interface PixelImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

function byteAt(bytes: ArrayLike<number>, index: number): number {
  const value = bytes[index];
  if (value === undefined)
    throw new RangeError(`Pixel byte ${String(index)} is outside the buffer`);
  return value;
}

function color(style: string): readonly [number, number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(style);
  const hexDigits = hex?.[1];
  if (hexDigits !== undefined) {
    const value = Number.parseInt(hexDigits, 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
  }
  const short = /^#([0-9a-f]{3})$/i.exec(style);
  const shortDigits = short?.[1];
  if (shortDigits !== undefined) {
    const value = Number.parseInt(shortDigits, 16);
    return [((value >> 8) & 15) * 17, ((value >> 4) & 15) * 17, (value & 15) * 17, 255];
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(style);
  if (rgb)
    return [
      Number(rgb[1]),
      Number(rgb[2]),
      Number(rgb[3]),
      rgb.at(4) === undefined ? 255 : Math.round(Number(rgb[4]) * 255),
    ];
  return [0, 0, 0, 255];
}

export class SoftwareCanvasContext {
  fillStyle = "#000000";
  strokeStyle = "#000000";
  lineWidth = 1;
  globalCompositeOperation = "source-over";
  globalAlpha = 1;
  imageSmoothingEnabled = false;
  font = "16px monospace";
  textBaseline = "alphabetic";
  textAlign = "start";
  #saved: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    globalCompositeOperation: string;
    globalAlpha: number;
    imageSmoothingEnabled: boolean;
    clip: readonly [number, number, number, number] | null;
    offsetX: number;
    offsetY: number;
  }> = [];
  #clip: readonly [number, number, number, number] | null = null;
  #path: readonly [number, number, number, number] | null = null;
  #offsetX = 0;
  #offsetY = 0;

  constructor(readonly canvas: SoftwareCanvas) {}

  reset(): void {
    this.fillStyle = "#000000";
    this.strokeStyle = "#000000";
    this.lineWidth = 1;
    this.globalCompositeOperation = "source-over";
    this.globalAlpha = 1;
    this.#saved = [];
    this.#clip = null;
    this.#path = null;
    this.#offsetX = 0;
    this.#offsetY = 0;
  }

  save(): void {
    this.#saved.push({
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalCompositeOperation: this.globalCompositeOperation,
      globalAlpha: this.globalAlpha,
      imageSmoothingEnabled: this.imageSmoothingEnabled,
      clip: this.#clip,
      offsetX: this.#offsetX,
      offsetY: this.#offsetY,
    });
  }

  restore(): void {
    const saved = this.#saved.pop();
    if (saved) {
      this.fillStyle = saved.fillStyle;
      this.strokeStyle = saved.strokeStyle;
      this.lineWidth = saved.lineWidth;
      this.globalCompositeOperation = saved.globalCompositeOperation;
      this.globalAlpha = saved.globalAlpha;
      this.imageSmoothingEnabled = saved.imageSmoothingEnabled;
      this.#clip = saved.clip;
      this.#offsetX = saved.offsetX;
      this.#offsetY = saved.offsetY;
    }
  }

  beginPath(): void {
    this.#path = null;
  }

  rect(x: number, y: number, width: number, height: number): void {
    this.#path = [x + this.#offsetX, y + this.#offsetY, width, height];
  }

  clip(): void {
    if (!this.#path) return;
    const [x, y, width, height] = this.#path;
    const [left, top, right, bottom] = this.#clip ?? [0, 0, this.canvas.width, this.canvas.height];
    this.#clip = [
      Math.max(left, x),
      Math.max(top, y),
      Math.min(right, x + width),
      Math.min(bottom, y + height),
    ];
  }

  translate(x: number, y: number): void {
    this.#offsetX += x;
    this.#offsetY += y;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    if (a !== 1 || b !== 0 || c !== 0 || d !== 1)
      throw new Error("Software Canvas2D only supports translation transforms");
    this.#offsetX = e;
    this.#offsetY = f;
  }

  strokeRect(x: number, y: number, width: number, height: number): void {
    const fill = this.fillStyle;
    this.fillStyle = this.strokeStyle;
    const line = Math.max(1, this.lineWidth);
    this.fillRect(x, y, width, line);
    this.fillRect(x, y + height - line, width, line);
    this.fillRect(x, y, line, height);
    this.fillRect(x + width - line, y, line, height);
    this.fillStyle = fill;
  }

  createImageData(width: number, height: number): PixelImage {
    return {
      width,
      height,
      data: new Uint8ClampedArray(Math.max(0, width * height * 4)),
    };
  }

  getImageData(x: number, y: number, width: number, height: number): PixelImage {
    const image = this.createImageData(width, height);
    const source = this.canvas.pixels();
    for (let row = 0; row < height; row++) {
      const sy = y + row;
      if (sy < 0 || sy >= this.canvas.height) continue;
      for (let col = 0; col < width; col++) {
        const sx = x + col;
        if (sx < 0 || sx >= this.canvas.width) continue;
        const src = (sy * this.canvas.width + sx) * 4;
        image.data.set(source.subarray(src, src + 4), (row * width + col) * 4);
      }
    }
    return image;
  }

  putImageData(
    image: PixelImage,
    x: number,
    y: number,
    dirtyX = 0,
    dirtyY = 0,
    dirtyWidth = image.width,
    dirtyHeight = image.height,
  ): void {
    const dest = this.canvas.pixels();
    const left = Math.max(0, dirtyX);
    const top = Math.max(0, dirtyY);
    const right = Math.min(image.width, dirtyX + dirtyWidth);
    const bottom = Math.min(image.height, dirtyY + dirtyHeight);
    for (let row = top; row < bottom; row++) {
      const dy = y + row;
      if (dy < 0 || dy >= this.canvas.height) continue;
      for (let col = left; col < right; col++) {
        const dx = x + col;
        if (dx < 0 || dx >= this.canvas.width) continue;
        const src = (row * image.width + col) * 4;
        dest.set(image.data.subarray(src, src + 4), (dy * this.canvas.width + dx) * 4);
      }
    }
  }

  measureText(text: string): { readonly width: number } {
    return { width: requireTextRaster().measure(this.font, text) };
  }

  fillText(text: string, x: number, y: number): void {
    const raster = requireTextRaster();
    const image = raster.draw(this.font, text, this.textBaseline);
    const align = this.textAlign;
    const shift =
      align === "center"
        ? -raster.measure(this.font, text) / 2
        : align === "right" || align === "end"
          ? -raster.measure(this.font, text)
          : 0;
    const [r, g, b, a] = color(this.fillStyle);
    const [clipLeft, clipTop, clipRight, clipBottom] = this.#clip ?? [
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    ];
    const originX = Math.round(x + shift + this.#offsetX) + image.left;
    const originY = Math.round(y + this.#offsetY) + image.top;
    const dest = this.canvas.pixels();
    for (let row = 0; row < image.height; row++) {
      const destY = originY + row;
      if (destY < Math.max(0, clipTop) || destY >= Math.min(this.canvas.height, clipBottom))
        continue;
      for (let col = 0; col < image.width; col++) {
        const destX = originX + col;
        if (destX < Math.max(0, clipLeft) || destX >= Math.min(this.canvas.width, clipRight))
          continue;
        const cover = image.coverage[row * image.width + col];
        if (!cover) continue;
        const offset = (destY * this.canvas.width + destX) * 4;
        this.#write(dest, offset, [r, g, b, Math.round((a * cover) / 255)], false);
      }
    }
  }

  clearRect(x: number, y: number, width: number, height: number): void {
    this.#rect(x, y, width, height, [0, 0, 0, 0], true);
  }

  fillRect(x: number, y: number, width: number, height: number): void {
    this.#rect(x, y, width, height, color(this.fillStyle), false);
  }

  #rect(
    x: number,
    y: number,
    width: number,
    height: number,
    rgba: readonly [number, number, number, number],
    clear: boolean,
  ): void {
    const [clipLeft, clipTop, clipRight, clipBottom] = this.#clip ?? [
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    ];
    const left = Math.max(0, clipLeft, Math.floor(x + this.#offsetX));
    const top = Math.max(0, clipTop, Math.floor(y + this.#offsetY));
    const right = Math.min(this.canvas.width, clipRight, Math.ceil(x + this.#offsetX + width));
    const bottom = Math.min(this.canvas.height, clipBottom, Math.ceil(y + this.#offsetY + height));
    const dest = this.canvas.pixels();
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const offset = (row * this.canvas.width + col) * 4;
        this.#write(dest, offset, rgba, clear);
      }
    }
  }

  drawImage(source: SoftwareCanvas, ...args: number[]): void {
    let sx = 0;
    let sy = 0;
    let sw = source.width;
    let sh = source.height;
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;
    if (args.length === 2) {
      const x = args[0];
      const y = args[1];
      if (x === undefined || y === undefined) throw new Error("Incomplete drawImage arguments");
      dx = x;
      dy = y;
      [dw, dh] = [sw, sh];
    } else if (args.length === 4) {
      const values = args.slice(0, 4);
      const [x, y, width, height] = values;
      if (x === undefined || y === undefined || width === undefined || height === undefined)
        throw new Error("Incomplete drawImage arguments");
      dx = x;
      dy = y;
      dw = width;
      dh = height;
    } else if (args.length === 8) {
      const [sourceX, sourceY, sourceWidth, sourceHeight, x, y, width, height] = args;
      if (
        sourceX === undefined ||
        sourceY === undefined ||
        sourceWidth === undefined ||
        sourceHeight === undefined ||
        x === undefined ||
        y === undefined ||
        width === undefined ||
        height === undefined
      )
        throw new Error("Incomplete drawImage arguments");
      sx = sourceX;
      sy = sourceY;
      sw = sourceWidth;
      sh = sourceHeight;
      dx = x;
      dy = y;
      dw = width;
      dh = height;
    } else {
      throw new Error("Unsupported Canvas2D drawImage signature");
    }
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
    const pixels = source === this.canvas ? source.pixels().slice() : source.pixels();
    const dest = this.canvas.pixels();
    const [clipLeft, clipTop, clipRight, clipBottom] = this.#clip ?? [
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    ];
    const left = Math.max(0, clipLeft, Math.floor(dx + this.#offsetX));
    const top = Math.max(0, clipTop, Math.floor(dy + this.#offsetY));
    const right = Math.min(this.canvas.width, clipRight, Math.ceil(dx + this.#offsetX + dw));
    const bottom = Math.min(this.canvas.height, clipBottom, Math.ceil(dy + this.#offsetY + dh));
    for (let row = top; row < bottom; row++) {
      const sourceY = Math.floor(sy + ((row - dy - this.#offsetY) * sh) / dh);
      if (sourceY < 0 || sourceY >= source.height) continue;
      for (let col = left; col < right; col++) {
        const sourceX = Math.floor(sx + ((col - dx - this.#offsetX) * sw) / dw);
        if (sourceX < 0 || sourceX >= source.width) continue;
        const src = (sourceY * source.width + sourceX) * 4;
        const dst = (row * this.canvas.width + col) * 4;
        this.#write(
          dest,
          dst,
          [
            byteAt(pixels, src),
            byteAt(pixels, src + 1),
            byteAt(pixels, src + 2),
            byteAt(pixels, src + 3),
          ],
          false,
        );
      }
    }
  }

  #write(
    dest: Uint8ClampedArray,
    offset: number,
    rgba: readonly [number, number, number, number],
    clear: boolean,
  ): void {
    if (clear) {
      dest.fill(0, offset, offset + 4);
      return;
    }
    const alpha = (rgba[3] / 255) * this.globalAlpha;
    if (this.globalCompositeOperation === "destination-in") {
      dest[offset + 3] = Math.round(byteAt(dest, offset + 3) * alpha);
      return;
    }
    if (this.globalCompositeOperation === "difference") {
      for (let channel = 0; channel < 3; channel++)
        dest[offset + channel] = Math.round(
          byteAt(dest, offset + channel) * (1 - alpha) +
            Math.abs(byteAt(dest, offset + channel) - byteAt(rgba, channel)) * alpha,
        );
      return;
    }
    if (alpha === 0) return;
    if (alpha === 1 || byteAt(dest, offset + 3) === 0) {
      dest[offset] = rgba[0];
      dest[offset + 1] = rgba[1];
      dest[offset + 2] = rgba[2];
      dest[offset + 3] = Math.round(alpha * 255);
      return;
    }
    const old = byteAt(dest, offset + 3) / 255;
    const out = alpha + old * (1 - alpha);
    if (!out) return;
    for (let channel = 0; channel < 3; channel++)
      dest[offset + channel] = Math.round(
        (byteAt(rgba, channel) * alpha + byteAt(dest, offset + channel) * old * (1 - alpha)) / out,
      );
    dest[offset + 3] = Math.round(out * 255);
  }
}
