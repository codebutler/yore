interface Segment {
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly end: number;
}

/** One normal-white-space paragraph's source/display relation. Source offsets
 * remain UTF-16 document offsets. This is not line wrapping: Skia shapes the
 * projected text, and its geometry is translated through this relation.
 * NBSP and non-ASCII spaces are authored content, never collapsible whitespace.
 * Explicit BR boundaries must be separate paragraph/line inputs. */
export class RichTextWhitespace {
  readonly text: string;
  readonly #segments: readonly Segment[];

  constructor(
    readonly source: string,
    readonly mode: "normal" | "pre-wrap" = "normal",
  ) {
    const segments: Segment[] = [];
    const pieces: string[] = [];
    let length = 0;
    const append = (from: number, to: number, value: string) => {
      segments.push({ from, to, start: length, end: length + value.length });
      pieces.push(value);
      length += value.length;
    };
    if (mode === "pre-wrap") append(0, source.length, source);
    else {
      const whitespace = /[\t\n\f\r ]+/g;
      let from = 0;
      for (const match of source.matchAll(whitespace)) {
        const at = match.index;
        if (from < at) append(from, at, source.slice(from, at));
        const end = at + match[0].length;
        append(at, end, at === 0 || end === source.length ? "" : " ");
        from = end;
      }
      if (from < source.length) append(from, source.length, source.slice(from));
    }
    this.text = pieces.join("");
    this.#segments = segments;
  }

  #check(offset: number, length: number): void {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > length)
      throw new RangeError("Rich paragraph offset is outside its text");
  }

  toDisplay(offset: number, affinity: -1 | 1 = 1): number {
    this.#check(offset, this.source.length);
    let low = 0,
      high = this.#segments.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#segments[middle].to < offset) low = middle + 1;
      else high = middle;
    }
    const segment = this.#segments[low];
    if (!segment) return this.text.length;
    if (offset === segment.from) return segment.start;
    if (offset === segment.to) return segment.end;
    if (segment.to - segment.from === segment.end - segment.start)
      return segment.start + offset - segment.from;
    return affinity < 0 ? segment.start : segment.end;
  }

  /** At a hidden leading/trailing span, affinity selects its earlier/later
   * authored boundary. No source bytes are removed to make geometry agree. */
  toSource(offset: number, affinity: -1 | 1 = 1): number {
    this.#check(offset, this.text.length);
    let low = 0,
      high = this.#segments.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const segment = this.#segments[middle];
      if (affinity < 0 ? segment.end < offset : segment.start <= offset) low = middle + 1;
      else high = middle;
    }
    const segment = this.#segments[affinity < 0 ? low : low - 1];
    if (!segment) return affinity < 0 ? 0 : this.source.length;
    if (segment.start === segment.end) return affinity < 0 ? segment.from : segment.to;
    if (offset === segment.start) return segment.from;
    if (offset === segment.end) return segment.to;
    return segment.from + offset - segment.start;
  }
}
