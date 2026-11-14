// A worker records whole frames; the presentation renderer owns their pixels.
import type { DrawingBackend, DrawingSurface, PictureCommand } from "./surfaces.ts";
import type { DrawingAppearance, DrawingSurfaceSize, DrawingPicture } from "./thread.ts";

export class CommandSurface implements DrawingSurface {
  #frame = 0;
  #presented = 0;
  #commands: PictureCommand[] | null = null;
  readonly #backend: DrawingBackend;
  // A restarted producer must not alias an older producer's cached resources.
  readonly #resourceNamespace = crypto.randomUUID();
  readonly #resourceKeys = new WeakMap<object, string>();
  #nextResource = 0;
  /** The last frame presented, so a read can draw it again. */
  #last: DrawingPicture | null = null;

  get lastPicture(): DrawingPicture | null {
    return this.#last;
  }

  /** The size the surface draws at now. */
  get sizeValue(): DrawingSurfaceSize {
    return this.size;
  }

  #resourceKey(value: object): string {
    let key = this.#resourceKeys.get(value);
    if (key === undefined) {
      key = `${this.#resourceNamespace}:${String(++this.#nextResource)}`;
      this.#resourceKeys.set(value, key);
    }
    return key;
  }
  constructor(
    private size: DrawingSurfaceSize,
    private appearanceValue: DrawingAppearance,
    readonly metrics: DrawingBackend & { dispose(): void },
    readonly present: (picture: DrawingPicture) => void,
  ) {
    const record = (command: PictureCommand) => {
      const commands = this.#commands;
      if (!commands) throw new Error("Drawing commands require an active frame");
      commands.push(command);
    };
    this.#backend = {
      clear: (...args) => {
        record({ op: "clear", args });
      },
      drawPaint: (...args) => {
        record({ op: "drawPaint", args });
      },
      drawRect: (...args) => {
        record({ op: "drawRect", args });
      },
      drawRRect: (...args) => {
        record({ op: "drawRRect", args });
      },
      drawOval: (...args) => {
        record({ op: "drawOval", args });
      },
      drawArc: (...args) => {
        record({ op: "drawArc", args });
      },
      drawCircle: (...args) => {
        record({ op: "drawCircle", args });
      },
      drawLine: (...args) => {
        record({ op: "drawLine", args });
      },
      drawPoints: (mode, points, paint) => {
        record({ op: "drawPoints", args: [mode, [...points], paint] });
      },
      drawPath: (path, paint, key) => {
        record({ op: "drawPath", args: [path, paint, key ?? this.#resourceKey(path)] });
      },
      drawQuad: (...args) => {
        record({ op: "drawQuad", args });
      },
      drawImage: (bytes, x, y, width, height, paint, key) => {
        record({
          op: "drawImage",
          args: [bytes, x, y, width, height, paint, key ?? this.#resourceKey(bytes)],
        });
      },
      // Copied now: the caller may refill its buffer before the frame is sent.
      drawPixels: (pixels, ...rest) => {
        record({
          op: "drawPixels",
          args: [
            { width: pixels.width, height: pixels.height, data: pixels.data.slice() },
            ...rest,
          ],
        });
      },
      drawText: (...args) => {
        record({ op: "drawText", args });
      },
      save: (...args) => {
        record({ op: "save", args });
      },
      saveLayer: (...args) => {
        record({ op: "saveLayer", args });
      },
      restore: (...args) => {
        record({ op: "restore", args });
      },
      translate: (...args) => {
        record({ op: "translate", args });
      },
      rotate: (...args) => {
        record({ op: "rotate", args });
      },
      scale: (...args) => {
        record({ op: "scale", args });
      },
      skew: (...args) => {
        record({ op: "skew", args });
      },
      concat: (...args) => {
        record({ op: "concat", args });
      },
      clipRect: (...args) => {
        record({ op: "clipRect", args });
      },
      clipRRect: (...args) => {
        record({ op: "clipRRect", args });
      },
      clipPath: (path, subtract, key) => {
        record({ op: "clipPath", args: [path, subtract, key ?? this.#resourceKey(path)] });
      },
      measureText: (text, font) => metrics.measureText(text, font),
      textAscent: (font) => metrics.textAscent(font),
    };
  }
  begin(frame: number): DrawingBackend {
    if (frame <= this.#presented) throw new Error("Painter: this painter's frame has ended");
    if (frame !== this.#frame) {
      this.#frame = frame;
      this.#commands = [];
    }
    return this.#backend;
  }
  flush(): boolean {
    if (!this.#commands) return false;
    const picture = this.#commands;
    this.#commands = null;
    this.#presented = this.#frame;
    this.#last = {
      frame: this.#frame,
      size: this.size,
      appearance: this.appearanceValue,
      picture,
    };
    this.present(this.#last);
    return true;
  }
  resize(size: DrawingSurfaceSize): void {
    this.size = size;
  }
  appearance(value: DrawingAppearance): void {
    this.appearanceValue = value;
  }
  dispose(): void {
    this.#commands = null;
    this.#last = null;
    this.metrics.dispose();
  }
}
