import type { CanvasPixels } from "./canvas-values-contract.ts";
import type {
  SkiaApi,
  SkiaCanvas,
  SkiaImage,
  SkiaPicture,
  SkiaSurface,
  SkiaSvgDocument,
} from "./skia-api.ts";
import { windowPictures, type PictureOwner } from "./skia-picture-budget.ts";
import type { Rect, RgbColor, WidgetId } from "./types.ts";

type Mask =
  | { kind: "vector"; width: number; height: number; picture: SkiaPicture; image: SkiaImage | null }
  | { kind: "image"; width: number; height: number; image: SkiaImage };

type ParsedPath = { d: string; opacity: number; evenOdd: boolean };
type ParsedSvg = { width: number; height: number; paths: ParsedPath[] };

// Pixelarticons' plain filled paths can be recorded once at their viewBox
// size. More elaborate SVGs retain the browser/host decoder's full semantics.
function parsePlainSvg(bytes: Uint8Array): ParsedSvg | null {
  const source = new TextDecoder().decode(bytes);
  if (!/<svg\b/.test(source)) return null;
  const box = /\bviewBox=["']\s*([\d.-]+)[\s,]+([\d.-]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/.exec(
    source,
  );
  if (!box || Number(box[1]) !== 0 || Number(box[2]) !== 0) return null;
  const width = Number(box[3]),
    height = Number(box[4]);
  if (!(width > 0 && height > 0) || width > 4096 || height > 4096) return null;
  let body = source;
  if (/<(?:defs|g|clipPath)\b/i.test(source)) {
    // Some pixelarticons wrap filled paths in a clip that exactly matches the
    // viewBox. That clip cannot remove any pixels, so its group is still a
    // plain path drawing. Other clips keep the host's SVG decoder.
    const group = /<g\s+clip-path=["']url\(#([\w-]+)\)["']\s*>([\s\S]*?)<\/g>/i.exec(source);
    if (!group) return null;
    const clip =
      /<clipPath\s+id=["']([\w-]+)["']\s*>\s*<path\b[^>]*\bd=["']([^"']+)["'][^>]*\/?>\s*<\/clipPath>/i.exec(
        source,
      );
    if (!clip || clip[1] !== group[1] || clip[2] !== `M0 0h${width}v${height}H0z`) return null;
    body = group[2]!;
  }
  if (/<(?:mask|use|rect|circle|ellipse|line|polyline|polygon|text|image)\b/i.test(body))
    return null;
  const paths: ParsedPath[] = [];
  for (const match of body.matchAll(/<path\b([^>]*)\/?\s*>/g)) {
    const attrs = match[1]!;
    const d = /\bd=["']([^"']+)["']/.exec(attrs)?.[1];
    if (!d || /\b(?:stroke|transform|clip-path|style|filter)\s*=/.test(attrs)) return null;
    const fill = /\bfill=["']([^"']+)["']/.exec(attrs)?.[1];
    if (fill === "none") continue;
    const opacity =
      Number(/\bopacity=["']([^"']+)["']/.exec(attrs)?.[1] ?? 1) *
      Number(/\bfill-opacity=["']([^"']+)["']/.exec(attrs)?.[1] ?? 1);
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) return null;
    paths.push({
      d,
      opacity,
      evenOdd: /\bfill-rule=["']evenodd["']/.test(attrs),
    });
  }
  return paths.length ? { width, height, paths } : null;
}

interface Entry extends PictureOwner {
  readonly source: string;
  readonly bytes: Uint8Array;
  readonly parsed: ParsedSvg | null;
  mask: Mask | null;
  releasePicture(): void;
}

const ATLAS_SIDE = 512;
class MaskAtlas implements PictureOwner {
  readonly slots = new Map<string, number>();
  readonly columns: number;
  readonly capacity: number;
  readonly strideX: number;
  readonly strideY: number;
  nextSlot = 0;
  surface: SkiaSurface | null = null;
  image: SkiaImage | null = null;
  dirty = false;
  lastAddAt = 0;
  constructor(
    readonly kit: SkiaApi,
    readonly width: number,
    readonly height: number,
    readonly onEvict: () => void,
  ) {
    this.strideX = width + 2;
    this.strideY = height + 2;
    this.columns = Math.floor(ATLAS_SIDE / this.strideX);
    this.capacity = this.columns * Math.floor(ATLAS_SIDE / this.strideY);
  }
  get hasRoom(): boolean {
    return this.nextSlot < this.capacity;
  }
  releasePicture(): void {
    const hadResources = !!this.image || !!this.surface;
    this.image?.delete();
    this.surface?.dispose();
    this.image = null;
    this.surface = null;
    this.slots.clear();
    this.nextSlot = 0;
    this.dirty = false;
    if (hadResources) this.onEvict();
  }
  add(entry: Entry): boolean {
    if (this.slots.has(entry.source)) return true;
    if (!this.hasRoom) return false;
    if (!this.surface) {
      if (!windowPictures.reserve(this, ATLAS_SIDE * ATLAS_SIDE * 8)) return false;
      this.surface = this.kit.MakeSurface(ATLAS_SIDE, ATLAS_SIDE);
      if (!this.surface) {
        windowPictures.forget(this);
        return false;
      }
      this.surface.getCanvas().clear(this.kit.TRANSPARENT);
    }
    const mask = entry.mask;
    if (mask?.kind !== "vector") {
      if (!this.slots.size) {
        windowPictures.forget(this);
        this.releasePicture();
      }
      return false;
    }
    const slot = this.nextSlot;
    const left = (slot % this.columns) * this.strideX + 1;
    const top = Math.floor(slot / this.columns) * this.strideY + 1;
    // Release the previous immutable snapshot before writing to its surface,
    // otherwise a copy-on-write snapshot would retain the old atlas texture.
    this.image?.delete();
    this.image = null;
    const canvas = this.surface.getCanvas();
    canvas.save();
    try {
      canvas.translate(left, top);
      canvas.scale(this.width / mask.width, this.height / mask.height);
      canvas.drawPicture?.(mask.picture);
    } finally {
      canvas.restore();
    }
    this.slots.set(entry.source, slot);
    this.nextSlot++;
    this.dirty = true;
    this.lastAddAt = performance.now();
    return true;
  }
  sprite(source: string): { image: SkiaImage; sourceRect: number[] } | null {
    const slot = this.slots.get(source);
    if (slot === undefined || !this.surface) return null;
    // An immutable snapshot after every incoming icon would upload the whole
    // atlas repeatedly during cold open. Keep using the per-source image until
    // the additions have been idle for one short interval.
    if (this.dirty && performance.now() - this.lastAddAt < 200) return null;
    if (!this.image || this.dirty) {
      this.image?.delete();
      this.image = this.surface.makeImageSnapshot();
      this.dirty = false;
    }
    if (!this.image) return null;
    windowPictures.touch(this);
    const left = (slot % this.columns) * this.strideX + 1;
    const top = Math.floor(slot / this.columns) * this.strideY + 1;
    return {
      image: this.image,
      sourceRect: [left, top, left + this.width, top + this.height],
    };
  }
}

const caches = new WeakMap<SkiaApi, SharedMasks>();

const vectorJobs: Array<{
  run: () => Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}> = [];
let vectorFramePending = false;
function queueVector(run: () => Promise<void>, priority = false): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (priority) vectorJobs.unshift({ run, resolve, reject });
    else vectorJobs.push({ run, resolve, reject });
    if (!vectorFramePending) scheduleVectorFrame();
  });
}
function scheduleVectorFrame(): void {
  vectorFramePending = true;
  const frame = () => {
    const start = performance.now();
    let built = 0;
    // Keep source parsing/recording under one frame's idle slice. Resolve
    // each job only after its native recording has finished.
    while (vectorJobs.length && built < 4 && performance.now() - start < 6) {
      const job = vectorJobs.shift()!;
      void job.run().then(job.resolve, job.reject);
      built++;
    }
    vectorFramePending = false;
    if (vectorJobs.length) scheduleVectorFrame();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(frame);
  else setTimeout(frame, 0);
}

/** Shared per CanvasKit instance and JS realm. Worker and main each own their
 * native Skia context; neither may pass native pictures across that boundary. */
class SharedMasks {
  disposed = false;
  readonly entries = new Map<string, Promise<Entry>>();
  readonly ready = new Map<string, Entry>();
  readonly rebuilding = new Map<string, Promise<void>>();
  readonly owners = new Set<{ restored(source: string): void }>();
  readonly atlasEnabled: boolean;
  readonly atlases = new Map<string, MaskAtlas[]>();
  readonly atlasJobs = new Map<string, Promise<void>>();
  readonly atlasFailures = new Set<string>();
  readonly drawMisses: Array<{ source: string; width: number; height: number; dpr: number }> = [];
  readonly stats = {
    sourceReads: 0,
    parses: 0,
    vectorBuilds: 0,
    rasterMisses: 0,
    hits: 0,
    evictions: 0,
    vectorBuildMs: 0,
    worstVectorBuildMs: 0,
    drawCalls: 0,
    drawMs: 0,
    atlasHits: 0,
    atlasMisses: 0,
    atlasSnapshots: 0,
    atlasEvictions: 0,
  };
  constructor(readonly kit: SkiaApi) {
    let atlasEnabled = true;
    try {
      atlasEnabled =
        (
          globalThis as { localStorage?: { getItem(key: string): string | null } }
        ).localStorage?.getItem("yore.skia.iconCacheAtlas") !== "0";
    } catch {
      // Native hosts and workers may not expose localStorage.
    }
    this.atlasEnabled = atlasEnabled;
    try {
      if (
        (
          globalThis as { localStorage?: { getItem(key: string): string | null } }
        ).localStorage?.getItem("yore.skia.iconCacheDebug") === "1"
      ) {
        (globalThis as { yoreSkiaIconCache?: unknown }).yoreSkiaIconCache = {
          dump: () => {
            const snapshot = {
              ...this.stats,
              sources: this.entries.size,
              budgetBytes: windowPictures.bytes,
              atlasEnabled: this.atlasEnabled,
              atlases: [...this.atlases].map(([key, pages]) => ({
                key,
                sprites: pages.reduce((total, page) => total + page.slots.size, 0),
              })),
              drawMisses: this.drawMisses,
            };
            console.log("[skia-icon-cache]", snapshot);
            return snapshot;
          },
          reset: () => {
            for (const key of Object.keys(this.stats) as (keyof typeof this.stats)[])
              this.stats[key] = 0;
            this.drawMisses.length = 0;
          },
        };
      }
    } catch {
      /* Workers and native hosts may have no localStorage. */
    }
  }
  atlas(source: string, width: number, height: number, dpr: number): MaskAtlas | null {
    const key = `${width}x${height}@${dpr}`;
    const pages = this.atlases.get(key);
    return pages?.find((page) => page.slots.has(source)) ?? null;
  }
  #page(width: number, height: number, dpr: number): MaskAtlas | null {
    const key = `${width}x${height}@${dpr}`;
    let pages = this.atlases.get(key);
    if (!pages) {
      pages = [];
      this.atlases.set(key, pages);
    }
    let page = pages.find((candidate) => candidate.hasRoom);
    if (!page) {
      page = new MaskAtlas(this.kit, width, height, () => {
        this.stats.atlasEvictions++;
        this.atlasFailures.clear();
      });
      if (!page.capacity) return null;
      pages.push(page);
    }
    return page;
  }
  #fillAtlas(entry: Entry, width: number, height: number, dpr: number): boolean {
    if (this.atlas(entry.source, width, height, dpr)) return true;
    const page = this.#page(width, height, dpr);
    if (!page) return false;
    this.stats.atlasMisses++;
    return page.add(entry);
  }
  requestAtlas(entry: Entry, width: number, height: number, dpr: number): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.atlas(entry.source, width, height, dpr)) return Promise.resolve();
    const jobKey = `${entry.source}|${width}x${height}@${dpr}`;
    if (this.atlasFailures.has(jobKey)) return Promise.resolve();
    const pending = this.atlasJobs.get(jobKey);
    if (pending) return pending;
    const job = queueVector(async () => {
      if (this.disposed) return;
      if (!this.#fillAtlas(entry, width, height, dpr)) this.atlasFailures.add(jobKey);
    }, true)
      .catch((error: unknown) => console.error("[skia-icon-cache] Unable to fill atlas", error))
      .finally(() => this.atlasJobs.delete(jobKey));
    this.atlasJobs.set(jobKey, job);
    return job;
  }
  load(
    source: string,
    read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    svg?: (bytes: Uint8Array) => SkiaSvgDocument,
    rasterizeSvg?: (
      bytes: Uint8Array,
      signal: AbortSignal,
      size: "intrinsic",
    ) => Promise<CanvasPixels>,
  ): Promise<Entry> {
    const hit = this.entries.get(source);
    if (hit) {
      this.stats.hits++;
      return hit;
    }
    const task = (async () => {
      this.stats.sourceReads++;
      const bytes = await read(source, new AbortController().signal);
      const head = new TextDecoder().decode(bytes.subarray(0, 1024));
      const isSvg = /<svg[\s>]/.test(head);
      const parsed =
        isSvg && source.includes("img/icons/pixelarticons/") ? parsePlainSvg(bytes) : null;
      if (parsed) this.stats.parses++;
      const entry: Entry = {
        source,
        bytes,
        parsed,
        mask: null,
        releasePicture: () => {
          if (!entry.mask) return;
          if (entry.mask.kind === "vector") {
            entry.mask.picture.delete();
            entry.mask.image?.delete();
          } else entry.mask.image.delete();
          entry.mask = null;
          for (const key of this.atlasFailures)
            if (key.startsWith(`${source}|`)) this.atlasFailures.delete(key);
          this.stats.evictions++;
        },
      };
      if (parsed) await queueVector(() => this.realize(entry, svg, rasterizeSvg));
      else await this.realize(entry, svg, rasterizeSvg);
      if (this.disposed) {
        windowPictures.forget(entry);
        entry.releasePicture();
        return entry;
      }
      this.ready.set(source, entry);
      return entry;
    })().catch((error: unknown) => {
      this.entries.delete(source);
      this.ready.delete(source);
      throw error;
    });
    this.entries.set(source, task);
    return task;
  }
  async realize(
    entry: Entry,
    svg?: (bytes: Uint8Array) => SkiaSvgDocument,
    rasterizeSvg?: (
      bytes: Uint8Array,
      signal: AbortSignal,
      size: "intrinsic",
    ) => Promise<CanvasPixels>,
  ): Promise<void> {
    if (this.disposed) return;
    if (entry.mask) {
      windowPictures.touch(entry);
      return;
    }
    const kit = this.kit;
    if (entry.parsed && kit.PictureRecorder) {
      const started = performance.now();
      const recorder = new kit.PictureRecorder();
      try {
        const { width, height, paths } = entry.parsed;
        const canvas = recorder.beginRecording(kit.LTRBRect(0, 0, width, height));
        const paint = new kit.Paint();
        try {
          paint.setColor(kit.BLACK);
          paint.setAntiAlias(true);
          for (const spec of paths) {
            const path = kit.Path.MakeFromSVGString(spec.d);
            if (!path) throw new Error(`Invalid SVG path in ${entry.source}`);
            try {
              path.setFillType(spec.evenOdd ? kit.FillType.EvenOdd : kit.FillType.Winding);
              paint.setColor(kit.Color(0, 0, 0, spec.opacity));
              canvas.drawPath(path, paint);
            } finally {
              path.delete();
            }
          }
        } finally {
          paint.delete();
        }
        const picture = recorder.finishRecordingAsPicture();
        const surface = kit.MakeSurface(width, height);
        let image: SkiaImage | null = null;
        if (surface) {
          try {
            surface.getCanvas().clear(kit.TRANSPARENT);
            surface.getCanvas().drawPicture?.(picture);
            image = surface.makeImageSnapshot();
          } finally {
            surface.dispose();
          }
        }
        const bytes =
          Math.max(1, picture.approximateBytesUsed?.() ?? 4096) + (image ? width * height * 8 : 0);
        if (windowPictures.reserve(entry, bytes)) {
          entry.mask = { kind: "vector", width, height, picture, image };
          this.stats.vectorBuilds++;
          const elapsed = performance.now() - started;
          this.stats.vectorBuildMs += elapsed;
          this.stats.worstVectorBuildMs = Math.max(this.stats.worstVectorBuildMs, elapsed);
          return;
        }
        picture.delete();
        image?.delete();
      } finally {
        recorder.delete();
      }
    }
    this.stats.rasterMisses++;
    let image = kit.MakeImageFromEncoded(entry.bytes);
    if (!image && rasterizeSvg) {
      const pixels = await rasterizeSvg(entry.bytes, new AbortController().signal, "intrinsic");
      image = kit.MakeImage(
        {
          width: pixels.width,
          height: pixels.height,
          alphaType: kit.AlphaType.Unpremul,
          colorType: kit.ColorType.RGBA_8888,
          colorSpace: kit.ColorSpace.SRGB,
        },
        pixels.data,
        pixels.width * 4,
      );
    } else if (!image && svg) {
      const document = svg(entry.bytes);
      try {
        const width = Math.max(1, Math.round(document.width ?? 300));
        const height = Math.max(1, Math.round(document.height ?? 150));
        if (width > 4096 || height > 4096) throw new Error("SVG mask is too large");
        const surface = kit.MakeSurface(width, height);
        if (!surface) throw new Error("Could not create SVG mask surface");
        try {
          surface.getCanvas().clear(kit.TRANSPARENT);
          document.render(surface.getCanvas(), 0, 0, width, height);
          image = surface.makeImageSnapshot();
        } finally {
          surface.dispose();
        }
      } finally {
        document.delete();
      }
    }
    if (!image) throw new Error(`Could not decode mask: ${entry.source}`);
    const bytes = image.width() * image.height() * 8;
    if (!windowPictures.reserve(entry, bytes)) {
      image.delete();
      throw new Error("Mask exceeds picture budget");
    }
    entry.mask = {
      kind: "image",
      width: image.width(),
      height: image.height(),
      image,
    };
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    caches.delete(this.kit);
    for (const entry of this.ready.values()) {
      windowPictures.forget(entry);
      entry.releasePicture();
    }
    for (const pages of this.atlases.values())
      for (const page of pages) {
        windowPictures.forget(page);
        page.releasePicture();
      }
    this.entries.clear();
    this.ready.clear();
    this.atlases.clear();
    this.atlasFailures.clear();
  }
}

export class SkiaMasks<TKey = WidgetId> {
  readonly #sources = new Map<TKey, string>();
  #revision = 0;
  #disposed = false;
  constructor(
    private readonly kit: SkiaApi,
    private readonly read: (source: string, signal: AbortSignal) => Promise<Uint8Array>,
    private readonly svg?: (bytes: Uint8Array) => SkiaSvgDocument,
    private readonly rasterizeSvg?: (
      bytes: Uint8Array,
      signal: AbortSignal,
      size: "intrinsic",
    ) => Promise<CanvasPixels>,
    private readonly invalidate: (id: TKey) => void = () => {},
    private readonly rasterScale: () => number = () => 1,
  ) {
    this.cache.owners.add(this);
  }
  get revision(): number {
    return this.#revision;
  }
  get size(): number {
    return this.#sources.size;
  }
  has(id: TKey): boolean {
    return this.#sources.has(id);
  }
  get cache(): SharedMasks {
    let cache = caches.get(this.kit);
    if (!cache) {
      cache = new SharedMasks(this.kit);
      caches.set(this.kit, cache);
    }
    return cache;
  }
  async set(
    id: TKey,
    source: string,
  ): Promise<{ state: "ready" } | { state: "error"; error: unknown } | { state: "cancelled" }> {
    this.#sources.set(id, source);
    try {
      await this.cache.load(source, this.read, this.svg, this.rasterizeSvg);
      if (this.#sources.get(id) !== source) return { state: "cancelled" };
      this.#revision++;
      return { state: "ready" };
    } catch (error) {
      return { state: "error", error };
    }
  }
  delete(id: TKey): void {
    if (this.#sources.delete(id)) this.#revision++;
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#sources.clear();
    const cache = this.cache;
    cache.owners.delete(this);
    if (!cache.owners.size) cache.dispose();
  }
  restored(source: string): void {
    for (const [id, current] of this.#sources)
      if (current === source) {
        this.#revision++;
        this.invalidate(id);
      }
  }
  draw(id: TKey, canvas: SkiaCanvas, rect: Rect, color: RgbColor): void {
    const source = this.#sources.get(id);
    if (!source) return;
    const entry = this.cache.ready.get(source);
    const mask = entry?.mask;
    if (entry && !mask && !this.cache.rebuilding.has(source)) {
      const task = this.cache
        .realize(entry, this.svg, this.rasterizeSvg)
        .then(() => {
          for (const owner of this.cache.owners) owner.restored(source);
        })
        .catch((error: unknown) => console.error("[skia-icon-cache] Unable to restore mask", error))
        .finally(() => this.cache.rebuilding.delete(source));
      this.cache.rebuilding.set(source, task);
    }
    if (!mask || rect.width <= 0 || rect.height <= 0) return;
    const started = performance.now();
    this.cache.stats.hits++;
    windowPictures.touch(entry);
    const scale = Math.min(rect.width / mask.width, rect.height / mask.height);
    const left = rect.left + (rect.width - mask.width * scale) / 2;
    const top = rect.top + (rect.height - mask.height * scale) / 2;
    const drawWidth = mask.width * scale;
    const drawHeight = mask.height * scale;
    const dpr = this.rasterScale();
    const pixelWidth = Math.max(1, Math.round(drawWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(drawHeight * dpr));
    const filter = this.kit.ColorFilter.MakeBlend(
      this.kit.Color(...color.rgb, color.opacity),
      this.kit.BlendMode.SrcIn,
    );
    const paint = new this.kit.Paint();
    paint.setColorFilter(filter);
    let painted = false;
    try {
      if (mask.kind === "image") {
        canvas.drawImageRectOptions(
          mask.image,
          this.kit.LTRBRect(0, 0, mask.width, mask.height),
          this.kit.LTRBRect(left, top, left + mask.width * scale, top + mask.height * scale),
          this.kit.FilterMode.Linear,
          this.kit.MipmapMode.None,
          paint,
        );
        painted = true;
      } else if (
        this.cache.atlasEnabled &&
        canvas.drawAtlas &&
        pixelWidth <= 128 &&
        pixelHeight <= 128
      ) {
        const atlas = this.cache.atlas(source, pixelWidth, pixelHeight, dpr);
        if (!atlas && this.cache.drawMisses.length < 5)
          this.cache.drawMisses.push({ source, width: pixelWidth, height: pixelHeight, dpr });
        if (atlas) {
          const needsSnapshot = atlas.dirty || !atlas.image;
          const sprite = atlas.sprite(source);
          if (sprite) {
            if (needsSnapshot) this.cache.stats.atlasSnapshots++;
            canvas.drawAtlas(
              sprite.image,
              sprite.sourceRect,
              [drawWidth / pixelWidth, 0, left, top],
              paint,
              this.kit.BlendMode.SrcOver,
              null,
              { filter: this.kit.FilterMode.Linear, mipmap: this.kit.MipmapMode.None },
            );
            this.cache.stats.atlasHits++;
            painted = true;
            return;
          }
        }
        const jobKey = `${source}|${pixelWidth}x${pixelHeight}@${dpr}`;
        if (!this.cache.atlasFailures.has(jobKey))
          void this.cache.requestAtlas(entry, pixelWidth, pixelHeight, dpr);
        if (mask.image) {
          canvas.drawImageRectOptions(
            mask.image,
            this.kit.LTRBRect(0, 0, mask.width, mask.height),
            this.kit.LTRBRect(left, top, left + drawWidth, top + drawHeight),
            this.kit.FilterMode.Linear,
            this.kit.MipmapMode.None,
            paint,
          );
          painted = true;
        } else {
          canvas.save();
          try {
            canvas.saveLayer(paint);
            canvas.translate(left, top);
            canvas.scale(scale, scale);
            canvas.drawPicture?.(mask.picture);
            canvas.restore();
            painted = true;
          } finally {
            canvas.restore();
          }
        }
      } else {
        if (mask.image) {
          canvas.drawImageRectOptions(
            mask.image,
            this.kit.LTRBRect(0, 0, mask.width, mask.height),
            this.kit.LTRBRect(left, top, left + drawWidth, top + drawHeight),
            this.kit.FilterMode.Linear,
            this.kit.MipmapMode.None,
            paint,
          );
          painted = true;
        } else {
          canvas.save();
          try {
            canvas.saveLayer(paint);
            canvas.translate(left, top);
            canvas.scale(scale, scale);
            canvas.drawPicture?.(mask.picture);
            canvas.restore();
            painted = true;
          } finally {
            canvas.restore();
          }
        }
      }
    } finally {
      paint.delete();
      filter.delete();
      if (painted) {
        this.cache.stats.drawCalls++;
        this.cache.stats.drawMs += performance.now() - started;
      }
    }
  }
}
