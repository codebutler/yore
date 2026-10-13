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

  #resourceKey(value: object): string {
    let key = this.#resourceKeys.get(value);
    if (key === undefined) {
      key = `${this.#resourceNamespace}:${++this.#nextResource}`;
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
      this.#commands!.push(command);
    };
    this.#backend = {
      clear: (...args) => record({ op: "clear", args }),
      drawPaint: (...args) => record({ op: "drawPaint", args }),
      drawRect: (...args) => record({ op: "drawRect", args }),
      drawRRect: (...args) => record({ op: "drawRRect", args }),
      drawOval: (...args) => record({ op: "drawOval", args }),
      drawArc: (...args) => record({ op: "drawArc", args }),
      drawCircle: (...args) => record({ op: "drawCircle", args }),
      drawLine: (...args) => record({ op: "drawLine", args }),
      drawPoints: (mode, points, paint) =>
        record({ op: "drawPoints", args: [mode, [...points], paint] }),
      drawPath: (path, paint, key) =>
        record({ op: "drawPath", args: [path, paint, key ?? this.#resourceKey(path)] }),
      drawQuad: (...args) => record({ op: "drawQuad", args }),
      drawImage: (bytes, x, y, width, height, paint, key) =>
        record({
          op: "drawImage",
          args: [bytes, x, y, width, height, paint, key ?? this.#resourceKey(bytes)],
        }),
      drawText: (...args) => record({ op: "drawText", args }),
      save: (...args) => record({ op: "save", args }),
      saveLayer: (...args) => record({ op: "saveLayer", args }),
      restore: (...args) => record({ op: "restore", args }),
      translate: (...args) => record({ op: "translate", args }),
      rotate: (...args) => record({ op: "rotate", args }),
      scale: (...args) => record({ op: "scale", args }),
      skew: (...args) => record({ op: "skew", args }),
      concat: (...args) => record({ op: "concat", args }),
      clipRect: (...args) => record({ op: "clipRect", args }),
      clipRRect: (...args) => record({ op: "clipRRect", args }),
      clipPath: (path, subtract, key) =>
        record({ op: "clipPath", args: [path, subtract, key ?? this.#resourceKey(path)] }),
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
    this.present({
      frame: this.#frame,
      size: this.size,
      appearance: this.appearanceValue,
      picture,
    });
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
    this.metrics.dispose();
  }
}
