import type { SkiaApi, SkiaCanvas, SkiaImage } from "./skia-api.ts";
import type {
  ParagraphMetrics,
  ParagraphSelection,
  StyledParagraphPaint,
} from "./skia-paragraph.ts";
import type { TextMeasureScope } from "./skia-deferred-measure.ts";
import type { RasterParagraphInput, TextRasterTile, TextRasterResult } from "./skia-text-raster.ts";
import { inverseTransformPoint } from "./paint-transform.ts";
import { textMeasureTrace } from "./skia-text-measure-debug.ts";

const TILE = 512;
const MAX_INPUT = 8_388_608;
const MAX_PIXELS = 64 * 1024 * 1024;
interface Tile {
  readonly rect: TextRasterTile;
  readonly key: string;
  readonly entry: Entry;
  readonly selection: ParagraphSelection | null;
  image?: SkiaImage;
  result?: TextRasterResult;
  bytes: number;
  attempts: number;
  pending: boolean;
  readonly owners: Map<TextMeasureScope, { version: unknown; epoch: number }>;
}
interface Entry {
  readonly input: RasterParagraphInput;
  readonly context: string;
  readonly cost: number;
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
  const matrix = [m[0], m[3], m[1], m[4], m[2], m[5]] as const;
  const corners = [
    [clip[0], clip[1]],
    [clip[2], clip[1]],
    [clip[0], clip[3]],
    [clip[2], clip[3]],
  ].map(([cx, cy]) => inverseTransformPoint(matrix, { x: cx, y: cy }));
  if (corners.some((c) => !c)) return [];
  const left = Math.max(0, Math.min(...corners.map((c) => c!.x)) - x);
  const top = Math.max(0, Math.min(...corners.map((c) => c!.y)) - y);
  const right = Math.min(Math.max(width, metrics.width), Math.max(...corners.map((c) => c!.x)) - x);
  const bottom = Math.min(metrics.height, Math.max(...corners.map((c) => c!.y)) - y);
  if (right <= left || bottom <= top) return [];
  // Keep even an unusually large/high-DPI clip inside the image budget by
  // reducing raster resolution, never by omitting part of the visible text.
  let scale = Math.min(2, Math.max(Math.hypot(m[0], m[3]), Math.hypot(m[1], m[4])));
  const count = () =>
    (Math.ceil((right * scale) / TILE) - Math.floor((left * scale) / TILE)) *
    (Math.ceil((bottom * scale) / TILE) - Math.floor((top * scale) / TILE));
  while (count() > 48) scale /= 2;
  const size = TILE / scale;
  const tiles: TextRasterTile[] = [];
  for (let row = Math.floor(top / size); row < Math.ceil(bottom / size); row++)
    for (let col = Math.floor(left / size); col < Math.ceil(right / size); col++) {
      tiles.push({ left: col * size, top: row * size, width: size, height: size, scale });
    }
  return tiles;
}

/** Main-thread admission, GPU tile cache and scoped completion. All full-text
 * shaping/rasterization stays in the worker; uploads have a per-frame budget. */
export class SkiaTextTiles {
  readonly #texts = new Map<string, Map<string, Entry>>();
  readonly #entries = new Set<Entry>();
  readonly #images = new Set<Tile>();
  readonly #queue: Tile[] = [];
  readonly #waiting = new Map<TextMeasureScope, unknown>();
  #units = 0;
  #bytes = 0;
  #running = false;
  #disposed = false;
  #uploadUntil = 0;
  #uploads = 0;
  readonly #epochs = new WeakMap<TextMeasureScope, number>();
  readonly #defaultScope: TextMeasureScope;
  constructor(
    readonly kit: SkiaApi,
    readonly raster: (
      input: RasterParagraphInput,
      tile: TextRasterTile,
      selection: ParagraphSelection | null,
    ) => Promise<TextRasterResult>,
    changed: () => void,
  ) {
    this.#defaultScope = { version: () => 0, active: () => !this.#disposed, changed };
  }
  get resourceCount(): number {
    return [...this.#images].filter((tile) => tile.image !== undefined).length;
  }
  beginFrame(): void {
    this.#prune();
    this.#uploadUntil = performance.now() + 8;
    this.#uploads = 0;
  }
  #owners(entry: Entry): TextMeasureScope[] {
    for (const [owner, version] of entry.owners)
      if (!owner.active() || owner.version() !== version) entry.owners.delete(owner);
    return [...entry.owners.keys()];
  }
  #notify(entry: Entry): void {
    for (const owner of this.#owners(entry)) owner.changed();
  }
  #entry(input: RasterParagraphInput): Entry | null {
    const text = input.styled?.state.text ?? input.text;
    const context = JSON.stringify([
      input.style,
      input.width,
      input.color,
      input.colors,
      input.styled?.state.ranges,
      input.styled?.state.links,
      input.styled?.hoverLink,
      input.wrap,
    ]);
    const hit = this.#texts.get(text)?.get(context);
    if (hit) {
      this.#entries.delete(hit);
      this.#entries.add(hit);
      return hit;
    }
    const cost = text.length + context.length;
    if (cost > MAX_INPUT) return null;
    while (this.#entries.size && (this.#entries.size >= 64 || this.#units + cost > MAX_INPUT))
      this.#evict(this.#entries.values().next().value!);
    const snapshot: RasterParagraphInput = {
      ...input,
      style: structuredClone(input.style),
      color: [...input.color],
      colors: structuredClone(input.colors),
      wrap: structuredClone(input.wrap),
      styled: input.styled
        ? {
            ...input.styled,
            state: {
              ...input.styled.state,
              ranges: structuredClone(input.styled.state.ranges),
              links: structuredClone(input.styled.state.links),
            },
          }
        : null,
    };
    const entry: Entry = {
      input: snapshot,
      context,
      cost,
      tiles: new Map(),
      owners: new Map(),
    };
    let contexts = this.#texts.get(text);
    if (!contexts) this.#texts.set(text, (contexts = new Map()));
    contexts.set(context, entry);
    this.#entries.add(entry);
    this.#units += cost;
    return entry;
  }
  /** Returns false only for hosts without a clip query. Pending or over-budget
   * work stays blank rather than falling back to synchronous full-text paint. */
  draw(
    canvas: SkiaCanvas,
    input: RasterParagraphInput,
    x: number,
    y: number,
    metrics: ParagraphMetrics,
    selection: ParagraphSelection | null,
    paint: StyledParagraphPaint | null,
    scope = this.#defaultScope,
  ): boolean {
    if (this.#disposed) return false;
    const visible = visibleTextTiles(canvas, x, y, input.width, metrics);
    if (visible === null) return false;
    const entry = this.#entry(input);
    if (!entry) return true;
    entry.owners.set(scope, scope.version());
    const epoch = (this.#epochs.get(scope) ?? 0) + 1;
    this.#epochs.set(scope, epoch);
    for (const rect of visible) {
      const key = JSON.stringify([
        rect,
        selection && { ...selection, color: Array.from(selection.color) },
      ]);
      let tile = entry.tiles.get(key);
      if (!tile) {
        tile = {
          rect,
          key,
          entry,
          selection: selection ? { ...selection, color: Float32Array.from(selection.color) } : null,
          bytes: 0,
          attempts: 0,
          pending: false,
          owners: new Map(),
        };
        entry.tiles.set(key, tile);
      }
      tile.owners.set(scope, { version: scope.version(), epoch });
      if (
        tile.result &&
        !tile.image &&
        (this.#uploads === 0 || performance.now() < this.#uploadUntil)
      ) {
        const result = tile.result;
        const uploadStarted = performance.now();
        try {
          tile.image =
            this.kit.MakeImage(
              {
                width: result.width,
                height: result.height,
                colorType: this.kit.ColorType.RGBA_8888,
                alphaType: this.kit.AlphaType.Unpremul,
                colorSpace: this.kit.ColorSpace.SRGB,
              },
              result.pixels,
              result.width * 4,
            ) ?? undefined;
          if (!tile.image) throw new Error("Could not upload text raster tile");
          // Native image owns its copy; keep only small icon/metrics metadata.
          tile.result = { ...result, pixels: new Uint8Array() };
          this.#uploads++;
          textMeasureTrace("tile-upload", {
            ms: performance.now() - uploadStarted,
            bytes: tile.bytes,
          });
        } catch (error) {
          textMeasureTrace("tile-upload-failure", { error: String(error) });
          this.#release(tile, false);
          tile.attempts = 3;
        }
      }
      if (tile.image) {
        this.#images.delete(tile);
        this.#images.add(tile);
        canvas.save();
        try {
          canvas.translate(x + rect.left, y + rect.top);
          canvas.scale(1 / rect.scale, 1 / rect.scale);
          const drawStarted = performance.now();
          canvas.drawImage(tile.image, 0, 0);
          textMeasureTrace("tile-draw", { ms: performance.now() - drawStarted, top: rect.top });
        } finally {
          canvas.restore();
        }
        if (paint)
          for (const icon of tile.result?.icons ?? []) {
            canvas.save();
            try {
              canvas.clipRect(
                this.kit.XYWHRect(x + rect.left, y + rect.top, rect.width, rect.height),
                this.kit.ClipOp.Intersect,
                false,
              );
              paint.icon(
                icon.name,
                { ...icon.rect, left: x + icon.rect.left, top: y + icon.rect.top },
                Float32Array.from(icon.color),
              );
            } finally {
              canvas.restore();
            }
          }
      } else if (tile.result) this.#notify(entry);
      else if (!tile.pending && tile.attempts < 3 && this.#queue.length < 64) {
        tile.pending = true;
        this.#queue.push(tile);
      } else if (!tile.pending && tile.attempts < 3 && this.#waiting.size < 64) {
        this.#waiting.set(scope, scope.version());
      }
    }
    this.#pump();
    return true;
  }
  #wanted(tile: Tile): boolean {
    return [...tile.owners].some(
      ([owner, state]) =>
        owner.active() &&
        owner.version() === state.version &&
        this.#epochs.get(owner) === state.epoch,
    );
  }
  #prune(): void {
    for (const entry of this.#entries) if (!this.#owners(entry).length) this.#evict(entry);
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const tile = this.#queue[i];
      if (this.#entries.has(tile.entry) && this.#wanted(tile)) continue;
      tile.pending = false;
      this.#queue.splice(i, 1);
      if (!tile.image && !tile.result) tile.entry.tiles.delete(tile.key);
    }
    for (const entry of this.#entries)
      for (const tile of entry.tiles.values())
        if (!tile.pending && !tile.image && !tile.result && !this.#wanted(tile))
          entry.tiles.delete(tile.key);
  }
  #pump(): void {
    if (this.#running || this.#disposed) return;
    this.#prune();
    const tile = this.#queue.shift();
    if (!tile) return;
    this.#running = true;
    tile.attempts++;
    void Promise.resolve()
      .then(() => this.raster(tile.entry.input, tile.rect, tile.selection))
      .then(
        (result) => {
          if (this.#disposed || !this.#entries.has(tile.entry) || !this.#wanted(tile)) return;
          while (this.#images.size && this.#bytes + result.pixels.byteLength > MAX_PIXELS)
            this.#release(this.#images.values().next().value!);
          tile.result = result;
          tile.bytes = result.pixels.byteLength;
          this.#bytes += tile.bytes;
          this.#images.add(tile);
          textMeasureTrace("tile-ready", {
            length: tile.entry.input.text.length,
            top: tile.rect.top,
            bytes: tile.bytes,
          });
        },
        (error: unknown) => {
          textMeasureTrace("tile-failure", { error: String(error), attempts: tile.attempts });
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
  #release(tile: Tile, forget = true): void {
    if (forget) tile.entry.tiles.delete(tile.key);
    const image = tile.image;
    tile.image = undefined;
    tile.result = undefined;
    this.#images.delete(tile);
    this.#bytes -= tile.bytes;
    tile.bytes = 0;
    // Eviction permits re-rasterization after a later scroll revisit.
    tile.attempts = 0;
    image?.delete();
  }
  #evict(entry: Entry): void {
    this.#entries.delete(entry);
    this.#units -= entry.cost;
    const text = entry.input.styled?.state.text ?? entry.input.text;
    const contexts = this.#texts.get(text)!;
    contexts.delete(entry.context);
    if (!contexts.size) this.#texts.delete(text);
    const errors: unknown[] = [];
    for (const tile of entry.tiles.values()) {
      try {
        this.#release(tile);
      } catch (error) {
        errors.push(error);
      }
    }
    entry.owners.clear();
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Text tile eviction failed");
  }
  dispose(): void {
    this.#disposed = true;
    const errors: unknown[] = [];
    for (const entry of this.#entries) {
      try {
        this.#evict(entry);
      } catch (error) {
        errors.push(error);
      }
    }
    this.#queue.length = 0;
    this.#waiting.clear();
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Text tile disposal failed");
  }
}
