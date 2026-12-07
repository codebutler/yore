// A worker records whole frames; the presentation renderer owns their pixels.
import {
  replayPicture,
  type DrawingBackend,
  type DrawingSurface,
  type PictureCommand,
} from "./surfaces.ts";
import type { DrawingAppearance, DrawingSurfaceSize, DrawingPicture } from "./thread.ts";
import {
  layerGeometry,
  layerPlacement,
  layerScaledPlacement,
  multiply,
  sameLayer,
  TransformStack,
  type Affine,
  type LayerGeometry,
} from "./layers.ts";

/** One `beginLayer`..`endLayer` slice recorded on a command stream, kept so a
 *  cold surface readback (`replayLast`) can reconstruct prior persistent layers. */
interface LayerSegment {
  readonly cssMatrix: Affine;
  readonly beginArgs: readonly [string, number, number, number, number];
  readonly commands: PictureCommand[];
}

/** A persistent offscreen layer tracked across command-stream frames: the
 *  stream emits `beginLayer`/`endLayer`/`drawLayer`/`dropLayer` directly so the
 *  presenting renderer caches the raster across frames. */
interface CommandLayer {
  readonly geometry: LayerGeometry;
  readonly segments: LayerSegment[];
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
  /** The last frame presented and the layers alive at its start, so a cold
   *  readback can draw it again. */
  #last: DrawingPicture | null = null;
  #frameStartLayers = new Map<string, readonly LayerSegment[]>();
  #lastPriorLayers = new Map<string, readonly LayerSegment[]>();
  readonly #transform = new TransformStack();
  readonly #layers = new Map<string, CommandLayer>();
  #active: { readonly name: string; readonly segment: LayerSegment; depth: number } | null = null;
  #depth = 0;

  get lastPicture(): DrawingPicture | null {
    return this.#last;
  }

  /** Replays the last presented picture onto a fresh target surface, restoring
   *  any persistent layers that existed before that frame. */
  replayLast(target: DrawingSurface): void {
    const last = this.#last;
    if (!last) {
      target.begin(1);
      return;
    }
    if (this.#lastPriorLayers.size === 0) {
      replayPicture(target.begin(1), last.picture);
      return;
    }
    const setup = target.begin(1);
    for (const segments of this.#lastPriorLayers.values()) {
      for (const seg of segments) {
        setup.save();
        setup.concat(...seg.cssMatrix);
        setup.beginLayer(...seg.beginArgs);
        replayPicture(setup, seg.commands);
        setup.endLayer();
        setup.restore();
      }
    }
    replayPicture(target.begin(2), last.picture);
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
      this.#active?.segment.commands.push(command);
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
        const commands = this.#commands;
        if (!commands) throw new Error("Drawing commands require an active frame");
        const geometry = layerGeometry(t.current, x, y, width, height);
        let layer = this.#layers.get(name);
        const continued = !!layer && sameLayer(layer.geometry, geometry);
        const segment: LayerSegment = {
          cssMatrix: this.#css(t.current),
          beginArgs: [name, x, y, width, height],
          commands: [],
        };
        if (!layer || !continued) {
          layer = { geometry, segments: [segment] };
          this.#layers.set(name, layer);
        } else {
          layer.segments.push(segment);
        }
        commands.push({ op: "beginLayer", args: [name, x, y, width, height] });
        this.#active = { name, segment, depth: this.#depth };
        this.#depth = 0;
        t.save();
        return continued;
      },
      endLayer: () => {
        const active = this.#active;
        if (!active) throw new Error("Painter: endLayer without a beginLayer");
        while (this.#depth > 0) this.#backend.restore();
        const commands = this.#commands;
        if (!commands) throw new Error("Drawing commands require an active frame");
        commands.push({ op: "endLayer", args: [] });
        t.restore();
        this.#depth = active.depth;
        this.#active = null;
      },
      drawLayer: (name, dx, dy) => {
        if (this.#active?.name === name)
          throw new Error("Painter: a layer cannot be drawn into itself");
        const layer = this.#layers.get(name);
        if (!layer) return false;
        layerPlacement(layer.geometry, t.current, dx, dy);
        record({ op: "drawLayer", args: [name, dx, dy] });
        return true;
      },
      drawLayerScaled: (name, dx, dy) => {
        if (this.#active?.name === name)
          throw new Error("Painter: a layer cannot be drawn into itself");
        const layer = this.#layers.get(name);
        if (!layer) return false;
        layerScaledPlacement(layer.geometry, t.current, dx, dy);
        record({ op: "drawLayerScaled", args: [name, dx, dy] });
        return true;
      },
      dropLayer: (name) => {
        if (this.#active?.name === name) throw new Error("Painter: end a layer before dropping it");
        this.#layers.delete(name);
        record({ op: "dropLayer", args: [name] });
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
      this.#frameStartLayers = new Map(
        Array.from(this.#layers, ([name, layer]) => [name, layer.segments.slice()]),
      );
      this.#commands = [];
      this.#depth = 0;
      this.#transform.reset([this.size.density, 0, 0, this.size.density, 0, 0]);
    }
    return this.#backend;
  }
  flush(): boolean {
    if (!this.#commands) return false;
    if (this.#active) this.#backend.endLayer();
    const picture = this.#commands;
    this.#commands = null;
    this.#presented = this.#frame;
    this.#lastPriorLayers = this.#frameStartLayers;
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
    this.#frameStartLayers.clear();
    this.#lastPriorLayers.clear();
    this.#active = null;
    this.#commands = null;
    this.#last = null;
    this.metrics.dispose();
  }
}
