import {
  awaitEditingGeometry,
  prefetchEditingGeometry,
  hasDeferredEditingGeometry,
  editingPaintReady,
  EDITOR_LINE_LIMIT,
  type EditingQueryCall,
} from "./skia-editing-proxy.ts";
import { AsyncRetirement } from "../async-retirement.ts";
import type { SkiaText } from "./skia-text.ts";
import type { TextRangeState } from "./types.ts";
import { skiaAt } from "./skia-values.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;
type AsyncShapeFactory = (
  value: string,
  ranges: readonly TextRangeState[],
  signal: AbortSignal,
) => Promise<Shape>;
type RangeFrame = { left: number; top: number; width: number; height: number };
function enclosingFrame(rects: readonly RangeFrame[]): RangeFrame | null {
  if (!rects.length) return null;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.left + rect.width);
    bottom = Math.max(bottom, rect.top + rect.height);
  }
  return { left, top, width: right - left, height: bottom - top };
}
export interface EditorVisualRow {
  readonly from: number;
  readonly to: number;
  /** Unknown until preceding wrapped blocks have measured rows. */
  readonly number: number | null;
  readonly top: number;
  readonly height: number;
  readonly left: number;
  readonly width: number;
  readonly baseline: number;
}
type Block = {
  from: number;
  to: number;
  top: number;
  height: number;
  width: number;
  estimated: boolean;
  key: string;
  text: string;
  ranges: readonly TextRangeState[];
  lines: readonly number[];
};

function retireShapes(shapes: Iterable<Shape>, failures: unknown[] = []): void {
  for (const shape of new Set(shapes)) {
    try {
      shape.dispose();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, "Editor paragraph retirement failed");
}

/** A synchronous geometry request encountered a block requiring background work. */
export class EditorParagraphPending {
  constructor(
    readonly owner: SkiaEditorParagraphs,
    readonly offset: number,
  ) {}
}

/** Retains exact shaped metrics, splitting only at logical paragraph boundaries.
 * An ordinary edit rebuilds its block; unchanged blocks retain their Skia owner.
 * Fixed-strut unwrapped text has exact heights without glyph shaping. That
 * mode materializes blocks only for visible paint or requested geometry.
 * Wrapped mode estimates unmeasured heights and anchors the viewport when
 * real measurements replace those estimates. Glyph geometry is never guessed. */
export class SkiaEditorParagraphs {
  deferMissing = false;
  #blocks: Block[] = [];
  #cache = new Map<string, Shape>();
  #rowMetrics = new Map<string, ReturnType<Shape["getLineMetrics"]>>();
  #rangeMetrics = new Map<string, { full: RangeFrame | null; separator: RangeFrame | null }>();
  readonly #caretMetrics = new Map<
    number,
    { before: ReturnType<Shape["caret"]>; after: ReturnType<Shape["caret"]> }
  >();
  #requestedCarets = new Set<number>();
  #rowCursor = 0;
  #completeRows: readonly EditorVisualRow[] | null = null;
  #create: ((value: string, ranges: readonly TextRangeState[]) => Shape) | null = null;
  #createAsync: AsyncShapeFactory | null = null;
  #generation = new AbortController();
  readonly #superseded = Object.freeze({ paragraphLayout: "superseded" });
  #pending = new Map<string, Promise<Shape | null>>();
  readonly #retirement = new AsyncRetirement();
  #uniform = false;
  #wrapped = false;
  revision = 0;
  get heightEstimated(): boolean {
    return this.#blocks.some((block) => block.estimated);
  }
  #strut = 0;
  #length = 0;
  #disposed = false;
  // Uniform mode expands horizontal extent as real blocks are measured.
  // Vertical extent is exact from the measured strut from the first update.
  width = 0;
  height = 0;

  update(
    value: string,
    ranges: readonly TextRangeState[],
    context: string,
    create: (value: string, ranges: readonly TextRangeState[]) => Shape,
    split = true,
    // Caller guarantees a forced line strut, no enlarged runs and left
    // alignment; true additionally guarantees nowrap. The strut is measured
    // by create, not inferred from CSS.
    uniformLines: boolean | "wrapped" = false,
    createAsync: AsyncShapeFactory | null = null,
  ): void {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    const cache = new Map<string, Shape>();
    const created = new Set<Shape>();
    const blocks: Block[] = [];
    // Measured extents outlive their GPU/native paragraph owner. Evicting a
    // glyph shape must not turn a known wrapped height back into an estimate.
    const metrics = new Map(this.#blocks.map((block) => [block.key, block]));
    let width = 0,
      height = 0,
      from = 0,
      rangeIndex = 0;
    const uniform = split && uniformLines === true;
    const wrapped = (split && uniformLines === "wrapped") || (!!createAsync && !uniform);
    const lazy = uniform || wrapped;
    let strut = 0;
    const shapeFor = (text: string, local: readonly TextRangeState[]) => {
      const key = JSON.stringify([context, text, local]);
      let shape = cache.get(key) ?? this.#cache.get(key);
      if (!shape) {
        shape = create(text, local);
        created.add(shape);
      }
      cache.set(key, shape);
      return shape;
    };
    try {
      strut = lazy ? shapeFor("", []).height : 0;
      if (lazy && (!Number.isFinite(strut) || strut <= 0))
        throw new Error("Fixed editor strut must have a positive measured height");
      while (from <= value.length) {
        let to = split ? from : value.length;
        for (let lines = 0; split && lines < 128; lines++) {
          const newline = value.indexOf("\n", to);
          if (newline < 0) {
            if (lines > 0 && value.length - from >= EDITOR_LINE_LIMIT) break;
            to = value.length;
            break;
          }
          if (lines > 0 && newline + 1 - from >= EDITOR_LINE_LIMIT) break;
          to = newline + 1;
          if (to - from >= EDITOR_LINE_LIMIT) break;
        }
        // The separator belongs to the document offset map, but not either
        // block's shaped text. Each layout supplies its own terminal caret.
        const end = split && (to < value.length || value[to - 1] === "\n") ? to - 1 : to;
        while (
          rangeIndex < ranges.length &&
          skiaAt(ranges, rangeIndex, "Editor format range").end <= from
        )
          rangeIndex++;
        const local: TextRangeState[] = [];
        for (
          let i = rangeIndex;
          i < ranges.length && skiaAt(ranges, i, "Editor format range").start < end;
          i++
        ) {
          const range = skiaAt(ranges, i, "Editor format range");
          local.push({
            ...range,
            start: Math.max(from, range.start) - from,
            end: Math.min(end, range.end) - from,
          });
        }
        const text = value.slice(from, Math.max(from, end));
        const key = JSON.stringify([context, text, local]);
        const shape = lazy ? (cache.get(key) ?? this.#cache.get(key)) : shapeFor(text, local);
        if (shape) cache.set(key, shape);
        const lines = [0];
        if (lazy)
          for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
            lines.push(at + 1);
        const previous = metrics.get(key);
        const measured = shape ?? (previous && !previous.estimated ? previous : undefined);
        const blockHeight = measured?.height ?? lines.length * strut;
        const blockWidth = measured?.width ?? 0;
        blocks.push({
          from,
          to: Math.max(from, end),
          top: height,
          height: blockHeight,
          width: blockWidth,
          estimated: wrapped && !measured,
          key,
          text,
          ranges: local,
          lines,
        });
        width = Math.max(width, blockWidth);
        height += blockHeight;
        if (!split || (to === value.length && value[to - 1] !== "\n")) break;
        from = to;
        if (from === value.length) {
          // Preserve the final empty logical line after a trailing newline.
          const key = JSON.stringify([context, "", []]);
          const last = shapeFor("", []);
          blocks.push({
            from,
            to: from,
            top: height,
            height: last.height,
            width: last.width,
            estimated: false,
            key,
            text: "",
            ranges: [],
            lines: [0],
          });
          width = Math.max(width, last.width);
          height += last.height;
          break;
        }
      }
    } catch (error) {
      retireShapes(created, [error]);
      throw error;
    }
    const retained = new Set(cache.values());
    const obsolete = [...this.#cache.values()].filter((shape) => !retained.has(shape));
    this.#generation.abort(this.#superseded);
    this.#generation = new AbortController();
    this.#pending = new Map();
    this.#createAsync = createAsync;
    this.#caretMetrics.clear();
    this.#requestedCarets.clear();
    this.#create = create;
    this.#uniform = uniform;
    this.#wrapped = wrapped;
    this.revision++;
    this.#strut = strut;
    this.#cache = cache;
    this.#blocks = blocks;
    this.#rowCursor = 0;
    this.#completeRows = null;
    this.#rowMetrics = new Map(
      blocks.flatMap((block) => {
        const rows = this.#rowMetrics.get(block.key);
        return rows ? [[block.key, rows] as const] : [];
      }),
    );
    this.#rangeMetrics = new Map(
      [...this.#rangeMetrics].filter(([key]) => this.#rowMetrics.has(key)),
    );
    this.#length = value.length;
    this.width = width;
    this.height = height;
    retireShapes(obsolete);
    this.#trim();
  }

  /** Bound retained native owners, independently of lightweight block metrics.
   * Sixteen blocks cover up to 2,048 ordinary logical lines. An individual
   * giant paragraph still requires separate segmentation; this is an owner
   * count bound, not a claim about the native allocator's byte footprint. */
  #trim(): void {
    if (!this.#uniform && !this.#wrapped) return;
    const retired: Shape[] = [];
    while (this.#cache.size > 16) {
      const oldest = this.#cache.entries().next().value;
      if (!oldest) throw new Error("Editor paragraph cache has no eviction candidate");
      const [key, shape] = oldest;
      retired.push(shape);
      this.#cache.delete(key);
    }
    retireShapes(retired);
  }

  #shape(block: Block): Shape {
    let shape = this.#cache.get(block.key);
    if (!shape) {
      if (this.deferMissing && this.#createAsync && block.text.length >= 16384)
        // The matching geometry/input catch recognizes this non-Error pending token and retries.
        // oxlint-disable-next-line typescript/only-throw-error
        throw new EditorParagraphPending(this, block.from);
      if (!this.#create) throw new Error("Editor paragraph factory is not initialized");
      shape = this.#create(block.text, block.ranges);
      this.#adopt(block, shape);
    } else {
      // Map insertion order is the access order, including geometry queries.
      this.#cache.delete(block.key);
      this.#cache.set(block.key, shape);
    }
    return shape;
  }

  #adopt(block: Block, shape: Shape): void {
    if (this.#uniform && Math.abs(shape.height - block.height) > 0.01) {
      retireShapes(
        [shape],
        [new Error("Shaped editor block violates the measured fixed-strut height")],
      );
    }
    this.#cache.set(block.key, shape);
    this.width = Math.max(this.width, shape.width);
    for (const candidate of this.#blocks)
      if (candidate.key === block.key) candidate.width = shape.width;
    if (this.#wrapped) {
      let delta = 0;
      for (const candidate of this.#blocks) {
        candidate.top += delta;
        if (candidate.key === block.key) {
          delta += shape.height - candidate.height;
          candidate.height = shape.height;
          candidate.estimated = false;
        }
      }
      this.height += delta;
      if (delta !== 0) {
        this.revision++;
        this.#completeRows = null;
      }
    }
    this.#trim();
  }

  async #shapeAsync(block: Block): Promise<Shape | null> {
    const cached = this.#cache.get(block.key);
    if (cached) return this.#shape(block);
    if (!this.#createAsync) return this.#shape(block);
    const pending = this.#pending;
    const existing = pending.get(block.key);
    if (existing) return existing;
    const generation = this.#generation;
    const create = this.#createAsync;
    const job = (async () => {
      let shape: Shape;
      try {
        shape = await create(block.text, block.ranges, generation.signal);
      } catch (error) {
        if (generation.signal.aborted && error === this.#superseded) return null;
        throw error;
      }
      if (this.#disposed || generation !== this.#generation || generation.signal.aborted) {
        shape.dispose();
        return null;
      }
      // A synchronous geometry request may have materialized this block while
      // its background work ran. Keep the already-published owner exactly once.
      const current = this.#cache.get(block.key);
      if (current) {
        shape.dispose();
        return current;
      }
      this.#adopt(block, shape);
      return shape;
    })();
    pending.set(block.key, job);
    this.#retirement.own(
      job
        .then(() => {})
        .finally(() => {
          pending.delete(block.key);
        }),
    );
    return job;
  }

  #retainCarets(offsets: readonly number[]): void {
    this.#requestedCarets = new Set(offsets);
    for (const offset of this.#caretMetrics.keys())
      if (!this.#requestedCarets.has(offset)) this.#caretMetrics.delete(offset);
  }

  /** Await exact viewport/caret shapes; null means a newer document replaced it.
   * Updates and disposal cancel queued work, but retirement still awaits jobs
   * already admitted by the host. No pending result supplies guessed geometry. */
  async prepareAsync(
    top: number,
    bottom: number,
    offsets: readonly number[] = [],
    shapeOffsets: readonly number[] = [],
    intervals: readonly (readonly [number, number])[] = [],
  ): Promise<number | null> {
    if (this.#disposed || !this.#blocks.length) throw new Error("Editing layout is disposed");
    const generation = this.#generation;
    const isCurrent = () => generation === this.#generation && !generation.signal.aborted;
    this.#retainCarets(offsets);
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= top) low = middle + 1;
      else high = middle;
    }
    const first = Math.max(0, low - 1);
    const anchor = skiaAt(this.#blocks, first, "Editor viewport anchor");
    const localY = top - anchor.top,
      height = bottom - top;
    for (const offset of shapeOffsets) {
      if (!(await this.#shapeAsync(this.#at(offset)))) return null;
      if (!isCurrent()) return null;
    }
    for (const offset of offsets) {
      if (this.#caretMetrics.has(offset)) continue;
      if (!(await this.#shapeAsync(this.#at(offset)))) return null;
      if (!isCurrent()) return null;
      this.prefetch(offsets, intervals);
      await awaitEditingGeometry(() => {
        if (!isCurrent()) return;
        this.caret(offset);
      });
      if (!isCurrent()) return null;
    }
    for (let i = first; i < this.#blocks.length; i++) {
      const block = skiaAt(this.#blocks, i, "Editor paragraph block");
      if (block.top >= anchor.top + localY + height) break;
      if (!(await this.#shapeAsync(block))) return null;
      if (!isCurrent()) return null;
    }
    return anchor.top + localY;
  }

  /** Await after disposal before releasing host text/font resources. */
  settled(): Promise<void> {
    return this.#retirement.settled();
  }

  /** Whether drawing would synchronously shape a large uncached block. */
  requiresAsync(
    top: number,
    bottom: number,
    offsets: readonly number[] = [],
    shapeOffsets: readonly number[] = [],
  ): boolean {
    if (!this.#createAsync) return false;
    const expensive = (block: Block) => block.text.length >= 16384 && !this.#cache.has(block.key);
    if (shapeOffsets.some((offset) => expensive(this.#at(offset)))) return true;
    if (offsets.some((offset) => !this.#caretMetrics.has(offset) && expensive(this.#at(offset))))
      return true;
    return this.#blocks.some(
      (block) => block.top < bottom && block.top + block.height > top && expensive(block),
    );
  }

  prefetch(
    offsets: readonly number[],
    intervals: readonly (readonly [number, number])[] = [],
  ): void {
    for (const block of this.#blocks) {
      const shape = this.#cache.get(block.key);
      if (!shape || !hasDeferredEditingGeometry(shape)) continue;
      const calls: EditingQueryCall[] = [...new Set(offsets.flatMap((at) => [at - 1, at, at + 1]))]
        .filter((offset) => offset >= block.from && offset <= block.to)
        .flatMap((offset) =>
          [-1, 0, 1].map((affinity) => ({
            method: "caret" as const,
            args: [offset - block.from, affinity, 0],
          })),
        );
      for (const [start, end] of intervals) {
        const from = Math.max(start, block.from) - block.from,
          to = Math.min(end, block.to) - block.from;
        if (to > from) calls.push({ method: "ranges", args: [from, to, 0] });
      }
      prefetchEditingGeometry(shape, calls);
    }
  }

  /** Materialize requested carets and the visible viewport, preserving the
   * first visible block and its local y while offscreen estimates change. */
  prepare(top: number, bottom: number, offsets: readonly number[] = []): number {
    if (this.#disposed || !this.#blocks.length) throw new Error("Editing layout is disposed");
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= top) low = middle + 1;
      else high = middle;
    }
    const first = Math.max(0, low - 1);
    const anchor = skiaAt(this.#blocks, first, "Editor viewport anchor");
    const localY = top - anchor.top,
      height = bottom - top;
    this.#retainCarets(offsets);
    for (const offset of offsets) this.caret(offset);
    for (let i = first; i < this.#blocks.length; i++) {
      const block = skiaAt(this.#blocks, i, "Editor paragraph block");
      if (block.top >= anchor.top + localY + height) break;
      this.#shape(block);
    }
    return anchor.top + localY;
  }

  #at(offset: number): Block {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").from <= offset) low = middle + 1;
      else high = middle;
    }
    return skiaAt(this.#blocks, Math.max(0, low - 1), "Editor paragraph block");
  }

  /** Exact vertical row under a fixed strut; never invents glyph x/hit data. */
  row(offset: number): { top: number; height: number } {
    if (!this.#uniform) return this.caret(offset);
    const block = this.#at(offset);
    const local = Math.max(0, Math.min(block.to, offset) - block.from);
    let low = 0,
      high = block.lines.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(block.lines, middle, "Editor paragraph line") <= local) low = middle + 1;
      else high = middle;
    }
    return { top: block.top + Math.max(0, low - 1) * this.#strut, height: this.#strut };
  }

  caret(offset: number, association: -1 | 0 | 1 = 0): ReturnType<Shape["caret"]> {
    const block = this.#at(offset);
    const cached = this.#caretMetrics.get(offset);
    let caret = cached && (association < 0 ? cached.before : cached.after);
    if (!caret) {
      const shape = this.#shape(block);
      const at = Math.max(0, Math.min(block.to, offset) - block.from);
      if (this.#requestedCarets.has(offset)) {
        // Keep both sides before eviction so multi-cursor navigation does not
        // have to re-admit an old paragraph merely to resolve its affinity.
        const metrics = { before: shape.caret(at, -1), after: shape.caret(at, 1) };
        this.#caretMetrics.set(offset, metrics);
        caret = association < 0 ? metrics.before : metrics.after;
      } else caret = shape.caret(at, association);
    }
    return { ...caret, top: caret.top + block.top };
  }

  #measure(block: Block): void {
    if (this.#rowMetrics.has(block.key)) return;
    const shape = this.#shape(block);
    const rows = shape.getLineMetrics();
    const full = enclosingFrame(shape.ranges(0, block.text.length));
    const separator = enclosingFrame(shape.ranges(block.text.length, block.text.length + 1));
    // Publish both caches together; a failed geometry read remains retryable.
    this.#rangeMetrics.set(block.key, { full, separator });
    this.#rowMetrics.set(block.key, rows);
  }

  /** Exact enclosing range bounds after incremental row measurement. Full
   * intermediate blocks use cached bounds; only partial edge blocks can
   * materialize native paragraphs. A pending index never guesses y positions. */
  rangeFrame(start: number, end: number): RangeFrame | null {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > this.#length
    )
      throw new RangeError("Invalid editor geometry interval");
    if (!this.measuredRows) return null;
    if (start === end) return this.caret(start);
    const rects: RangeFrame[] = [];
    for (const block of this.#blocks) {
      if (block.from >= end) break;
      if (block.to < start) continue;
      const add = (rect: RangeFrame | null) => {
        if (rect) rects.push({ ...rect, top: rect.top + block.top });
      };
      const metrics = this.#rangeMetrics.get(block.key);
      if (!metrics) throw new Error("Editor paragraph range metrics are missing");
      if (start <= block.from && end >= block.to) add(metrics.full);
      else if (start < block.to) {
        add(
          enclosingFrame(
            this.#shape(block).ranges(
              Math.max(0, start - block.from),
              Math.min(block.text.length, end - block.from),
            ),
          ),
        );
      }
      if (block.to < this.#length && end > block.to) add(metrics.separator);
    }
    return enclosingFrame(rects);
  }

  /** Next row-index job, without allocating glyph geometry. */
  get nextUnmeasuredOffset(): number | null {
    while (
      this.#rowCursor < this.#blocks.length &&
      this.#rowMetrics.has(skiaAt(this.#blocks, this.#rowCursor, "Editor paragraph block").key)
    )
      this.#rowCursor++;
    return this.#blocks[this.#rowCursor]?.from ?? null;
  }

  /** Measure at most one unknown block's rows, retaining the viewport's
   * block/local-y anchor. This bounds work by blocks, not bytes: a giant
   * individual paragraph still needs separate segmentation. */
  measureRows(top: number): { top: number; complete: boolean } {
    if (this.#disposed || !this.#blocks.length) throw new Error("Editing layout is disposed");
    if (!Number.isFinite(top)) throw new RangeError("Invalid editor viewport top");
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= top) low = middle + 1;
      else high = middle;
    }
    const anchor = skiaAt(this.#blocks, Math.max(0, low - 1), "Editor viewport anchor");
    const localY = top - anchor.top;
    const skipMeasured = () => {
      while (
        this.#rowCursor < this.#blocks.length &&
        this.#rowMetrics.has(skiaAt(this.#blocks, this.#rowCursor, "Editor paragraph block").key)
      )
        this.#rowCursor++;
    };
    skipMeasured();
    if (this.#rowCursor < this.#blocks.length) {
      const block = skiaAt(this.#blocks, this.#rowCursor, "Editor paragraph block");
      this.#measure(block);
      skipMeasured();
    }
    return { top: anchor.top + localY, complete: this.#rowCursor === this.#blocks.length };
  }

  /** Stable, exact full-document table, available only after every block has
   * row metrics. Reading it never materializes a native paragraph. */
  get measuredRows(): readonly EditorVisualRow[] | null {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    if (this.#completeRows) return this.#completeRows;
    while (
      this.#rowCursor < this.#blocks.length &&
      this.#rowMetrics.has(skiaAt(this.#blocks, this.#rowCursor, "Editor paragraph block").key)
    )
      this.#rowCursor++;
    if (this.#rowCursor < this.#blocks.length || !this.#blocks.length) return null;
    return (this.#completeRows = this.visualRows(0, this.#length));
  }

  /** Measured visual rows covering a document interval. Never shape earlier
   * blocks merely to invent a global line number. Their unknown count stays
   * explicit until those rows are measured. Lightweight rows survive eviction. */
  visualRows(start: number, end: number): readonly EditorVisualRow[] {
    if (this.#disposed || !this.#blocks.length) throw new Error("Editing layout is disposed");
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > this.#length
    )
      throw new RangeError("Invalid editor row interval");
    const first = this.#at(start);
    const selected = new Set<Block>();
    let collecting = false;
    for (const block of this.#blocks) {
      if (block === first) collecting = true;
      if (!collecting) continue;
      if (block.from > end || (block.from === end && start !== end && end !== this.#length)) break;
      selected.add(block);
      this.#measure(block);
    }
    // All requested shapes are resolved before reading global positions:
    // measuring a repeated block may also change earlier matching extents.
    const result: EditorVisualRow[] = [];
    let number: number | null = 0;
    for (const block of this.#blocks) {
      const rows = this.#rowMetrics.get(block.key);
      if (selected.has(block)) {
        if (!rows) throw new Error("Editor paragraph row metrics are missing");
        rows.forEach((row, index) => {
          const from = block.from + row.startIndex;
          const to =
            block.from +
            row.endIncludingNewline +
            (index === rows.length - 1 && block.to < this.#length ? 1 : 0);
          if (
            start === end
              ? start < from ||
                (start >= to && from !== to && !(start === to && to === this.#length))
              : to <= start || (from >= end && !(from === to && end === this.#length))
          )
            return;
          result.push({
            from,
            to,
            number: number === null ? null : number + index,
            top: block.top + row.baseline - row.ascent,
            height: row.ascent + row.descent,
            left: row.left,
            width: row.width,
            baseline: block.top + row.baseline,
          });
        });
      }
      if (number !== null) {
        const count = this.#uniform ? block.lines.length : rows?.length;
        number = count === undefined ? null : number + count;
      }
    }
    return result;
  }

  /** Whole intersecting blocks bound geometry work without guessing glyph
   * heights or cutting wrapped lines. Includes each block's separator. */
  viewportRange(top: number, bottom: number): { from: number; to: number } {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    const after = (y: number) => {
      let low = 0,
        high = this.#blocks.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= y) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const first = Math.max(0, after(top) - 1);
    const last = after(bottom);
    return {
      from: skiaAt(this.#blocks, first, "Viewport paragraph block").from,
      to: this.#blocks[last]?.from ?? this.#length,
    };
  }

  ranges(start: number, end: number): ReturnType<Shape["ranges"]> {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    const rects: ReturnType<Shape["ranges"]> = [];
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").from <= start) low = middle + 1;
      else high = middle;
    }
    for (let index = Math.max(0, low - 1); index < this.#blocks.length; index++) {
      const block = skiaAt(this.#blocks, index, "Editor paragraph block");
      if (block.from >= end) break;
      if (block.to < start) continue;
      const from = Math.max(start, block.from) - block.from;
      const to = Math.min(end, block.to) - block.from;
      if (to > from)
        for (const rect of this.#shape(block).ranges(from, to))
          rects.push({ ...rect, top: rect.top + block.top });
    }
    return rects;
  }

  hit(x: number, y: number): number {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= y) low = middle + 1;
      else high = middle;
    }
    const block = skiaAt(this.#blocks, Math.max(0, low - 1), "Editor hit paragraph block");
    // Shaping a repeated block can also measure matching blocks above it.
    // Keep the hit's local position when that moves this block's global top.
    const localY = y - block.top;
    return Math.min(this.#length, block.from + this.#shape(block).hit(x, localY));
  }

  hitRange(x: number, y: number): { start: number; end: number } | null {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    if (!Number.isFinite(x) || !Number.isFinite(y) || !this.measuredRows) return null;
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (skiaAt(this.#blocks, middle, "Editor paragraph block").top <= y) low = middle + 1;
      else high = middle;
    }
    const block = skiaAt(this.#blocks, Math.max(0, low - 1), "Editor hit paragraph block");
    const range = this.#shape(block).hitRange(x, y - block.top);
    return range ? { start: block.from + range.start, end: block.from + range.end } : null;
  }

  draw(
    canvas: Parameters<Shape["draw"]>[0],
    x: number,
    y: number,
    top = 0,
    bottom = this.height,
    cachedOnly = false,
  ): boolean {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    let ready = true;
    for (const block of this.#blocks) {
      if (block.top >= bottom) break;
      if (block.top + block.height <= top) continue;
      const shape = cachedOnly ? this.#cache.get(block.key) : this.#shape(block);
      if (!shape) {
        ready = false;
        continue;
      }
      shape.draw(canvas, x, y + block.top);
      ready = editingPaintReady(shape) && ready;
    }
    return ready;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#generation.abort(this.#superseded);
    this.#createAsync = null;
    const shapes = [...this.#cache.values()];
    this.#cache.clear();
    this.#blocks = [];
    this.#caretMetrics.clear();
    this.#requestedCarets.clear();
    this.#rowMetrics.clear();
    this.#rangeMetrics.clear();
    this.#completeRows = null;
    this.#create = null;
    retireShapes(shapes);
  }
}
