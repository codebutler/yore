import { storageHost } from "../storage-host.ts";
import { requiredValue as checkedInvariant } from "../required-value.ts";
import { promiseFrom } from "../../std/promise.ts";
import { SkiaMaskJobs } from "./skia-mask-jobs.ts";
import { noteTurn, timeTurn } from "../turn-watch.ts";
import { countImageDraws, takeImageFrameMisses } from "./skia-images.ts";
import type { CanvasPixels } from "./canvas-values-contract.ts";
import type {
  SkiaApi,
  SkiaCanvas,
  SkiaImage,
  SkiaPaint,
  SkiaPicture,
  SkiaSurface,
  SkiaSvgDocument,
} from "./skia-api.ts";
import { PictureBudget, maskPictures, type PictureOwner } from "./skia-picture-budget.ts";
import type { Rect, RgbColor, WidgetId } from "./types.ts";

type Mask =
  | { kind: "vector"; width: number; height: number; picture: SkiaPicture; image: SkiaImage }
  | { kind: "image"; width: number; height: number; image: SkiaImage };

type ParsedPath = { d: string; opacity: number; evenOdd: boolean };
type ParsedSvg = { width: number; height: number; paths: ParsedPath[] };

interface MaskOwner {
  restored(source: string): void;
  atlasReady(variants: ReadonlySet<string>): void;
}

function isSvgSource(bytes: Uint8Array): boolean {
  return /<svg[\s>]/.test(new TextDecoder().decode(bytes.subarray(0, 1024)));
}

/** The size an SVG mask is recorded at: its authored width and height, the
 *  missing one from the viewBox's ratio, and the viewBox itself when neither
 *  is authored (its user units: a vector mask only needs the shape's aspect,
 *  and the atlas redraws it at every drawn size). Only a document with
 *  neither keeps CSS's 300x150 default object size. */
function svgNaturalSize(
  bytes: Uint8Array,
  document: SkiaSvgDocument,
): { width: number; height: number } {
  const root = /<svg\b[^>]*>/.exec(new TextDecoder().decode(bytes.subarray(0, 4096)))?.[0] ?? "";
  const box =
    /\bviewBox=["']\s*[\d.eE+-]+[\s,]+[\d.eE+-]+[\s,]+([\d.eE+]+)[\s,]+([\d.eE+]+)\s*["']/.exec(
      root,
    );
  const boxWidth = Number(box?.[1]),
    boxHeight = Number(box?.[2]);
  const ratio = boxWidth > 0 && boxHeight > 0 ? boxWidth / boxHeight : null;
  let width = document.width,
    height = document.height;
  if (width === null && height === null) {
    width = ratio === null ? 300 : boxWidth;
    height = ratio === null ? 150 : boxHeight;
  } else if (width === null) width = ratio === null ? 300 : (height ?? 150) * ratio;
  else if (height === null) height = ratio === null ? 150 : width / ratio;
  const size = {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height ?? 150)),
  };
  if (size.width > 4096 || size.height > 4096) throw new Error("SVG mask is too large");
  return size;
}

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
    if (!clip || clip[1] !== group[1] || clip[2] !== `M0 0h${String(width)}v${String(height)}H0z`)
      return null;
    body = checkedInvariant(group[2], "required group[2]");
  }
  if (/<(?:mask|use|rect|circle|ellipse|line|polyline|polygon|text|image)\b/i.test(body))
    return null;
  const paths: ParsedPath[] = [];
  for (const match of body.matchAll(/<path\b([^>]*)\/?\s*>/g)) {
    const attrs = checkedInvariant(match[1], "required match[1]");
    const d = /\bd=["']([^"']+)["']/.exec(attrs)?.[1];
    if (!d || /\b(?:stroke|transform|clip-path|style|filter)\s*=/.test(attrs)) return null;
    const fill = /\bfill=["']([^"']+)["']/.exec(attrs)?.[1];
    if (fill === "none") continue;
    const opacity =
      Number(/(?<![-\w])opacity=["']([^"']+)["']/.exec(attrs)?.[1] ?? 1) *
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

const MAX_ATLAS_SIDE = 512;
const MASK_READY_PROMISE: Promise<{ state: "ready" }> = Promise.resolve({ state: "ready" });
const MASK_CANCELLED_PROMISE: Promise<{ state: "cancelled" }> = Promise.resolve({
  state: "cancelled",
});
/** Atlas pages have their own small LRU so an unusual series of icon sizes
 * cannot evict retained window display lists from the shared picture budget. */
export const iconAtlasPictures = new PictureBudget(8 * 1024 * 1024, 8 * 1024 * 1024);
/** What idle vector masks may hold: their source bytes, recorded pictures and
 *  snapshots together (`idleMemory`). Sized by memory, not by count: a
 *  512-entry count once evicted Glyphs' 2,496 icons while scrolling back over
 *  them, about 7 KB each, re-reading and re-recording them. The masks' own
 *  picture budget (`maskPictures`, 32 MB) still bounds the pictures. */
export const IDLE_ICON_BYTES = 24 * 1024 * 1024;
/** An idle entry's memory: its source bytes plus, for a vector mask, its
 *  picture and snapshot (as `#realizeVector` reserves them). */
function idleMemory(entry: Entry): number {
  const mask = entry.mask;
  if (mask?.kind !== "vector") return entry.bytes.byteLength;
  return (
    entry.bytes.byteLength +
    Math.max(1, mask.picture.approximateBytesUsed?.() ?? 4096) +
    mask.width * mask.height * 8
  );
}
function atlasSide(stride: number): number {
  let side = 1;
  while (side < stride * 4 && side < MAX_ATLAS_SIDE) side *= 2;
  return side;
}
class MaskAtlas implements PictureOwner {
  readonly slots = new Map<string, number>();
  readonly columns: number;
  readonly capacity: number;
  readonly strideX: number;
  readonly strideY: number;
  readonly sideX: number;
  readonly sideY: number;
  nextSlot = 0;
  /** Slots captured by the immutable image; later slots use their source until
   * the next snapshot, while earlier slots keep drawing the old image. */
  snapshotSlots = 0;
  surface: SkiaSurface | null = null;
  image: SkiaImage | null = null;
  dirty = false;
  lastAddAt = 0;
  constructor(
    readonly kit: SkiaApi,
    readonly width: number,
    readonly height: number,
    readonly onEvict: (sources: readonly string[]) => void,
    readonly onChange: () => void,
    readonly onSnapshot: (sources: readonly string[]) => void,
  ) {
    this.strideX = width + 2;
    this.strideY = height + 2;
    this.sideX = atlasSide(this.strideX);
    this.sideY = atlasSide(this.strideY);
    this.columns = Math.floor(this.sideX / this.strideX);
    this.capacity = this.columns * Math.floor(this.sideY / this.strideY);
  }
  get hasRoom(): boolean {
    return this.nextSlot < this.capacity;
  }
  releasePicture(): void {
    const hadResources = !!this.image || !!this.surface;
    const sources = [...this.slots.keys()];
    this.image?.delete();
    this.surface?.dispose();
    this.image = null;
    this.surface = null;
    this.slots.clear();
    this.nextSlot = 0;
    this.snapshotSlots = 0;
    this.dirty = false;
    if (hadResources) this.onEvict(sources);
  }
  add(entry: Entry): boolean {
    if (this.slots.has(entry.source)) return true;
    if (!this.hasRoom) return false;
    if (!this.surface) {
      if (!iconAtlasPictures.reserve(this, this.sideX * this.sideY * 8)) return false;
      this.surface = this.kit.MakeSurface(this.sideX, this.sideY);
      if (!this.surface) {
        iconAtlasPictures.forget(this);
        return false;
      }
      this.surface.getCanvas().clear(this.kit.TRANSPARENT);
    }
    const mask = entry.mask;
    if (mask?.kind !== "vector") {
      if (!this.slots.size) {
        iconAtlasPictures.forget(this);
        this.releasePicture();
      }
      return false;
    }
    const slot = this.nextSlot;
    const left = (slot % this.columns) * this.strideX + 1;
    const top = Math.floor(slot / this.columns) * this.strideY + 1;
    // Keep the previous immutable image for sprites already captured by it.
    // The bounded atlas budget reserves both the surface and a COW snapshot.
    const canvas = this.surface.getCanvas();
    if (!canvas.drawPicture) return false;
    canvas.save();
    try {
      canvas.translate(left, top);
      canvas.scale(this.width / mask.width, this.height / mask.height);
      canvas.drawPicture(mask.picture);
    } finally {
      canvas.restore();
    }
    this.slots.set(entry.source, slot);
    this.nextSlot++;
    this.dirty = true;
    this.lastAddAt = performance.now();
    this.onChange();
    return true;
  }
  snapshot(): readonly string[] {
    if (!this.surface || !this.dirty) return [];
    const added = [...this.slots.keys()].slice(this.snapshotSlots);
    const snapshot: () => SkiaImage | null = this.surface.makeImageSnapshot.bind(this.surface);
    const image = timeTurn("mask.atlas.snapshot", snapshot);
    if (!image) return [];
    this.image?.delete();
    this.image = image;
    this.snapshotSlots = this.nextSlot;
    this.dirty = false;
    this.onChange();
    this.onSnapshot(added);
    return added;
  }
  sprite(
    source: string,
    forceSnapshot = false,
    freezeSnapshot = false,
  ): { image: SkiaImage; sourceRect: number[] } | null {
    const slot = this.slots.get(source);
    if (slot === undefined || !this.surface) return null;
    // An immutable snapshot after every incoming icon would upload the whole
    // atlas repeatedly during cold open. Keep using the per-source image until
    // the additions have been idle for one short interval.
    if (freezeSnapshot) {
      if (!this.image || slot >= this.snapshotSlots) return null;
    } else if (!forceSnapshot && this.dirty && performance.now() - this.lastAddAt < 200) {
      if (!this.image || slot >= this.snapshotSlots) return null;
    } else if (!this.image || this.dirty) {
      this.snapshot();
    }
    // A failed snapshot retains the old image, which contains only old slots.
    if (!this.image || slot >= this.snapshotSlots) return null;
    iconAtlasPictures.touch(this);
    const left = (slot % this.columns) * this.strideX + 1;
    const top = Math.floor(slot / this.columns) * this.strideY + 1;
    return {
      image: this.image,
      sourceRect: [left, top, left + this.width, top + this.height],
    };
  }
}

const caches = new WeakMap<SkiaApi, SharedMasks>();

const vectorJobs = new SkiaMaskJobs();
/** What a frame may spend loading on-screen masks at once (`loadNow`). */
const SYNC_MASK_BUDGET_MS = 2;

/** Shared per CanvasKit instance and JS realm. Worker and main each own their
 * native Skia context; neither may pass native pictures across that boundary. */
class SharedMasks {
  disposed = false;
  #isDisposed(): boolean {
    return this.disposed;
  }
  readonly entries = new Map<string, Promise<Entry>>();
  readonly tokens = new Map<string, object>();
  readonly ready = new Map<string, Entry>();
  readonly rebuilding = new Map<string, Promise<void>>();
  readonly owners = new Set<MaskOwner>();
  readonly references = new Map<string, number>();
  readonly idleIcons = new Map<string, number>();
  idleBytes = 0;
  readonly atlasEnabled: boolean;
  /** A retained window picture must not mix atlas generations. */
  atlasRevision = 0;
  readonly atlasVersions = new Map<string, number>();
  #atlasCollector: Map<string, number> | null = null;
  #atlasPageCollector: Set<PictureOwner> | null = null;
  #maskCollector: Set<PictureOwner> | null = null;
  #atlasSnapshotFreeze = 0;
  readonly atlases = new Map<string, MaskAtlas[]>();
  readonly #atlasNotifications = new Set<string>();
  #atlasQuietTimer: ReturnType<typeof setTimeout> | undefined;
  readonly atlasJobs = new Map<string, Promise<void>>();
  readonly atlasFailures = new Set<string>();
  readonly drawMisses: Array<{ source: string; width: number; height: number; dpr: number }> = [];
  /** Masks asked to draw this frame that drew nothing, by why
   *  (`yore.skia.maskMissDebug`): `unset` (no source given to this owner
   *  yet), `loading` (the source's bytes or picture
   *  are not ready yet), `evicted` (ready once, its picture since released
   *  and being restored); `now` counts masks that were loading and were
   *  loaded in the frame instead (`loadNow`). */
  readonly frameMisses = { drawn: 0, unset: 0, loading: 0, evicted: 0, now: 0 };
  /** Milliseconds `loadNow` has spent this frame. */
  syncSpentMs = 0;
  /** What `loadNow` may spend per frame, ms (`withLoadBudget` lends more). */
  syncBudgetMs = SYNC_MASK_BUDGET_MS;
  /** Sources `loadNow` declined (not parsed paths) or could not read: they
   *  load only asynchronously, so a frame never spends its budget on them. */
  readonly notNow = new Set<string>();
  /** Sources `loadNow` tried this frame and could not keep (the picture
   *  budget was full): every other draw of them in the frame skips the
   *  read and the recording. Cleared as each frame begins. */
  readonly missedNow = new Set<string>();
  readonly stats = {
    sourceReads: 0,
    parses: 0,
    vectorBuilds: 0,
    rasterMisses: 0,
    sourceHits: 0,
    drawHits: 0,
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
      atlasEnabled = storageHost().local.get("yore.skia.iconCacheAtlas") !== "0";
    } catch {
      // Unbound or unavailable host storage keeps the default atlas policy.
    }
    this.atlasEnabled = atlasEnabled;
    try {
      if (storageHost().local.get("yore.skia.iconCacheDebug") === "1") {
        vectorJobs.profiling = true;
        (globalThis as { yoreSkiaIconCache?: unknown }).yoreSkiaIconCache = {
          dump: () => {
            const snapshot = {
              ...this.stats,
              queue: vectorJobs.snapshot(),
              sources: this.entries.size,
              ownerCount: this.owners.size,
              activeSources: this.references.size,
              sourceReferences: [...this.references.values()].reduce(
                (total, count) => total + count,
                0,
              ),
              idleSources: this.idleIcons.size,
              idleBytes: this.idleBytes,
              budgetBytes: maskPictures.bytes,
              atlasBudgetBytes: iconAtlasPictures.bytes,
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
            vectorJobs.resetDiagnostics();
            for (const key of Object.keys(this.stats) as (keyof typeof this.stats)[])
              this.stats[key] = 0;
            this.drawMisses.length = 0;
          },
        };
      }
    } catch {
      /* Diagnostic preferences are optional when host storage is unavailable. */
    }
  }
  atlas(source: string, width: number, height: number, dpr: number): MaskAtlas | null {
    const key = `${String(width)}x${String(height)}@${String(dpr)}`;
    const pages = this.atlases.get(key);
    return pages?.find((page) => page.slots.has(source)) ?? null;
  }
  atlasVariant(source: string, width: number, height: number, dpr: number): string {
    return `${source}|${String(width)}x${String(height)}@${String(dpr)}`;
  }
  atlasVersion(variant: string): number {
    return this.atlasVersions.get(variant) ?? 0;
  }
  /** Run `draw`, collecting each atlas variant it draws with the atlas
   *  version as of its first draw: what that draw sampled, a sprite the draw
   *  itself snapshotted included. A version read after the whole draw would
   *  credit an icon drawn from its mask with a snapshot a later icon's draw
   *  took, and a retained picture would then miss that icon changing. */
  collectAtlasVariants<T>(collector: Map<string, number>, draw: () => T): T {
    const previous = this.#atlasCollector;
    this.#atlasCollector = collector;
    try {
      return draw();
    } finally {
      this.#atlasCollector = previous;
    }
  }
  noteAtlasVariant(variant: string): void {
    const collector = this.#atlasCollector;
    if (collector && !collector.has(variant)) collector.set(variant, this.atlasVersion(variant));
  }
  /** Native picture replay bypasses draw(), so retain the pages actually
   * sampled while recording and refresh their LRU position on replay. This
   * is separate from variant tracking, which also includes fallback draws. */
  collectAtlasPages<T>(collector: Set<PictureOwner>, draw: () => T): T {
    const previous = this.#atlasPageCollector;
    this.#atlasPageCollector = collector;
    try {
      return draw();
    } finally {
      this.#atlasPageCollector = previous;
    }
  }
  noteAtlasPage(page: PictureOwner): void {
    this.#atlasPageCollector?.add(page);
  }
  /** The same for the masks themselves (their `maskPictures` entries): a
   *  recorded picture holds each mask image it drew, so replaying it uses
   *  them. Without the touch, a replayed display list leaves its masks the
   *  oldest in the budget; a frame over the limit (ten windows at scale 2)
   *  evicts them, the next re-record finds them missing and restores them,
   *  and each restore invalidates every root (measured natively: every
   *  window re-recorded every few frames). */
  collectMasks<T>(collector: Set<PictureOwner>, draw: () => T): T {
    const previous = this.#maskCollector;
    this.#maskCollector = collector;
    try {
      return draw();
    } finally {
      this.#maskCollector = previous;
    }
  }
  noteMask(entry: PictureOwner): void {
    this.#maskCollector?.add(entry);
  }
  get atlasSnapshotsFrozen(): boolean {
    return this.#atlasSnapshotFreeze > 0;
  }
  /** Draws without changing what a later frame samples: no new atlas
   *  snapshot and no mask loaded in the frame (`loadNow`). For the verify
   *  oracles' scratch paints. */
  withoutAtlasChanges<T>(draw: () => T): T {
    this.#atlasSnapshotFreeze++;
    try {
      return draw();
    } finally {
      this.#atlasSnapshotFreeze--;
    }
  }
  retain(source: string): void {
    this.references.set(source, (this.references.get(source) ?? 0) + 1);
    const idleSize = this.idleIcons.get(source);
    if (idleSize !== undefined) {
      this.idleIcons.delete(source);
      this.idleBytes -= idleSize;
    }
  }
  release(source: string): void {
    const count = this.references.get(source);
    if (count === undefined) return;
    if (count > 1) this.references.set(source, count - 1);
    else {
      this.references.delete(source);
      this.#collect(source);
    }
  }
  #purge(source: string): void {
    const idleSize = this.idleIcons.get(source);
    if (idleSize !== undefined) {
      this.idleIcons.delete(source);
      this.idleBytes -= idleSize;
    }
    const entry = this.ready.get(source);
    if (entry) {
      maskPictures.forget(entry);
      entry.releasePicture();
    }
    this.ready.delete(source);
    this.entries.delete(source);
    this.tokens.delete(source);
  }
  #collect(source: string): void {
    if (this.references.has(source)) return;
    const entry = this.ready.get(source);
    // Still loading: `load` collects it again when it lands.
    if (!entry && this.entries.has(source)) return;
    // A vector mask is a few KiB: it stays while idle (bounded below), so a
    // list scrolled back over it does not read and record it again. Anything
    // else goes as soon as nothing uses it.
    if (entry?.mask?.kind !== "vector") {
      this.#purge(source);
      return;
    }
    if (this.idleIcons.has(source)) return;
    const size = idleMemory(entry);
    this.idleIcons.set(source, size);
    this.idleBytes += size;
    while (this.idleBytes > IDLE_ICON_BYTES) {
      const oldest = this.idleIcons.keys().next().value;
      if (oldest === undefined) break;
      this.#purge(oldest);
    }
  }
  #removePage(key: string, page: MaskAtlas): void {
    const pages = this.atlases.get(key);
    if (!pages) return;
    const index = pages.indexOf(page);
    if (index >= 0) pages.splice(index, 1);
    if (!pages.length) this.atlases.delete(key);
  }
  #page(width: number, height: number, dpr: number): MaskAtlas | null {
    const key = `${String(width)}x${String(height)}@${String(dpr)}`;
    let pages = this.atlases.get(key);
    if (!pages) {
      pages = [];
      this.atlases.set(key, pages);
    }
    let page = pages.find((candidate) => candidate.hasRoom);
    if (!page) {
      page = new MaskAtlas(
        this.kit,
        width,
        height,
        (sources) => {
          this.stats.atlasEvictions++;
          this.atlasRevision++;
          for (const source of sources) {
            const variant = this.atlasVariant(source, width, height, dpr);
            this.atlasVersions.set(variant, this.atlasVersion(variant) + 1);
          }
          this.atlasFailures.clear();
          if (!page) throw new Error("Mask atlas retirement has no page");
          this.#removePage(key, page);
        },
        () => this.atlasRevision++,
        (sources) => {
          for (const source of sources) {
            const variant = this.atlasVariant(source, width, height, dpr);
            this.atlasVersions.set(variant, this.atlasVersion(variant) + 1);
            this.#atlasNotifications.add(variant);
          }
        },
      );
      if (!page.capacity) {
        if (!pages.length) this.atlases.delete(key);
        return null;
      }
      pages.push(page);
    }
    return page;
  }
  #fillAtlas(entry: Entry, width: number, height: number, dpr: number): boolean {
    if (this.atlas(entry.source, width, height, dpr)) return true;
    const page = this.#page(width, height, dpr);
    if (!page) return false;
    this.stats.atlasMisses++;
    const added = timeTurn("mask.atlas.fill", () => page.add(entry));
    if (added) this.#scheduleAtlasSnapshot();
    if (!added && !page.slots.size) {
      iconAtlasPictures.forget(page);
      page.releasePicture();
      this.#removePage(`${String(width)}x${String(height)}@${String(dpr)}`, page);
    }
    return added;
  }
  #scheduleAtlasSnapshot(): void {
    clearTimeout(this.#atlasQuietTimer);
    this.#atlasQuietTimer = setTimeout(() => {
      this.#atlasQuietTimer = undefined;
      if (this.disposed) return;
      if (this.atlasSnapshotsFrozen) {
        this.#scheduleAtlasSnapshot();
        return;
      }
      // Finish every dirty page before notifying owners. A cold grid then
      // changes generations together, rather than re-recording once per page.
      for (const pages of this.atlases.values()) {
        for (const page of pages) {
          const added = page.snapshot();
          if (added.length) this.stats.atlasSnapshots++;
        }
      }
      const variants = new Set(this.#atlasNotifications);
      this.#atlasNotifications.clear();
      if (variants.size)
        for (const owner of this.owners) {
          try {
            owner.atlasReady(variants);
          } catch (error) {
            console.error("[skia-icon-cache] Unable to notify atlas owner", error);
          }
        }
    }, 200);
  }
  requestAtlas(entry: Entry, width: number, height: number, dpr: number): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.atlas(entry.source, width, height, dpr)) return Promise.resolve();
    const jobKey = `${entry.source}|${String(width)}x${String(height)}@${String(dpr)}`;
    if (this.atlasFailures.has(jobKey)) return Promise.resolve();
    const pending = this.atlasJobs.get(jobKey);
    if (pending) return pending;
    const job = vectorJobs
      .enqueue(
        () => {
          return promiseFrom(() => {
            if (this.disposed) return;
            if (!this.#fillAtlas(entry, width, height, dpr)) this.atlasFailures.add(jobKey);
          });
        },
        "atlas",
        true,
      )
      .catch((error: unknown) => {
        console.error("[skia-icon-cache] Unable to fill atlas", error);
      })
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
      this.stats.sourceHits++;
      return hit;
    }
    const token = {};
    this.tokens.set(source, token);
    const stamp = maskMissDebug ? { frame: maskFrame, at: performance.now(), read: 0 } : null;
    if (stamp) maskLatency.started++;
    const task = (async () => {
      // Starting hundreds of asynchronous fetches still has synchronous cost.
      // Share the recording/atlas budget; warm entries above remain immediate.
      const bytes = await vectorJobs.enqueue(
        async () => {
          if (this.#isDisposed() || this.tokens.get(source) !== token) return new Uint8Array();
          this.stats.sourceReads++;
          if (stamp) stamp.read = performance.now();
          return read(source, new AbortController().signal);
        },
        "read",
        false,
        source,
      );
      const entry = this.#entry(source, bytes);
      const parsed = entry.parsed;
      if (this.#isDisposed() || this.tokens.get(source) !== token) return entry;
      // Recording parsed paths is cheap: do it as the bytes arrive, within
      // the budget, so the icon is ready a frame sooner.
      if (parsed)
        await vectorJobs.soon(() => this.realize(entry, svg, rasterizeSvg), "source", source);
      else await this.realize(entry, svg, rasterizeSvg);
      if (this.#isDisposed() || this.tokens.get(source) !== token) {
        maskPictures.forget(entry);
        entry.releasePicture();
        return entry;
      }
      this.ready.set(source, entry);
      this.#collect(source);
      if (stamp) noteMaskLatency(stamp);
      return entry;
    })().catch((error: unknown) => {
      if (this.tokens.get(source) === token) {
        this.entries.delete(source);
        this.tokens.delete(source);
        this.ready.delete(source);
      }
      throw error;
    });
    this.entries.set(source, task);
    return task;
  }
  #entry(source: string, bytes: Uint8Array): Entry {
    const isSvg = isSvgSource(bytes);
    const parsed =
      isSvg && source.includes("img/icons/pixelarticons/")
        ? timeTurn("mask.parse", () => parsePlainSvg(bytes))
        : null;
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
          entry.mask.image.delete();
        } else entry.mask.image.delete();
        entry.mask = null;
        for (const key of this.atlasFailures)
          if (key.startsWith(`${source}|`)) this.atlasFailures.delete(key);
        this.stats.evictions++;
      },
    };
    return entry;
  }
  /** Loads a mask whose bytes the host can read at once, while this frame's
   *  budget for it lasts: a tile drawn before its icon arrived shows the
   *  icon instead of a blank. Only an icon recorded from its parsed paths
   *  qualifies (cheap and synchronous); anything else, and an asset the host
   *  cannot read, keeps loading as usual and is not tried again. A load
   *  already under way is superseded and its result dropped. */
  /** Runs `fn` with `ms` of synchronous loading of its own, outside any
   *  frame's budget: what it spends is not charged to the frame it runs
   *  between (a window held back from its first frame loads its icons so).
   *  What `fn` leaves of it starts queued loads at once, the ones its draws
   *  promoted first: a host with no synchronous read (the browser) would
   *  otherwise start them a frame-paced slice at a time. */
  withLoadBudget<T>(ms: number, fn: () => T): T {
    const spent = this.syncSpentMs;
    const budget = this.syncBudgetMs;
    this.syncSpentMs = 0;
    this.syncBudgetMs = ms;
    try {
      const result = fn();
      vectorJobs.runNow(ms - this.syncSpentMs);
      return result;
    } finally {
      this.syncSpentMs = spent;
      this.syncBudgetMs = budget;
    }
  }
  loadNow(source: string, readNow: (source: string) => Uint8Array): Entry | null {
    return timeTurn("mask.now", () => this.#loadNow(source, readNow));
  }
  #loadNow(source: string, readNow: (source: string) => Uint8Array): Entry | null {
    // A verify oracle's scratch paint (`withoutAtlasChanges`) draws what the
    // frame could draw: loading here would show it icons the frame it checks
    // still had pending, and report that as a missed repaint.
    if (
      this.disposed ||
      this.#atlasSnapshotFreeze > 0 ||
      this.syncSpentMs >= this.syncBudgetMs ||
      this.notNow.has(source) ||
      this.missedNow.has(source)
    )
      return null;
    const start = performance.now();
    try {
      let bytes: Uint8Array;
      try {
        bytes = readNow(source);
      } catch {
        // The asynchronous load reports a missing or unreadable asset once.
        this.notNow.add(source);
        return null;
      }
      const entry = this.#entry(source, bytes);
      this.stats.sourceReads++;
      // Only an icon recorded from its parsed paths qualifies: anything else
      // (and a host with no picture recorder) never will, so it is not
      // tried again.
      if (!entry.parsed || !this.kit.PictureRecorder) {
        this.notNow.add(source);
        return null;
      }
      let recorded: boolean;
      try {
        recorded = this.#recordParsed(entry);
      } catch (error) {
        // A path Skia rejects never records: said once, then left to the
        // asynchronous load, which reports its own failure.
        this.notNow.add(source);
        console.error("[skia-icon-cache] Unable to record mask", error);
        return null;
      }
      if (!recorded) {
        // Not kept this time (the picture budget is full): not asked again
        // in this frame, by this draw or the next one of the same icon.
        this.missedNow.add(source);
        return null;
      }
      this.tokens.set(source, {});
      this.entries.set(source, Promise.resolve(entry));
      this.ready.set(source, entry);
      this.#collect(source);
      return entry;
    } finally {
      this.syncSpentMs += performance.now() - start;
    }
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
      maskPictures.touch(entry);
      return;
    }
    const kit = this.kit;
    if (timeTurn("mask.record.paths", () => this.#recordParsed(entry))) return;
    // Any other SVG the host can parse is recorded the same way, through its
    // own SVG renderer: a picture at the document's natural size that the
    // atlas redraws at each drawn pixel size. A raster at the 300x150 default
    // object size (what a document with only a viewBox reports) cost 360 KB
    // a mask, overflowed the budget with one window of icons and drew a
    // square icon at half its box.
    if (!entry.parsed && svg && kit.PictureRecorder && isSvgSource(entry.bytes)) {
      const recordStarted = performance.now();
      const document = svg(entry.bytes);
      noteTurn("mask.svg.parse.ms", performance.now() - recordStarted);
      try {
        const { width, height } = svgNaturalSize(entry.bytes, document);
        if (
          this.#realizeVector(entry, width, height, (canvas) => {
            document.render(canvas, 0, 0, width, height);
          })
        )
          return;
      } finally {
        document.delete();
        noteTurn("mask.record.svg");
        noteTurn("mask.record.svg.ms", performance.now() - recordStarted);
      }
    }
    this.stats.rasterMisses++;
    let image = timeTurn("mask.decode", () => kit.MakeImageFromEncoded(entry.bytes));
    // A mask keeps the size its own document gives it (`svgNaturalSize`): a
    // host with one draws it itself, however it draws SVG images.
    if (!image && rasterizeSvg && !svg) {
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
        const { width, height } = svgNaturalSize(entry.bytes, document);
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
    if (!maskPictures.reserve(entry, bytes)) {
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
  /** Records an icon from its parsed paths as a vector mask, synchronously.
   *  False when it has none, the host has no picture recorder, or the mask
   *  cannot be kept (the picture budget); throws on a path Skia rejects. */
  #recordParsed(entry: Entry): boolean {
    const kit = this.kit;
    if (!entry.parsed || !kit.PictureRecorder) return false;
    const { width, height, paths } = entry.parsed;
    return this.#realizeVector(entry, width, height, (canvas) => {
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
    });
  }
  /** Record `draw` at `width`x`height` as a vector mask. False when it
   *  cannot be recorded or kept (the caller decodes a raster instead). */
  #realizeVector(
    entry: Entry,
    width: number,
    height: number,
    draw: (canvas: SkiaCanvas) => void,
  ): boolean {
    const kit = this.kit;
    if (!kit.PictureRecorder) return false;
    const started = performance.now();
    const recorder = new kit.PictureRecorder();
    try {
      draw(recorder.beginRecording(kit.LTRBRect(0, 0, width, height)));
      const picture = recorder.finishRecordingAsPicture();
      const surface = kit.MakeSurface(width, height);
      let image: SkiaImage | null = null;
      if (surface) {
        try {
          const canvas = surface.getCanvas();
          if (canvas.drawPicture) {
            canvas.clear(kit.TRANSPARENT);
            canvas.drawPicture(picture);
            image = surface.makeImageSnapshot();
          }
        } finally {
          surface.dispose();
        }
      }
      const bytes = Math.max(1, picture.approximateBytesUsed?.() ?? 4096) + width * height * 8;
      if (image && maskPictures.reserve(entry, bytes)) {
        entry.mask = { kind: "vector", width, height, picture, image };
        this.stats.vectorBuilds++;
        const elapsed = performance.now() - started;
        this.stats.vectorBuildMs += elapsed;
        this.stats.worstVectorBuildMs = Math.max(this.stats.worstVectorBuildMs, elapsed);
        return true;
      }
      picture.delete();
      image?.delete();
      return false;
    } finally {
      recorder.delete();
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.#atlasQuietTimer);
    this.#atlasQuietTimer = undefined;
    caches.delete(this.kit);
    for (const entry of this.ready.values()) {
      maskPictures.forget(entry);
      entry.releasePicture();
    }
    for (const page of [...this.atlases.values()].flat()) {
      iconAtlasPictures.forget(page);
      page.releasePicture();
    }
    this.entries.clear();
    this.tokens.clear();
    this.ready.clear();
    this.references.clear();
    this.idleIcons.clear();
    this.idleBytes = 0;
    this.atlases.clear();
    this.atlasVersions.clear();
    this.atlasFailures.clear();
    this.#atlasNotifications.clear();
  }
}

let maskMissDebug: boolean | null = null;
/** Frames logged so far (`yore.skia.maskMissDebug`): a cold mask's latency is
 *  counted in them. */
let maskFrame = 0;
/** Cold masks since the last logged frame: how many loads began, how many
 *  became ready, how many frames and milliseconds after their load began,
 *  and how long the read job waited in the queue before it started. */
const maskLatency = { started: 0, ready: 0, frames: 0, maxFrames: 0, ms: 0, maxMs: 0, queueMs: 0 };
function noteMaskLatency(stamp: { frame: number; at: number; read: number }): void {
  const frames = maskFrame - stamp.frame;
  const ms = performance.now() - stamp.at;
  maskLatency.ready++;
  maskLatency.frames += frames;
  maskLatency.maxFrames = Math.max(maskLatency.maxFrames, frames);
  maskLatency.ms += ms;
  maskLatency.maxMs = Math.max(maskLatency.maxMs, ms);
  maskLatency.queueMs += stamp.read ? stamp.read - stamp.at : 0;
}
/** Begins a window's frame: restores `loadNow`'s budget and, with
 *  `yore.skia.maskMissDebug` = "1", logs the previous frame's masks that drew
 *  nothing (`[skia-mask-miss]`) and cold-mask latency (`[skia-mask-ready]`),
 *  then resets the counts. The renderer calls it as each frame begins. */
export function beginMaskFrame(kit: SkiaApi): void {
  const cache = caches.get(kit);
  if (cache) {
    cache.syncSpentMs = 0;
    cache.missedNow.clear();
  }
  if (maskMissDebug === null) {
    try {
      maskMissDebug = storageHost().local.get("yore.skia.maskMissDebug") === "1";
    } catch {
      return;
    }
  }
  countImageDraws(maskMissDebug);
  if (!maskMissDebug) return;
  maskFrame++;
  const work = vectorJobs.takeWork();
  if (maskLatency.ready || maskLatency.started || work.jobs) {
    const n = Math.max(1, maskLatency.ready);
    console.log(
      `[skia-mask-ready] started=${String(maskLatency.started)} n=${String(maskLatency.ready)} frames=${(maskLatency.frames / n).toFixed(1)} maxFrames=${String(maskLatency.maxFrames)} ms=${(maskLatency.ms / n).toFixed(1)} maxMs=${maskLatency.maxMs.toFixed(1)} queueMs=${(maskLatency.queueMs / n).toFixed(1)} queued=${String(vectorJobs.queued)} slices=${String(work.slices)} jobs=${String(work.jobs)} sliceMs=${work.ms.toFixed(2)}`,
    );
    maskLatency.started = maskLatency.ready = maskLatency.frames = maskLatency.maxFrames = 0;
    maskLatency.ms = maskLatency.maxMs = maskLatency.queueMs = 0;
  }
  const misses = cache?.frameMisses;
  const images = takeImageFrameMisses();
  if (images.drawn + images.pending)
    console.log(
      `[skia-image-miss] drawn=${String(images.drawn)} pending=${String(images.pending)} at=${performance.now().toFixed(0)}`,
    );
  if (!misses || misses.drawn + misses.unset + misses.loading + misses.evicted === 0) return;
  console.log(
    `[skia-mask-miss] drawn=${String(misses.drawn)} unset=${String(misses.unset)} loading=${String(misses.loading)} evicted=${String(misses.evicted)} now=${String(misses.now)}`,
  );
  misses.drawn = misses.unset = misses.loading = misses.evicted = misses.now = 0;
}

export class SkiaMasks<TKey = WidgetId> {
  readonly #sources = new Map<TKey, string>();
  /** Variants drawn as fallback pixels that still need a convergence repaint.
   * One source can be drawn at several sizes (including mirrors) by an owner.
   * Keep all outstanding variants until notification or source release. */
  readonly #pendingAtlas = new Map<TKey, Set<string>>();
  readonly #clipRect = new Float32Array(4);
  #paint: SkiaPaint | null = null;
  #tint: readonly [number, number, number, number] | null = null;
  #revision = 0;
  #disposed = false;
  #isDisposed(): boolean {
    return this.#disposed;
  }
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
    private readonly invalidateAtlas?: () => void,
    /** The host's synchronous read (`UiEnvironmentServices.assets.readNow`). */
    private readonly readNow?: (source: string) => Uint8Array,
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
  /** While collecting (`collectBlankDraws`), the sources of this owner's
   *  masks drawn blank: still loading, or evicted. */
  #blank: Set<string> | null = null;
  /** Starts collecting the masks this owner draws blank, until
   *  `takeBlankDraws` (a paint that checks whether a window is complete). */
  collectBlankDraws(): void {
    this.#blank = new Set();
  }
  takeBlankDraws(): ReadonlySet<string> {
    const blank = this.#blank ?? new Set<string>();
    this.#blank = null;
    return blank;
  }
  /** Removes from `sources` those that draw now, loading them synchronously
   *  within the cache's budget (`loadNow`) when they do not, and those that
   *  never will: no mask of this owner shows them any more (a failed load
   *  lets go of its source). */
  settle(sources: Set<string>): void {
    if (!sources.size) return;
    const cache = this.cache;
    const live = new Set(this.#sources.values());
    for (const source of sources)
      if (
        !live.has(source) ||
        cache.ready.has(source) ||
        (this.readNow !== undefined && cache.loadNow(source, this.readNow) !== null)
      )
        sources.delete(source);
  }
  /** How many of this owner's masks are still loading: their source is set
   *  and its load has not finished. */
  pendingSources(): number {
    const ready = this.cache.ready;
    let pending = 0;
    for (const source of this.#sources.values()) if (!ready.has(source)) pending++;
    return pending;
  }
  get cache(): SharedMasks {
    let cache = caches.get(this.kit);
    if (!cache) {
      cache = new SharedMasks(this.kit);
      caches.set(this.kit, cache);
    }
    return cache;
  }
  /** Whether `id`'s current mask source is already decoded in the shared cache. */
  isReady(id: TKey): boolean {
    const source = this.#sources.get(id);
    return source !== undefined && this.cache.ready.has(source);
  }
  set(
    id: TKey,
    source: string,
  ): Promise<{ state: "ready" } | { state: "error"; error: unknown } | { state: "cancelled" }> {
    if (this.#disposed) return MASK_CANCELLED_PROMISE;
    const previous = this.#sources.get(id);
    if (previous !== source) {
      this.#pendingAtlas.delete(id);
      if (previous) this.cache.release(previous);
      this.cache.retain(source);
    }
    this.#sources.set(id, source);
    if (this.cache.ready.has(source)) {
      this.cache.stats.sourceHits++;
      this.#revision++;
      return MASK_READY_PROMISE;
    }
    return this.#loadMask(id, source);
  }
  async #loadMask(
    id: TKey,
    source: string,
  ): Promise<{ state: "ready" } | { state: "error"; error: unknown } | { state: "cancelled" }> {
    try {
      await this.cache.load(source, this.read, this.svg, this.rasterizeSvg);
      if (this.#isDisposed() || this.#sources.get(id) !== source) return { state: "cancelled" };
      this.#revision++;
      return { state: "ready" };
    } catch (error) {
      if (!this.#isDisposed() && this.#sources.get(id) === source) {
        this.#sources.delete(id);
        this.#pendingAtlas.delete(id);
        this.cache.release(source);
      }
      return { state: "error", error };
    }
  }
  delete(id: TKey): void {
    const source = this.#sources.get(id);
    if (source !== undefined) {
      this.#sources.delete(id);
      this.#pendingAtlas.delete(id);
      this.cache.release(source);
      this.#revision++;
    }
  }
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#paint?.delete();
    this.#paint = null;
    this.#tint = null;
    const cache = this.cache;
    for (const source of this.#sources.values()) cache.release(source);
    this.#sources.clear();
    this.#pendingAtlas.clear();
    cache.owners.delete(this);
    if (!cache.owners.size) cache.dispose();
  }
  atlasReady(variants: ReadonlySet<string>): void {
    if (this.#disposed) return;
    const ids: [TKey, string][] = [];
    for (const [id, pending] of this.#pendingAtlas) {
      let changed = false;
      for (const variant of pending)
        if (variants.has(variant)) {
          pending.delete(variant);
          changed = true;
        }
      if (!pending.size) this.#pendingAtlas.delete(id);
      if (changed) {
        const source = this.#sources.get(id);
        if (source === undefined) throw new Error("Pending mask atlas notification has no source");
        ids.push([id, source]);
      }
    }
    if (!ids.length) return;
    this.#revision++;
    if (this.invalidateAtlas) {
      this.invalidateAtlas();
      return;
    }
    for (const [id, source] of ids) {
      if (this.#isDisposed()) break;
      if (this.#sources.get(id) === source) this.invalidate(id);
    }
  }
  restored(source: string): void {
    for (const [id, current] of this.#sources)
      if (current === source) {
        this.#revision++;
        this.invalidate(id);
      }
  }
  draw(id: TKey, canvas: SkiaCanvas, rect: Rect, color: RgbColor): void {
    if (this.#disposed || rect.width <= 0 || rect.height <= 0) return;
    this.#clipRect[0] = rect.left;
    this.#clipRect[1] = rect.top;
    this.#clipRect[2] = rect.right;
    this.#clipRect[3] = rect.bottom;
    // Clipped masks cannot contribute pixels or sample an atlas generation.
    // Avoid building offscreen sprites during a full window re-record.
    if (canvas.quickReject(this.#clipRect)) return;
    const source = this.#sources.get(id);
    const cache = this.cache;
    if (!source) {
      cache.frameMisses.unset++;
      return;
    }
    let entry = cache.ready.get(source);
    if (!entry && this.readNow) {
      entry = cache.loadNow(source, this.readNow) ?? undefined;
      if (entry) cache.frameMisses.now++;
    }
    const mask = entry?.mask;
    if (entry && !mask && !cache.rebuilding.has(source)) {
      const task = vectorJobs
        .enqueue(
          async () => {
            if (cache.ready.get(source) === entry)
              await cache.realize(entry, this.svg, this.rasterizeSvg);
          },
          "restore",
          true,
        )
        .then(() => {
          if (cache.ready.get(source) !== entry) {
            maskPictures.forget(entry);
            entry.releasePicture();
            return;
          }
          if (entry.mask) {
            for (const key of cache.atlasFailures)
              if (key.startsWith(`${source}|`)) cache.atlasFailures.delete(key);
            for (const owner of cache.owners) owner.restored(source);
          }
        })
        .catch((error: unknown) => {
          console.error("[skia-icon-cache] Unable to restore mask", error);
        })
        .finally(() => cache.rebuilding.delete(source));
      cache.rebuilding.set(source, task);
    }
    const dimensions = mask ?? entry?.parsed;
    if (!entry || !dimensions) {
      this.#blank?.add(source);
      if (!entry) {
        cache.frameMisses.loading++;
        // Drawn before it loaded: its tile is on screen, so its jobs go
        // ahead of icons only prefetched.
        vectorJobs.promote(source);
      } else cache.frameMisses.evicted++;
      return;
    }
    const started = performance.now();
    if (mask) {
      maskPictures.touch(entry);
      cache.noteMask(entry);
    }
    const scale = Math.min(rect.width / dimensions.width, rect.height / dimensions.height);
    const left = rect.left + (rect.width - dimensions.width * scale) / 2;
    const top = rect.top + (rect.height - dimensions.height * scale) / 2;
    const drawWidth = dimensions.width * scale;
    const drawHeight = dimensions.height * scale;
    const dpr = this.rasterScale();
    const pixelWidth = Math.max(1, Math.round(drawWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(drawHeight * dpr));
    const atlasVariant =
      (!mask || mask.kind === "vector") &&
      cache.atlasEnabled &&
      pixelWidth <= 128 &&
      pixelHeight <= 128
        ? cache.atlasVariant(source, pixelWidth, pixelHeight, dpr)
        : null;
    const paint = (this.#paint ??= new this.kit.Paint());
    const [r, g, b] = color.rgb;
    if (
      !this.#tint ||
      this.#tint[0] !== r ||
      this.#tint[1] !== g ||
      this.#tint[2] !== b ||
      this.#tint[3] !== color.opacity
    ) {
      const filter = this.kit.ColorFilter.MakeBlend(
        this.kit.Color(r, g, b, color.opacity),
        this.kit.BlendMode.SrcIn,
      );
      try {
        // SkPaint retains the filter; recorded draws copy the paint. Keep one
        // paint per owner, with value-based tint tracking for mutable colours.
        paint.setColorFilter(filter);
        this.#tint = [r, g, b, color.opacity];
      } finally {
        filter.delete();
      }
    }
    let painted = false;
    try {
      if (atlasVariant) {
        const atlas = cache.atlas(source, pixelWidth, pixelHeight, dpr);
        if (!atlas && cache.drawMisses.length < 5)
          cache.drawMisses.push({ source, width: pixelWidth, height: pixelHeight, dpr });
        if (atlas) {
          const imageBefore = atlas.image;
          const sprite = atlas.sprite(source, false, cache.atlasSnapshotsFrozen);
          if (sprite) {
            cache.noteAtlasPage(atlas);
            if (atlas.image !== imageBefore) cache.stats.atlasSnapshots++;
            if (canvas.drawAtlas)
              canvas.drawAtlas(
                sprite.image,
                sprite.sourceRect,
                [drawWidth / pixelWidth, 0, left, top],
                paint,
                this.kit.BlendMode.SrcOver,
                null,
                { filter: this.kit.FilterMode.Linear, mipmap: this.kit.MipmapMode.None },
              );
            else
              canvas.drawImageRectOptions(
                sprite.image,
                sprite.sourceRect,
                this.kit.LTRBRect(left, top, left + drawWidth, top + drawHeight),
                this.kit.FilterMode.Linear,
                this.kit.MipmapMode.None,
                paint,
              );
            cache.stats.atlasHits++;
            painted = true;
            return;
          }
        }
        if (mask) {
          const jobKey = `${source}|${String(pixelWidth)}x${String(pixelHeight)}@${String(dpr)}`;
          if (!cache.atlasFailures.has(jobKey))
            void cache.requestAtlas(entry, pixelWidth, pixelHeight, dpr);
        }
      }
      if (!mask) return;
      const target = this.kit.LTRBRect(left, top, left + drawWidth, top + drawHeight);
      if (
        mask.kind === "vector" &&
        canvas.drawPicture &&
        (pixelWidth > mask.width || pixelHeight > mask.height)
      ) {
        // Its image is the artwork's own size, and stretched it blurs: an icon
        // too big for the atlas, or not in it yet, is drawn from the artwork.
        canvas.save();
        try {
          // Bounds the layer; a unit more, so it cuts no antialiased edge.
          canvas.clipRect(
            this.kit.LTRBRect(left - 1, top - 1, left + drawWidth + 1, top + drawHeight + 1),
            this.kit.ClipOp.Intersect,
            false,
          );
          canvas.saveLayer(paint);
          try {
            canvas.translate(left, top);
            canvas.scale(drawWidth / mask.width, drawHeight / mask.height);
            canvas.drawPicture(mask.picture);
          } finally {
            canvas.restore();
          }
        } finally {
          canvas.restore();
        }
      } else
        canvas.drawImageRectOptions(
          mask.image,
          this.kit.LTRBRect(0, 0, mask.width, mask.height),
          target,
          this.kit.FilterMode.Linear,
          this.kit.MipmapMode.None,
          paint,
        );
      if (atlasVariant) {
        let pending = this.#pendingAtlas.get(id);
        if (!pending) this.#pendingAtlas.set(id, (pending = new Set()));
        pending.add(atlasVariant);
      }
      painted = true;
    } finally {
      // After the draw: a sprite it snapshotted is what it sampled.
      if (atlasVariant) cache.noteAtlasVariant(atlasVariant);
      if (!painted) {
        cache.frameMisses.evicted++;
        this.#blank?.add(source);
      } else cache.frameMisses.drawn++;
      if (painted) {
        cache.stats.drawHits++;
        cache.stats.drawCalls++;
        cache.stats.drawMs += performance.now() - started;
      }
    }
  }
}
