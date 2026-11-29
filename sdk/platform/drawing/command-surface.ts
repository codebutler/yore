// A worker records whole frames; the presentation renderer owns their pixels.
import type { DrawingBackend, DrawingSurface, PictureCommand } from "./surfaces.ts";
import type { DrawingAppearance, DrawingSurfaceSize, DrawingPicture } from "./thread.ts";
import {
  invert,
  layerGeometry,
  layerPlacement,
  multiply,
  sameLayer,
  TransformStack,
  type Affine,
  type LayerGeometry,
} from "./layers.ts";

/** A layer as a command stream keeps it: its drawing, replayed in place
 *  wherever it is drawn. The renderer that presents the frames keeps no
 *  state between them, so a layer cannot be rasterized there once and
 *  reused; replaying it puts the same pixels on the same device pixels
 *  (layers.ts), at the cost of drawing it every frame. */
interface CommandLayer {
  readonly geometry: LayerGeometry;
  readonly commands: PictureCommand[];
}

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
  readonly #transform = new TransformStack();
  readonly #layers = new Map<string, CommandLayer>();
  #active: { readonly name: string; readonly layer: CommandLayer; depth: number } | null = null;
  #depth = 0;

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
      (this.#active?.layer.commands ?? commands).push(command);
    };
    const t = this.#transform;
    this.#backend = {
      clear: (...args) => {
        if (this.#active) throw new Error("Painter: clear is refused inside a layer");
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
        t.save();
        this.#depth++;
      },
      saveLayer: (...args) => {
        record({ op: "saveLayer", args });
        t.save();
        this.#depth++;
      },
      restore: (...args) => {
        // As a drawing surface does: never below the frame's (or layer's) base.
        if (this.#depth === 0) return;
        record({ op: "restore", args });
        t.restore();
        this.#depth--;
      },
      translate: (...args) => {
        record({ op: "translate", args });
        t.translate(...args);
      },
      rotate: (...args) => {
        record({ op: "rotate", args });
        t.rotate(...args);
      },
      scale: (...args) => {
        record({ op: "scale", args });
        t.scale(...args);
      },
      skew: (...args) => {
        record({ op: "skew", args });
        t.skew(...args);
      },
      concat: (...args) => {
        record({ op: "concat", args });
        t.concat(...args);
      },
      beginLayer: (name, x, y, width, height) => {
        if (this.#active) throw new Error("Painter: layers do not nest; end the open layer first");
        const geometry = layerGeometry(t.current, x, y, width, height);
        let layer = this.#layers.get(name);
        const continued = !!layer && sameLayer(layer.geometry, geometry);
        if (!layer || !continued) {
          layer = { geometry, commands: [] };
          this.#layers.set(name, layer);
        }
        this.#active = { name, layer, depth: this.#depth };
        this.#depth = 0;
        t.save();
        // The layer's commands replay with the transform they were made under.
        layer.commands.push({ op: "save", args: [] });
        const [a, b, c, d, e, f] = this.#css(t.current);
        layer.commands.push({ op: "concat", args: [a, b, c, d, e, f] });
        return continued;
      },
      endLayer: () => {
        const active = this.#active;
        if (!active) throw new Error("Painter: endLayer without a beginLayer");
        while (this.#depth > 0) this.#backend.restore();
        active.layer.commands.push({ op: "restore", args: [] });
        t.restore();
        this.#depth = active.depth;
        this.#active = null;
      },
      drawLayer: (name, dx, dy) => {
        if (this.#active?.name === name)
          throw new Error("Painter: a layer cannot be drawn into itself");
        const layer = this.#layers.get(name);
        if (!layer) return false;
        const now = t.current;
        const at = layerPlacement(layer.geometry, now, dx, dy);
        const g = layer.geometry;
        const density = this.size.density;
        record({ op: "save", args: [] });
        // To the frame's own (CSS pixel) coordinates: clip to the layer's
        // pixels where they land, as a blit of them would cover.
        const toBase = multiply(invert(now), [density, 0, 0, density, 0, 0]);
        record({ op: "concat", args: [...toBase] });
        record({
          op: "clipRect",
          args: [at.x / density, at.y / density, g.width / density, g.height / density, false],
        });
        // Each layer command's replay transform starts from its own concat,
        // made relative to the frame's base: undo the base, move by the
        // whole device pixels the placement rounded to.
        const moved: Affine = [1, 0, 0, 1, at.x - g.x, at.y - g.y];
        const shift = multiply(
          [1 / density, 0, 0, 1 / density, 0, 0],
          multiply(moved, [density, 0, 0, density, 0, 0]),
        );
        record({ op: "concat", args: [...shift] });
        for (const command of layer.commands) record(command);
        record({ op: "restore", args: [] });
        return true;
      },
      dropLayer: (name) => {
        if (this.#active?.name === name)
          throw new Error("Painter: end a layer before dropping it");
        this.#layers.delete(name);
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
      if (this.#active) this.#backend.endLayer();
      this.#frame = frame;
      this.#commands = [];
      this.#depth = 0;
      this.#transform.reset([this.size.density, 0, 0, this.size.density, 0, 0]);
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
  /** A device-pixel transform as the frame's CSS-pixel commands give it. */
  #css(m: Affine): Affine {
    const density = this.size.density;
    return multiply([1 / density, 0, 0, 1 / density, 0, 0], m);
  }
  resize(size: DrawingSurfaceSize): void {
    if (
      size.width !== this.size.width ||
      size.height !== this.size.height ||
      size.density !== this.size.density
    )
      this.#layers.clear();
    this.size = size;
  }
  appearance(value: DrawingAppearance): void {
    // Kept for parity with a rasterizing surface, whose layers hold colours.
    if (JSON.stringify(value) !== JSON.stringify(this.appearanceValue)) this.#layers.clear();
    this.appearanceValue = value;
  }
  dispose(): void {
    this.#layers.clear();
    this.#active = null;
    this.#commands = null;
    this.#last = null;
    this.metrics.dispose();
  }
}
