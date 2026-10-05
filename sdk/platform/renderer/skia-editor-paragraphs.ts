import type { SkiaText } from "./skia-text.ts";
import type { TextRangeState } from "./types.ts";

type Shape = ReturnType<SkiaText["editingLayout"]>;
type Block = { from: number; to: number; top: number; shape: Shape };

/** Retains exact shaped metrics, splitting only at logical paragraph boundaries.
 * An ordinary edit rebuilds its block; unchanged blocks retain their Skia owner.
 * This bounds reshaping and drawing, not initial document measurement. */
export class SkiaEditorParagraphs {
  #blocks: Block[] = [];
  #cache = new Map<string, Shape>();
  #length = 0;
  #disposed = false;
  width = 0;
  height = 0;

  update(
    value: string,
    ranges: readonly TextRangeState[],
    context: string,
    create: (value: string, ranges: readonly TextRangeState[]) => Shape,
    split = true,
  ): void {
    if (this.#disposed) throw new Error("Editing layout is disposed");
    const cache = new Map<string, Shape>();
    const created = new Set<Shape>();
    const blocks: Block[] = [];
    let width = 0,
      height = 0,
      from = 0,
      rangeIndex = 0;
    try {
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
        let shape = cache.get(key) ?? this.#cache.get(key);
        if (!shape) {
          shape = create(text, local);
          created.add(shape);
        }
        cache.set(key, shape);
        blocks.push({ from, to: Math.max(from, end), top: height, shape });
        width = Math.max(width, shape.width);
        height += shape.height;
        if (!split || (to === value.length && value[to - 1] !== "\n")) break;
        from = to;
        if (from === value.length) {
          // Preserve the final empty logical line after a trailing newline.
          const key = JSON.stringify([context, "", []]);
          let last = cache.get(key) ?? this.#cache.get(key);
          if (!last) {
            last = create("", []);
            created.add(last);
          }
          cache.set(key, last);
          blocks.push({ from, to: from, top: height, shape: last });
          width = Math.max(width, last.width);
          height += last.height;
          break;
        }
      }
    } catch (error) {
      for (const shape of created) shape.dispose();
      throw error;
    }
    const retained = new Set(cache.values());
    for (const shape of new Set(this.#cache.values())) if (!retained.has(shape)) shape.dispose();
    this.#cache = cache;
    this.#blocks = blocks;
    this.#length = value.length;
    this.width = width;
    this.height = height;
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

  caret(offset: number): ReturnType<Shape["caret"]> {
    const block = this.#at(offset);
    const caret = block.shape.caret(Math.max(0, Math.min(block.to, offset) - block.from));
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
        for (const rect of block.shape.ranges(from, to))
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
    return Math.min(this.#length, block.from + block.shape.hit(x, y - block.top));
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
      if (block.top + block.shape.height <= top) continue;
      block.shape.draw(canvas, x, y + block.top);
    }
  }

  dispose(): void {
    this.#disposed = true;
    for (const shape of new Set(this.#cache.values())) shape.dispose();
    this.#cache.clear();
    this.#blocks = [];
  }
}
