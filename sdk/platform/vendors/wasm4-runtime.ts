import { requiredValue as checkedInvariant } from "../required-value.ts";
// The WASM-4 cartridge ABI, independent of the browser's Lit player and GL.
// The memory map, drawing rules and bundled font follow the vendored v2.7.1
// runtime (MIT); presentation, input, audio and persistent storage are ports.
import { WASM4_FONT } from "./wasm4-font.ts";
import { exportWasm4Globals } from "./wasm4-state.ts";

export const WASM4_WIDTH = 160;
export const WASM4_HEIGHT = 160;
const FRAMEBUFFER_OFFSET = 0xa0;
const FRAMEBUFFER_BYTES = (WASM4_WIDTH * WASM4_HEIGHT) / 4;
const DISK_BYTES = 1024;
const NETPLAY_OFFSET = 0x20;
const NETPLAY_ACTIVE = 0b100;
const DEFAULT_PALETTE = [0xe0f8cf, 0x86c06c, 0x306850, 0x071821];

export interface Wasm4Ports {
  readDisk(name: string): Uint8Array | null;
  writeDisk(name: string, bytes: Uint8Array): void;
  tone(frequency: number, duration: number, volume: number, flags: number): void;
  trace(message: string): void;
}

export interface Wasm4SavedState {
  readonly memory: Uint8Array;
  readonly globals: Readonly<Record<string, string>>;
  readonly disk: Uint8Array;
}

/** The cartridge edits two-bit pixels in its own linear memory. */
export class Wasm4Framebuffer {
  readonly #pixels: Uint8Array;
  readonly #colors: DataView;

  constructor(memory: WebAssembly.Memory) {
    this.#pixels = new Uint8Array(memory.buffer, FRAMEBUFFER_OFFSET, FRAMEBUFFER_BYTES);
    this.#colors = new DataView(memory.buffer);
  }

  clear(): void {
    this.#pixels.fill(0);
  }

  private color(nibble: number): number | null {
    const index = (this.#colors.getUint16(20, true) >>> (nibble * 4)) & 15;
    return index ? (index - 1) & 3 : null;
  }

  private point(x: number, y: number, color: number): void {
    if (x < 0 || x >= WASM4_WIDTH || y < 0 || y >= WASM4_HEIGHT) return;
    const pixel = y * WASM4_WIDTH + x;
    const at = pixel >>> 2;
    const shift = (pixel & 3) << 1;
    this.#pixels[at] =
      (checkedInvariant(this.#pixels[at], "required this.#pixels[at]") & ~(3 << shift)) |
      (color << shift);
  }

  hline(x: number, y: number, length: number): void {
    const color = this.color(0);
    if (color === null || y < 0 || y >= WASM4_HEIGHT) return;
    for (let px = Math.max(0, x); px < Math.min(WASM4_WIDTH, x + length); px++)
      this.point(px, y, color);
  }

  vline(x: number, y: number, length: number): void {
    const color = this.color(0);
    if (color === null || x < 0 || x >= WASM4_WIDTH) return;
    for (let py = Math.max(0, y); py < Math.min(WASM4_HEIGHT, y + length); py++)
      this.point(x, py, color);
  }

  rect(x: number, y: number, width: number, height: number): void {
    const fill = this.color(0);
    const stroke = this.color(1);
    if (fill !== null)
      for (let py = Math.max(0, y); py < Math.min(WASM4_HEIGHT, y + height); py++)
        for (let px = Math.max(0, x); px < Math.min(WASM4_WIDTH, x + width); px++)
          this.point(px, py, fill);
    if (stroke !== null) {
      for (let px = Math.max(0, x); px < Math.min(WASM4_WIDTH, x + width); px++) {
        this.point(px, y, stroke);
        this.point(px, y + height - 1, stroke);
      }
      for (let py = Math.max(0, y); py < Math.min(WASM4_HEIGHT, y + height); py++) {
        this.point(x, py, stroke);
        this.point(x + width - 1, py, stroke);
      }
    }
  }

  line(x1: number, y1: number, x2: number, y2: number): void {
    const color = this.color(0);
    if (color === null) return;
    // The vendored player sorts endpoints by Y and resolves exact half-pixel
    // ties toward the top/left. A symmetric Bresenham walk moves the middle
    // pixel of shallow/steep lines to the opposite side.
    if (y1 > y2) {
      [x1, x2] = [x2, x1];
      [y1, y2] = [y2, y1];
    }
    const dx = Math.abs(x2 - x1);
    const sx = x1 < x2 ? 1 : -1;
    const dy = y2 - y1;
    let error = (dx > dy ? dx : -dy) / 2;
    for (;;) {
      this.point(x1, y1, color);
      if (x1 === x2 && y1 === y2) break;
      const previous = error;
      if (previous > -dx) {
        error -= dy;
        x1 += sx;
      }
      if (previous < dy) {
        error += dx;
        y1++;
      }
    }
  }

  oval(x: number, y: number, width: number, height: number): void {
    const fill = this.color(0);
    // The vendored player treats 0xf in the outline nibble as a skip
    // sentinel for ovals; zero wraps to palette color four here.
    const outline = (this.#colors.getUint16(20, true) >>> 4) & 15;
    if (outline === 15) return;
    const stroke = (outline - 1) & 3;
    // The cartridge ABI uses the integer midpoint ellipse, including its
    // final thin-end correction. A floating ellipse changes small sprites.
    let horizontal = width - 1;
    const vertical = height - 1;
    let odd = vertical % 2;
    let bottom = y + Math.floor(height / 2);
    let left = x;
    let right = x + width - 1;
    let top = bottom - odd;
    const horizontalSquared = horizontal * horizontal;
    const verticalSquared = vertical * vertical;
    let dx = 4 * (1 - horizontal) * verticalSquared;
    let dy = 4 * (odd + 1) * horizontalSquared;
    let error = dx + dy + odd * horizontalSquared;
    horizontal = 8 * horizontalSquared;
    odd = 8 * verticalSquared;
    do {
      this.point(right, bottom, stroke);
      this.point(left, bottom, stroke);
      this.point(left, top, stroke);
      this.point(right, top, stroke);
      if (fill !== null && right - left - 1 > 0) {
        for (let px = left + 1; px < right; px++) {
          this.point(px, bottom, fill);
          this.point(px, top, fill);
        }
      }
      const twice = 2 * error;
      if (twice <= dy) {
        bottom++;
        top--;
        dy += horizontal;
        error += dy;
      }
      if (twice >= dx || twice > dy) {
        left++;
        right--;
        dx += odd;
        error += dx;
      }
    } while (left <= right);
    while (bottom - top < height) {
      this.point(left - 1, bottom, stroke);
      this.point(right + 1, bottom, stroke);
      this.point(left - 1, top, stroke);
      this.point(right + 1, top, stroke);
      bottom++;
      top--;
    }
  }

  blit(
    sprite: Uint8Array,
    x: number,
    y: number,
    width: number,
    height: number,
    sourceX: number,
    sourceY: number,
    stride: number,
    flags: number,
  ): void {
    const twoBits = (flags & 1) !== 0;
    let flipX = (flags & 2) !== 0;
    const flipY = (flags & 4) !== 0;
    const rotate = (flags & 8) !== 0;
    if (rotate) flipX = !flipX;
    const rowStart = Math.max(0, rotate ? x : y) - (rotate ? x : y);
    const columnStart = Math.max(0, rotate ? y : x) - (rotate ? y : x);
    const rowEnd = Math.min(height, rotate ? WASM4_WIDTH - x : WASM4_HEIGHT - y);
    const columnEnd = Math.min(width, rotate ? WASM4_HEIGHT - y : WASM4_WIDTH - x);
    for (let row = rowStart; row < rowEnd; row++) {
      for (let column = columnStart; column < columnEnd; column++) {
        const px = x + (rotate ? row : column);
        const py = y + (rotate ? column : row);
        const bit =
          (sourceY + (flipY ? height - row - 1 : row)) * stride +
          sourceX +
          (flipX ? width - column - 1 : column);
        const value = twoBits
          ? (checkedInvariant(sprite[bit >>> 2], "required sprite[bit >>> 2]") >>>
              (6 - ((bit & 3) << 1))) &
            3
          : (checkedInvariant(sprite[bit >>> 3], "required sprite[bit >>> 3]") >>>
              (7 - (bit & 7))) &
            1;
        const color = this.color(value);
        if (color !== null) this.point(px, py, color);
      }
    }
  }

  text(bytes: ArrayLike<number>, x: number, y: number): void {
    let px = x;
    for (let index = 0; index < bytes.length; index++) {
      const char = checkedInvariant(bytes[index], "required bytes[index]");
      if (char === 0) return;
      if (char === 10) {
        y += 8;
        px = x;
      } else {
        if (char >= 32 && char <= 255) this.blit(WASM4_FONT, px, y, 8, 8, 0, (char - 32) * 8, 8, 0);
        px += 8;
      }
    }
  }

  rgba(memory: WebAssembly.Memory): Uint8ClampedArray {
    const palette = new Uint32Array(memory.buffer, 4, 4);
    const output = new Uint8ClampedArray(WASM4_WIDTH * WASM4_HEIGHT * 4);
    for (let index = 0; index < WASM4_WIDTH * WASM4_HEIGHT; index++) {
      const color = checkedInvariant(
        palette[
          (checkedInvariant(this.#pixels[index >>> 2], "required this.#pixels[index >>> 2]") >>>
            ((index & 3) << 1)) &
            3
        ],
        "required palette[(this.#pixels[index >>> 2] >>> ((index & 3) << 1)) & 3]",
      );
      const at = index * 4;
      output[at] = (color >>> 16) & 255;
      output[at + 1] = (color >>> 8) & 255;
      output[at + 2] = color & 255;
      output[at + 3] = 255;
    }
    return output;
  }
}

export class Wasm4Runtime {
  readonly memory: WebAssembly.Memory;
  readonly framebuffer: Wasm4Framebuffer;
  readonly #data: DataView;
  readonly #disk: Uint8Array;
  #diskSize = 0;
  /** The user's own disk while somebody else's game is on: what that game
   *  saves is not theirs, and is not kept. */
  #own: Uint8Array | null = null;
  #netplay = 0;
  #instance: WebAssembly.Instance | null = null;
  #cartridgeBytes: Uint8Array | null = null;

  constructor(
    private readonly diskName: string,
    private readonly ports: Wasm4Ports,
  ) {
    // The service worker's TS transform emits public field initializers in
    // the constructor body, after native private fields have initialized.
    // Establish their dependency order explicitly on both hosts.
    this.memory = new WebAssembly.Memory({ initial: 1, maximum: 1 });
    this.framebuffer = new Wasm4Framebuffer(this.memory);
    this.#data = new DataView(this.memory.buffer);
    this.#disk = new Uint8Array(DISK_BYTES);
    const stored = ports.readDisk(diskName);
    if (stored) {
      this.#diskSize = Math.min(stored.length, DISK_BYTES);
      this.#disk.set(stored.subarray(0, this.#diskSize));
    }
    this.reset();
  }

  reset(clearMemory = false): void {
    if (clearMemory) new Uint8Array(this.memory.buffer).fill(0);
    const palette = new Uint32Array(this.memory.buffer, 4, 4);
    palette.set(DEFAULT_PALETTE);
    this.#data.setUint16(20, 0x1203, true);
    this.#data.setInt16(26, 32767, true);
    this.#data.setInt16(28, 32767, true);
    new Uint8Array(this.memory.buffer, 22, 4).fill(0);
    this.#data.setUint8(30, 0);
    this.#data.setUint8(31, 0);
    this.#data.setUint8(NETPLAY_OFFSET, this.#netplay);
    this.framebuffer.clear();
    const start = this.#instance?.exports.start;
    if (typeof start === "function") Reflect.apply(start, undefined, []);
  }

  async load(bytes: Uint8Array): Promise<void> {
    if (bytes.length > 65536) throw new Error("WASM-4 cartridge exceeds 64 KiB");
    this.#cartridgeBytes = bytes.slice();
    this.#instance = null;
    const env = {
      memory: this.memory,
      rect: (x: number, y: number, width: number, height: number) => {
        this.framebuffer.rect(x, y, width, height);
      },
      oval: (x: number, y: number, width: number, height: number) => {
        this.framebuffer.oval(x, y, width, height);
      },
      line: (x1: number, y1: number, x2: number, y2: number) => {
        this.framebuffer.line(x1, y1, x2, y2);
      },
      hline: (x: number, y: number, length: number) => {
        this.framebuffer.hline(x, y, length);
      },
      vline: (x: number, y: number, length: number) => {
        this.framebuffer.vline(x, y, length);
      },
      text: (address: number, x: number, y: number) => {
        this.framebuffer.text(new Uint8Array(this.memory.buffer, address), x, y);
      },
      textUtf8: (address: number, length: number, x: number, y: number) => {
        this.framebuffer.text(new Uint8Array(this.memory.buffer, address, length), x, y);
      },
      textUtf16: (address: number, length: number, x: number, y: number) => {
        this.framebuffer.text(new Uint16Array(this.memory.buffer, address, length >>> 1), x, y);
      },
      blit: (
        address: number,
        x: number,
        y: number,
        width: number,
        height: number,
        flags: number,
      ) => {
        this.framebuffer.blit(
          new Uint8Array(this.memory.buffer, address),
          x,
          y,
          width,
          height,
          0,
          0,
          width,
          flags,
        );
      },
      blitSub: (
        address: number,
        x: number,
        y: number,
        width: number,
        height: number,
        sourceX: number,
        sourceY: number,
        stride: number,
        flags: number,
      ) => {
        this.framebuffer.blit(
          new Uint8Array(this.memory.buffer, address),
          x,
          y,
          width,
          height,
          sourceX,
          sourceY,
          stride,
          flags,
        );
      },
      tone: (frequency: number, duration: number, volume: number, flags: number) => {
        this.ports.tone(frequency, duration, volume, flags);
      },
      diskr: (address: number, length: number) => {
        const size = Math.min(Math.max(0, length), this.#diskSize);
        new Uint8Array(this.memory.buffer, address, size).set(this.#disk.subarray(0, size));
        return size;
      },
      diskw: (address: number, length: number) => {
        const size = Math.min(Math.max(0, length), DISK_BYTES);
        const bytes = new Uint8Array(this.memory.buffer, address, size);
        this.#disk.set(bytes);
        this.#diskSize = size;
        if (!this.#own) this.ports.writeDisk(this.diskName, bytes.slice());
        return size;
      },
      trace: (address: number) => {
        this.ports.trace(this.#string(address));
      },
      traceUtf8: (address: number, length: number) => {
        this.ports.trace(
          new TextDecoder().decode(new Uint8Array(this.memory.buffer, address, length)),
        );
      },
      traceUtf16: (address: number, length: number) => {
        this.ports.trace(
          new TextDecoder("utf-16le").decode(new Uint8Array(this.memory.buffer, address, length)),
        );
      },
      tracef: (address: number, args: number) => {
        this.ports.trace(this.#format(address, args));
      },
    };
    const compiled = exportWasm4Globals(bytes);
    const result = await WebAssembly.instantiate(compiled as Uint8Array<ArrayBuffer>, { env });
    this.#instance = result.instance;
    const start = result.instance.exports._start;
    if (typeof start === "function") Reflect.apply(start, undefined, []);
    const initialize = result.instance.exports._initialize;
    if (typeof initialize === "function") Reflect.apply(initialize, undefined, []);
    this.reset();
  }

  async restart(): Promise<void> {
    if (!this.#cartridgeBytes) throw new Error("WASM-4 cartridge has not loaded");
    if (this.#own) {
      this.#setDisk(this.#own);
      this.#own = null;
    }
    new Uint8Array(this.memory.buffer).fill(0);
    await this.load(this.#cartridgeBytes);
  }

  saveState(): Wasm4SavedState {
    if (!this.#instance) throw new Error("WASM-4 cartridge has not loaded");
    const globals: Record<string, string> = {};
    for (const [name, value] of Object.entries(this.#instance.exports))
      if (value instanceof WebAssembly.Global) globals[name] = String(value.value);
    return {
      memory: new Uint8Array(this.memory.buffer).slice(),
      globals,
      disk: this.#disk.slice(0, this.#diskSize),
    };
  }

  /** Whether the game that is on came from somebody else (restoreState). */
  get visiting(): boolean {
    return this.#own !== null;
  }

  /** Goes on from `state`. With `visiting` it is somebody else's game: its disk
   *  is the cartridge's until the cartridge starts anew or a state of the user's
   *  own is put in, and what it saves never reaches the user's saved disk. */
  restoreState(state: Wasm4SavedState, visiting = false): void {
    if (!this.#instance) throw new Error("WASM-4 cartridge has not loaded");
    if (state.memory.length !== this.memory.buffer.byteLength || state.disk.length > DISK_BYTES)
      throw new Error("Invalid WASM-4 save state");
    new Uint8Array(this.memory.buffer).set(state.memory);
    // Each peer keeps its own local NETPLAY register (active bit + local player slot).
    this.#data.setUint8(NETPLAY_OFFSET, this.#netplay);
    for (const [name, text] of Object.entries(state.globals)) {
      const value = this.#instance.exports[name];
      if (!(value instanceof WebAssembly.Global)) continue;
      try {
        value.value = typeof value.value === "bigint" ? BigInt(text) : Number(text);
      } catch {
        // Immutable WASM globals are included in the state but cannot change.
      }
    }
    if (!visiting) {
      this.#own = null;
      this.replaceDisk(state.disk);
      return;
    }
    this.#own ??= this.disk();
    this.#setDisk(state.disk);
  }

  /** The disk of the game that is on. */
  disk(): Uint8Array {
    return this.#disk.slice(0, this.#diskSize);
  }

  /** The user's saved disk, also while somebody else's game is on. */
  ownDisk(): Uint8Array {
    return this.#own?.slice() ?? this.disk();
  }

  /** Saves `bytes` as the user's disk. Somebody else's game goes on with its
   *  own: the user's is there when the cartridge starts anew. */
  replaceDisk(bytes: Uint8Array): void {
    if (bytes.length > DISK_BYTES) throw new Error("WASM-4 disk exceeds 1024 bytes");
    if (this.#own) this.#own = bytes.slice();
    else this.#setDisk(bytes);
    this.ports.writeDisk(this.diskName, bytes.slice());
  }

  #setDisk(bytes: Uint8Array): void {
    this.#disk.fill(0);
    this.#disk.set(bytes);
    this.#diskSize = bytes.length;
  }

  /** Updates the WASM-4 NETPLAY memory register (0x20): bit 2 = active, bits 0..1 = local player (0..3). */
  setNetplay(active: boolean, playerIndex = 0): void {
    const slot = Math.max(0, Math.min(3, Math.trunc(playerIndex)));
    this.#netplay = active ? NETPLAY_ACTIVE | slot : 0;
    this.#data.setUint8(NETPLAY_OFFSET, this.#netplay);
  }

  netplayState(): number {
    return this.#netplay;
  }

  input(gamepads: readonly number[], mouseX: number, mouseY: number, buttons: number): void {
    for (let index = 0; index < 4; index++) this.#data.setUint8(22 + index, gamepads[index] ?? 0);
    this.#data.setInt16(26, mouseX, true);
    this.#data.setInt16(28, mouseY, true);
    this.#data.setUint8(30, buttons);
  }

  update(): Uint8ClampedArray {
    if (!this.#instance) throw new Error("WASM-4 cartridge has not loaded");
    if ((this.#data.getUint8(31) & 1) === 0) this.framebuffer.clear();
    const update = this.#instance.exports.update;
    if (typeof update === "function") Reflect.apply(update, undefined, []);
    return this.framebuffer.rgba(this.memory);
  }

  #string(address: number): string {
    const bytes = new Uint8Array(this.memory.buffer);
    let end = address;
    while (end < bytes.length && bytes[end] !== 0) end++;
    return new TextDecoder().decode(bytes.subarray(address, end));
  }

  #format(address: number, args: number): string {
    let result = "";
    for (;;) {
      const char = this.#data.getUint8(address++);
      if (char === 0) return result;
      if (char !== 37) {
        result += String.fromCharCode(char);
        continue;
      }
      const conversion = this.#data.getUint8(address++);
      if (conversion === 37) result += "%";
      else if (conversion === 99) {
        result += String.fromCharCode(this.#data.getInt32(args, true));
        args += 4;
      } else if (conversion === 100 || conversion === 120) {
        result += this.#data.getInt32(args, true).toString(conversion === 100 ? 10 : 16);
        args += 4;
      } else if (conversion === 115) {
        result += this.#string(this.#data.getUint32(args, true));
        args += 4;
      } else if (conversion === 102) {
        result += String(this.#data.getFloat64(args, true));
        args += 8;
      } else result += `%${String.fromCharCode(conversion)}`;
    }
  }
}
