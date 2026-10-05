import type { SkiaText } from "./skia-text.ts";
import type { TextRangeState } from "./types.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;
type Block = {
  from: number;
  to: number;
  top: number;
  height: number;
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

/** Retains exact shaped metrics, splitting only at logical paragraph boundaries.
 * An ordinary edit rebuilds its block; unchanged blocks retain their Skia owner.
 * Fixed-strut unwrapped text has exact heights without glyph shaping. That
 * mode materializes blocks only for visible paint or requested geometry. */
export class SkiaEditorParagraphs {
  #blocks: Block[] = [];
  #cache = new Map<string, Shape>();
  #create: ((value: string, ranges: readonly TextRangeState[]) => Shape) | null = null;
  #uniform = false;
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
    // Caller guarantees nowrap, a forced line strut, no enlarged runs and
    // left alignment. The strut is measured by create, not inferred from CSS.
    uniformLines = false,
  ): void {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    const cache = new Map<string, Shape>();
    const created = new Set<Shape>();
    const blocks: Block[] = [];
    let width = 0,
      height = 0,
      from = 0,
      rangeIndex = 0;
    const uniform = split && uniformLines;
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
      strut = uniform ? shapeFor("", []).height : 0;
      if (uniform && (!Number.isFinite(strut) || strut <= 0))
        throw new Error("Fixed editor strut must have a positive measured height");
      while (from <= value.length) {
        let to = split ? from : value.length;
        for (let lines = 0; split && lines < 128; lines++) {
          const newline = value.indexOf("\n", to);
          if (newline < 0) {
            to = value.length;
            break;
          }
          to = newline + 1;
        }
        // The separator belongs to the document offset map, but not either
        // block's shaped text. Each layout supplies its own terminal caret.
        const end = split && (to < value.length || value[to - 1] === "\n") ? to - 1 : to;
        while (rangeIndex < ranges.length && ranges[rangeIndex].end <= from) rangeIndex++;
        const local: TextRangeState[] = [];
        for (let i = rangeIndex; i < ranges.length && ranges[i].start < end; i++) {
          const range = ranges[i];
          local.push({
            ...range,
            start: Math.max(from, range.start) - from,
            end: Math.min(end, range.end) - from,
          });
        }
        const text = value.slice(from, Math.max(from, end));
        const key = JSON.stringify([context, text, local]);
        const shape = uniform ? (cache.get(key) ?? this.#cache.get(key)) : shapeFor(text, local);
        if (shape) cache.set(key, shape);
        const lines = [0];
        if (uniform)
          for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
            lines.push(at + 1);
        const blockHeight = uniform ? lines.length * strut : shape!.height;
        blocks.push({
          from,
          to: Math.max(from, end),
          top: height,
          height: blockHeight,
          key,
          text,
          ranges: local,
          lines,
        });
        width = Math.max(width, shape?.width ?? 0);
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
    this.#create = create;
    this.#uniform = uniform;
    this.#strut = strut;
    this.#cache = cache;
    this.#blocks = blocks;
    this.#length = value.length;
    this.width = width;
    this.height = height;
    retireShapes(obsolete);
  }

  #shape(block: Block): Shape {
    let shape = this.#cache.get(block.key);
    if (!shape) {
      shape = this.#create!(block.text, block.ranges);
      if (this.#uniform && Math.abs(shape.height - block.height) > 0.01) {
        retireShapes(
          [shape],
          [new Error("Shaped editor block violates the measured fixed-strut height")],
        );
      }
      this.#cache.set(block.key, shape);
      this.width = Math.max(this.width, shape.width);
    }
    return shape;
  }

  /** Materialize visible glyphs before consuming the horizontal extent. */
  prepare(top: number, bottom: number): void {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    for (const block of this.#blocks) {
      if (block.top >= bottom) break;
      if (block.top + block.height <= top) continue;
      this.#shape(block);
    }
  }

  #at(offset: number): Block {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#blocks[middle].from <= offset) low = middle + 1;
      else high = middle;
    }
    return this.#blocks[Math.max(0, low - 1)];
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
      if (block.lines[middle] <= local) low = middle + 1;
      else high = middle;
    }
    return { top: block.top + Math.max(0, low - 1) * this.#strut, height: this.#strut };
  }

  caret(offset: number): ReturnType<Shape["caret"]> {
    const block = this.#at(offset);
    const caret = this.#shape(block).caret(Math.max(0, Math.min(block.to, offset) - block.from));
    return { ...caret, top: caret.top + block.top };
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
        if (this.#blocks[middle].top <= y) low = middle + 1;
        else high = middle;
      }
      return low;
    };
    const first = Math.max(0, after(top) - 1);
    const last = after(bottom);
    return { from: this.#blocks[first].from, to: this.#blocks[last]?.from ?? this.#length };
  }

  ranges(start: number, end: number): ReturnType<Shape["ranges"]> {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    const rects: ReturnType<Shape["ranges"]> = [];
    let low = 0,
      high = this.#blocks.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#blocks[middle].from <= start) low = middle + 1;
      else high = middle;
    }
    for (let index = Math.max(0, low - 1); index < this.#blocks.length; index++) {
      const block = this.#blocks[index];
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
      if (this.#blocks[middle].top <= y) low = middle + 1;
      else high = middle;
    }
    const block = this.#blocks[Math.max(0, low - 1)];
    return Math.min(this.#length, block.from + this.#shape(block).hit(x, y - block.top));
  }

  draw(
    canvas: Parameters<Shape["draw"]>[0],
    x: number,
    y: number,
    top = 0,
    bottom = this.height,
  ): void {
    if (!this.#blocks.length) throw new Error("Editing layout is disposed");
    for (const block of this.#blocks) {
      if (block.top >= bottom) break;
      if (block.top + block.height <= top) continue;
      this.#shape(block).draw(canvas, x, y + block.top);
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const shapes = [...this.#cache.values()];
    this.#cache.clear();
    this.#blocks = [];
    this.#create = null;
    retireShapes(shapes);
  }
}
