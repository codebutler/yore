import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type {
  ParagraphMetrics,
  ParagraphSelection,
  StyledParagraphPaint,
  ParagraphPaintGlyph,
} from "./skia-paragraph.ts";
import type { TextMeasureScope } from "./skia-deferred-measure.ts";
import type { RasterParagraphInput, TextRasterTile, TextRasterResult } from "./skia-text-raster.ts";
import { textRasterContext } from "./skia-text-raster.ts";
import type { MeasureRequest } from "./skia-measure-thread.ts";
import { inverseTransformPoint } from "./paint-transform.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";
import { skiaAt } from "./skia-values.ts";

const TILE = 512;
const MAX_INPUT = 8_388_608;
const MAX_PIXELS = 256 * 1024 * 1024;
const UPLOAD_BYTES = 2 * TILE * TILE * 4;
interface Tile {
  readonly rect: TextRasterTile;
  readonly key: string;
  readonly entry: Entry;
  image?: SkiaImage;
  painted?: TextRasterResult;
  result?: TextRasterResult;
  imageRevision: number;
  resultRevision: number;
  bytes: number;
  attempts: number;
  pending: boolean;
  readonly owners: Map<TextMeasureScope, { version: unknown; epoch: number }>;
}
interface Entry {
  input: RasterParagraphInput;
  readonly context: string;
  cost: number;
  paintKey: string;
  revision: number;
  readonly tiles: Map<string, Tile>;
  readonly owners: Map<TextMeasureScope, unknown>;
}

/** Convert the device clip into paragraph-local coordinates. Native hosts do
 * not use this browser worker path. CanvasKit exposes both optional queries. */
export function visibleTextTiles(
  canvas: SkiaCanvas,
  x: number,
  y: number,
  width: number,
  metrics: ParagraphMetrics,
): TextRasterTile[] | null {
  if (!canvas.getDeviceClipBounds || !canvas.getTotalMatrix) return null;
  const m = canvas.getTotalMatrix(),
    clip = canvas.getDeviceClipBounds();
  const numberAt = (values: ArrayLike<number>, index: number, label: string): number => {
    const value = values[index];
    if (value === undefined)
      throw new RangeError(`${label} index ${String(index)} is out of bounds`);
    return value;
  };
  const matrix = [
    numberAt(m, 0, "Skia transform"),
    numberAt(m, 3, "Skia transform"),
    numberAt(m, 1, "Skia transform"),
    numberAt(m, 4, "Skia transform"),
    numberAt(m, 2, "Skia transform"),
    numberAt(m, 5, "Skia transform"),
  ] as const;
  const clipLeft = numberAt(clip, 0, "Skia clip");
  const clipTop = numberAt(clip, 1, "Skia clip");
  const clipRight = numberAt(clip, 2, "Skia clip");
  const clipBottom = numberAt(clip, 3, "Skia clip");
  const clipCorners: readonly (readonly [number, number])[] = [
    [clipLeft, clipTop],
    [clipRight, clipTop],
    [clipLeft, clipBottom],
    [clipRight, clipBottom],
  ];
  const corners = clipCorners.map(([cx, cy]) => inverseTransformPoint(matrix, { x: cx, y: cy }));
  const validCorners = corners.filter(
    (corner): corner is NonNullable<typeof corner> => corner !== null,
  );
  if (validCorners.length !== corners.length) return [];
  const left = Math.max(0, Math.min(...validCorners.map((c) => c.x)) - x);
  const top = Math.max(0, Math.min(...validCorners.map((c) => c.y)) - y);
  const right = Math.min(
    Math.max(width, metrics.width),
    Math.max(...validCorners.map((c) => c.x)) - x,
  );
  const bottom = Math.min(metrics.height, Math.max(...validCorners.map((c) => c.y)) - y);
  if (right <= left || bottom <= top) return [];
  // Full device scale, including DPR > 2. Admission is bounded by tile count
  // and bytes per frame, not by reducing resolution on large displays.
  const scale = Math.max(
    Math.hypot(numberAt(m, 0, "Skia transform"), numberAt(m, 3, "Skia transform")),
    Math.hypot(numberAt(m, 1, "Skia transform"), numberAt(m, 4, "Skia transform")),
  );
  const size = TILE / scale;
  const tiles: TextRasterTile[] = [];
  for (let row = Math.floor(top / size); row < Math.ceil(bottom / size); row++)
    for (let col = Math.floor(left / size); col < Math.ceil(right / size); col++) {
      tiles.push({ left: col * size, top: row * size, width: size, height: size, scale });
    }
  return tiles;
}

/** Main-thread image admission, stale pixels and visible interaction geometry. */
export class SkiaTextTiles {
  readonly #texts = new Map<string, Map<string, Entry>>();
  readonly #entries = new Set<Entry>();
  readonly #images = new Set<Tile>();
  readonly #queue: Tile[] = [];
  readonly #waiting = new Map<TextMeasureScope, unknown>();
  readonly #currentEntries = new WeakMap<TextMeasureScope, Entry>();
  readonly #epochs = new WeakMap<TextMeasureScope, number>();
  readonly #defaultScope: TextMeasureScope;
  #units = 0;
  #bytes = 0;
  #running = false;
  #disposed = false;
  #uploadedBytes = 0;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  constructor(
    readonly kit: SkiaApi,
    readonly raster: (
      input: RasterParagraphInput,
      tile: TextRasterTile,
      selection: ParagraphSelection | null,
    ) => Promise<TextRasterResult>,
    changed: () => void,
    readonly drop: (input: RasterParagraphInput) => void = () => {},
    readonly measured: (input: RasterParagraphInput, metrics: ParagraphMetrics) => boolean = () =>
      false,
  ) {
    this.#defaultScope = { version: () => 0, active: () => !this.#disposed, changed };
  }
  get resourceCount(): number {
    return [...this.#images].filter((t) => t.image).length;
  }
  beginFrame(): void {
    this.#prune();
    this.#uploadedBytes = 0;
  }
  #owners(entry: Entry): TextMeasureScope[] {
    for (const [owner, version] of entry.owners)
      if (
        !owner.active() ||
        owner.version() !== version ||
        this.#currentEntries.get(owner) !== entry
      )
        entry.owners.delete(owner);
    return [...entry.owners.keys()];
  }
  #notify(entry: Entry): void {
    for (const owner of this.#owners(entry)) owner.changed();
  }
  inputForMeasurement(
    request: Omit<MeasureRequest, "type" | "id">,
  ): RasterParagraphInput | undefined {
    if (request.width === undefined) return undefined;
    return this.#texts
      .get(request.styled?.state.text ?? request.text)
      ?.get(textRasterContext({ ...request, width: request.width }))?.input;
  }
  #entry(input: RasterParagraphInput): Entry | null {
    const text = input.styled?.state.text ?? input.text;
    const context = textRasterContext(input);
    const hovered = input.styled?.hoverLink;
    const hover = hovered == null ? undefined : input.styled?.state.links[hovered]?.hover;
    // Color/decoration hover is an immediate overlay. Font-changing hover
    // needs a new worker layout, but keeps the previous pixels until ready.
    const nativeHover =
      hover &&
      (hover.weight !== undefined ||
        hover.italic !== undefined ||
        hover.fontStyle !== undefined ||
        hover.family !== undefined ||
        hover.scale !== undefined ||
        hover.baseline !== undefined ||
        hover.opacity !== undefined ||
        hover.underline === false ||
        hover.strike === false)
        ? hovered
        : null;
    const paintKey = JSON.stringify([input.color, input.colors, nativeHover]);
    let entry = this.#texts.get(text)?.get(context);
    if (entry && entry.paintKey === paintKey) {
      this.#entries.delete(entry);
      this.#entries.add(entry);
      return entry;
    }
    const cost = text.length + context.length + paintKey.length;
    if (cost > MAX_INPUT) return null;
    const snapshot: RasterParagraphInput = {
      ...input,
      style: structuredClone(input.style),
      color: [...input.color],
      colors: structuredClone(input.colors),
      wrap: structuredClone(input.wrap),
      styled: input.styled
        ? {
            hoverLink: nativeHover,
            state: {
              ...input.styled.state,
              ranges: structuredClone(input.styled.state.ranges),
              links: structuredClone(input.styled.state.links),
            },
          }
        : null,
    };
    if (entry) {
      // Theme replacement preserves old pixels and geometry until each new
      // tile has been admitted. Selection and hover never change this key.
      this.drop(entry.input);
      this.#units += cost - entry.cost;
      entry.cost = cost;
      entry.input = snapshot;
      entry.paintKey = paintKey;
      entry.revision++;
      for (const tile of entry.tiles.values()) {
        tile.attempts = 0;
        tile.result = undefined;
        this.#charge(tile);
      }
      return entry;
    }
    while (this.#entries.size && (this.#entries.size >= 64 || this.#units + cost > MAX_INPUT)) {
      const oldest = this.#entries.values().next().value;
      if (!oldest) throw new Error("Text tile cache has no eviction candidate");
      this.#evict(oldest);
    }
    entry = {
      input: snapshot,
      context,
      cost,
      paintKey,
      revision: 0,
      tiles: new Map(),
      owners: new Map(),
    };
    let contexts = this.#texts.get(text);
    if (!contexts) {
      contexts = new Map();
      this.#texts.set(text, contexts);
    }
    contexts.set(context, entry);
    this.#entries.add(entry);
    this.#units += cost;
    return entry;
  }
  /** All hit testing uses geometry which arrived with visible pixels. Before
   * pixels arrive there is no glyph to hit; no fallback calls native layout. */
  hit(
    request: Omit<MeasureRequest, "type" | "id">,
    x: number,
    y: number,
  ): { offset: number; index: number | null; link: number | null } | null {
    if (request.width === undefined) return null;
    const entry = this.#texts
      .get(request.styled?.state.text ?? request.text)
      ?.get(textRasterContext({ ...request, width: request.width }));
    if (!entry) return null;
    let tileDistance = Infinity;
    const candidates: Tile[] = [];
    for (const tile of entry.tiles.values()) {
      if (!tile.painted) continue;
      const r = tile.rect;
      const distance =
        Math.max(r.top - y, 0, y - r.top - r.height) * 1_000_000 +
        Math.max(r.left - x, 0, x - r.left - r.width);
      if (distance < tileDistance) {
        candidates.length = 0;
        tileDistance = distance;
      }
      if (distance === tileDistance) candidates.push(tile);
    }
    let nearest: ParagraphPaintGlyph | undefined,
      distance = Infinity;
    for (const tile of candidates)
      for (const glyph of tile.painted?.glyphs ?? []) {
        const dy = Math.max(glyph.top - y, 0, y - glyph.bottom);
        const dx = Math.max(glyph.left - x, 0, x - glyph.right);
        // Prefer the nearest line before the nearest horizontal edge.
        const score = dy * 1_000_000 + dx;
        if (score < distance) {
          nearest = glyph;
          distance = score;
        }
      }
    if (!nearest) return null;
    const inside =
      x >= nearest.left && x <= nearest.right && y >= nearest.top && y <= nearest.bottom;
    return {
      offset: x < (nearest.left + nearest.right) / 2 ? nearest.leftOffset : nearest.rightOffset,
      index: inside ? nearest.from : null,
      link: inside ? nearest.link : null,
    };
  }
  draw(
    canvas: SkiaCanvas,
    input: RasterParagraphInput,
    x: number,
    y: number,
    metrics: ParagraphMetrics,
    selection: ParagraphSelection | null,
    paint: StyledParagraphPaint | null,
    scope = this.#defaultScope,
    fallback?: (tile: TextRasterTile) => void,
    painted?: (ready: boolean) => void,
    atomic = false,
  ): boolean {
    painted?.(false);
    if (this.#disposed) return false;
    const visible = visibleTextTiles(canvas, x, y, input.width, metrics);
    if (visible === null) return false;
    const entry = this.#entry(input);
    if (!entry) {
      for (const rect of visible) fallback?.(rect);
      return true;
    }
    this.#currentEntries.set(scope, entry);
    entry.owners.set(scope, scope.version());
    const epoch = (this.#epochs.get(scope) ?? 0) + 1;
    this.#epochs.set(scope, epoch);
    const readyTiles: Tile[] = [];
    let complete = true;
    for (const rect of visible) {
      const key = JSON.stringify(rect);
      let tile = entry.tiles.get(key);
      if (!tile) {
        tile = {
          rect,
          key,
          entry,
          bytes: 0,
          attempts: 0,
          pending: false,
          imageRevision: -1,
          resultRevision: -1,
          owners: new Map(),
        };
        entry.tiles.set(key, tile);
      }
      tile.owners.set(scope, { version: scope.version(), epoch });
      if (tile.result && tile.resultRevision === entry.revision) {
        const pixels = tile.result.width * tile.result.height * 4;
        if (this.#uploadedBytes + pixels <= UPLOAD_BYTES) {
          const result = tile.result;
          try {
            const image = this.kit.MakeImage(
              {
                width: result.width,
                height: result.height,
                colorType: this.kit.ColorType.RGBA_8888,
                alphaType: this.kit.AlphaType.Unpremul,
                colorSpace: this.kit.ColorSpace.SRGB,
              },
              result.pixels,
              result.width * 4,
            );
            if (!image) throw new Error("Could not create text raster image");
            const previous = tile.image;
            tile.image = image;
            tile.imageRevision = entry.revision;
            tile.painted = { ...result, pixels: new Uint8Array() };
            tile.result = undefined;
            this.#uploadedBytes += pixels;
            this.#charge(tile);
            previous?.delete();
            textMeasureTrace("tile-admit", { bytes: pixels, frameBytes: this.#uploadedBytes });
          } catch (error) {
            textMeasureTrace("tile-upload-failure", { error: String(error) });
            tile.result = undefined;
            tile.attempts = 3;
            this.#charge(tile);
            this.#retryLater();
          }
        } else this.#notify(entry);
      }
      if (!tile.image || tile.imageRevision !== entry.revision) complete = false;
      if (tile.image && tile.painted) {
        this.#images.delete(tile);
        this.#images.add(tile);
        if (atomic) readyTiles.push(tile);
        else this.#paint(canvas, tile, input, x, y, selection, paint);
      } else if (tile.attempts > 0 && !tile.pending) fallback?.(rect);
      if (
        tile.imageRevision !== entry.revision &&
        !tile.result &&
        !tile.pending &&
        tile.attempts < 3
      ) {
        if (this.#queue.length < 64) {
          tile.pending = true;
          this.#queue.push(tile);
        } else if (this.#waiting.size < 64) this.#waiting.set(scope, scope.version());
      }
    }
    this.#pump();
    if (atomic && complete)
      for (const tile of readyTiles) this.#paint(canvas, tile, input, x, y, selection, paint);
    painted?.(complete);
    return true;
  }
  #paint(
    canvas: SkiaCanvas,
    tile: Tile,
    input: RasterParagraphInput,
    x: number,
    y: number,
    selection: ParagraphSelection | null,
    paint: StyledParagraphPaint | null,
  ): void {
    const data = tile.painted,
      rect = tile.rect,
      paintedImage = tile.image;
    if (!data || !paintedImage) throw new Error("Text tile has no painted image");
    const hover = input.styled?.hoverLink;
    const format = hover == null ? undefined : input.styled?.state.links[hover]?.hover;
    const fill = new this.kit.Paint();
    canvas.save();
    try {
      canvas.clipRect(
        this.kit.XYWHRect(x + rect.left, y + rect.top, rect.width, rect.height),
        this.kit.ClipOp.Intersect,
        false,
      );
      for (const glyph of data.glyphs) {
        const selected = selection && glyph.to > selection.from && glyph.from < selection.to;
        const background = selected
          ? selection.color
          : glyph.link === hover && format?.background !== undefined && paint
            ? paint.color(format.background)
            : null;
        if (background) {
          fill.setColor(background);
          canvas.drawRect(
            this.kit.LTRBRect(x + glyph.left, y + glyph.top, x + glyph.right, y + glyph.bottom),
            fill,
          );
        }
      }
      const icons = (badges: boolean) => {
        if (!paint) return;
        for (const icon of data.icons)
          if (!!icon.badge === badges)
            paint.icon(
              icon.name,
              { ...icon.rect, left: x + icon.rect.left, top: y + icon.rect.top },
              Float32Array.from(icon.color),
              badges,
            );
      };
      // A badge's glyph goes under the text image: its label is in the image
      // and must sit on the glyph (the paragraph draws it after the glyph).
      // Every other icon stays over the image, as before badges.
      icons(true);
      const image = (imagePaint?: typeof fill) => {
        canvas.save();
        try {
          canvas.translate(x + rect.left, y + rect.top);
          canvas.scale(1 / rect.scale, 1 / rect.scale);
          canvas.drawImage(paintedImage, 0, 0, imagePaint);
        } finally {
          canvas.restore();
        }
      };
      if (format?.foreground === undefined || !paint) image();
      if (format && paint) {
        const foreground =
          format.foreground === undefined ? input.color : paint.color(format.foreground);
        fill.setColor(Float32Array.from(foreground));
        if (format.foreground !== undefined) {
          const builder = new this.kit.PathBuilder();
          for (const glyph of data.glyphs)
            if (glyph.link === hover)
              builder.addRect(
                this.kit.LTRBRect(x + glyph.left, y + glyph.top, x + glyph.right, y + glyph.bottom),
              );
          const path = builder.detachAndDelete();
          const filter = this.kit.ColorFilter.MakeBlend(
            Float32Array.from(foreground),
            this.kit.BlendMode.SrcIn,
          );
          canvas.save();
          try {
            canvas.clipPath(path, this.kit.ClipOp.Difference, false);
            image();
          } finally {
            canvas.restore();
          }
          canvas.save();
          try {
            canvas.clipPath(path, this.kit.ClipOp.Intersect, false);
            fill.setColorFilter(filter);
            image(fill);
          } finally {
            fill.setColorFilter(null);
            filter.delete();
            path.delete();
            canvas.restore();
          }
        }
        for (const glyph of data.glyphs) {
          if (glyph.link !== hover) continue;
          if (format.underline || format.strike) {
            const top = format.strike ? (glyph.top + glyph.bottom) / 2 : glyph.bottom - 1;
            canvas.drawRect(
              this.kit.XYWHRect(x + glyph.left, y + top, glyph.right - glyph.left, 1),
              fill,
            );
          }
        }
      }
      icons(false);
    } finally {
      canvas.restore();
      fill.delete();
    }
  }
  #charge(tile: Tile): void {
    const size = (result: TextRasterResult | undefined) =>
      result
        ? result.width * result.height * 4 + result.glyphs.length * 80 + result.icons.length * 80
        : 0;
    this.#bytes -= tile.bytes;
    tile.bytes = size(tile.result) + size(tile.painted);
    this.#bytes += tile.bytes;
    if (tile.bytes) this.#images.add(tile);
    else this.#images.delete(tile);
  }
  #wanted(tile: Tile): boolean {
    for (const [owner, state] of tile.owners)
      if (
        !owner.active() ||
        owner.version() !== state.version ||
        this.#epochs.get(owner) !== state.epoch
      )
        tile.owners.delete(owner);
    return tile.owners.size > 0;
  }
  #prune(): void {
    for (const entry of this.#entries) if (!this.#owners(entry).length) this.#evict(entry);
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const tile = skiaAt(this.#queue, i, "Pending text tile");
      if (this.#entries.has(tile.entry) && this.#wanted(tile)) continue;
      tile.pending = false;
      this.#queue.splice(i, 1);
      if (!tile.image && !tile.result) tile.entry.tiles.delete(tile.key);
    }
    for (const entry of this.#entries)
      for (const tile of entry.tiles.values()) {
        const wanted = this.#wanted(tile);
        if (!tile.pending && !tile.image && !tile.result && !wanted) entry.tiles.delete(tile.key);
      }
  }
  #recover(): void {
    for (const entry of this.#entries)
      for (const tile of entry.tiles.values())
        if (tile.attempts >= 3) {
          tile.attempts = 0;
          this.#notify(entry);
        }
  }
  #retryLater(): void {
    if (this.#retryTimer) return;
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (!this.#disposed) this.#recover();
    }, 30_000);
  }
  #pump(): void {
    if (this.#running || this.#disposed) return;
    this.#prune();
    const tile = this.#queue.shift();
    if (!tile) return;
    this.#running = true;
    tile.attempts++;
    const revision = tile.entry.revision,
      input = tile.entry.input;
    void Promise.resolve()
      .then(() => {
        if (
          this.#disposed ||
          !this.#entries.has(tile.entry) ||
          !this.#wanted(tile) ||
          tile.entry.revision !== revision
        )
          return null;
        return this.raster(input, tile.rect, null);
      })
      .then(
        (result) => {
          if (
            !result ||
            this.#disposed ||
            !this.#entries.has(tile.entry) ||
            !this.#wanted(tile) ||
            tile.entry.revision !== revision
          )
            return;
          this.#recover();
          if (this.measured(input, result.metrics))
            for (const owner of this.#owners(tile.entry)) {
              if (owner.measured) owner.measured();
              else owner.changed();
            }
          tile.result = result;
          tile.resultRevision = revision;
          this.#charge(tile);
          while (this.#images.size > 1 && this.#bytes > MAX_PIXELS) {
            const oldest = this.#images.values().next().value;
            if (!oldest) throw new Error("Text tile image cache has no eviction candidate");
            this.#release(oldest);
          }
          textMeasureTrace("tile-ready", {
            length: input.text.length,
            top: tile.rect.top,
            bytes: tile.bytes,
          });
        },
        (error: unknown) => {
          textMeasureTrace("tile-failure", { error: String(error), attempts: tile.attempts });
          if (!this.#disposed && tile.attempts >= 3) this.#retryLater();
        },
      )
      .finally(() => {
        tile.pending = false;
        this.#running = false;
        if (this.#disposed) return;
        this.#notify(tile.entry);
        for (const [owner, version] of this.#waiting)
          if (owner.active() && owner.version() === version) owner.changed();
        this.#waiting.clear();
        this.#pump();
      });
  }
  #release(tile: Tile): void {
    tile.entry.tiles.delete(tile.key);
    const image = tile.image;
    tile.image = undefined;
    tile.result = undefined;
    tile.painted = undefined;
    this.#images.delete(tile);
    this.#bytes -= tile.bytes;
    tile.bytes = 0;
    image?.delete();
  }
  #evict(entry: Entry): void {
    this.#entries.delete(entry);
    this.#units -= entry.cost;
    const text = entry.input.styled?.state.text ?? entry.input.text;
    const contexts = this.#texts.get(text);
    if (!contexts) throw new Error("Text tile cache lost its context index");
    contexts.delete(entry.context);
    if (!contexts.size) this.#texts.delete(text);
    const errors: unknown[] = [];
    try {
      this.drop(entry.input);
    } catch (error) {
      errors.push(error);
    }
    for (const tile of entry.tiles.values())
      try {
        this.#release(tile);
      } catch (error) {
        errors.push(error);
      }
    for (const owner of entry.owners.keys())
      if (this.#currentEntries.get(owner) === entry) this.#currentEntries.delete(owner);
    entry.owners.clear();
    if (errors.length) throw new AggregateError(errors, "Text tile eviction failed");
  }
  dispose(): void {
    this.#disposed = true;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    const errors: unknown[] = [];
    for (const entry of this.#entries)
      try {
        this.#evict(entry);
      } catch (error) {
        errors.push(error);
      }
    this.#queue.length = 0;
    this.#waiting.clear();
    if (errors.length) throw new AggregateError(errors, "Text tile disposal failed");
  }
}
