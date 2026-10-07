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
 * Explicit BR positions are supplied separately from authored newline text. */
export class RichTextWhitespace {
  readonly text: string;
  readonly #segments: readonly Segment[];
  readonly #terminalBreak: number | null;

  constructor(
    readonly source: string,
    readonly mode: "normal" | "pre-wrap" = "normal",
    hardBreaks: readonly number[] = [],
  ) {
    const segments: Segment[] = [];
    const pieces: string[] = [];
    let length = 0;
    const append = (from: number, to: number, value: string) => {
      segments.push({ from, to, start: length, end: length + value.length });
      pieces.push(value);
      length += value.length;
    };
    let previous = -1;
    for (const at of hardBreaks) {
      if (!Number.isSafeInteger(at) || at <= previous || source[at] !== "\n")
        throw new RangeError("Invalid rich paragraph line break");
      previous = at;
    }
    const line = (start: number, limit: number) => {
      if (mode === "pre-wrap") {
        append(start, limit, source.slice(start, limit));
        return;
      }
      const whitespace = /[\t\n\f\r ]+/g;
      let from = start;
      for (const match of source.slice(start, limit).matchAll(whitespace)) {
        const at = start + match.index;
        if (from < at) append(from, at, source.slice(from, at));
        const end = at + match[0].length;
        append(at, end, at === start || end === limit ? "" : " ");
        from = end;
      }
      if (from < limit) append(from, limit, source.slice(from, limit));
    };
    let start = 0;
    let terminalBreak: number | null = null;
    for (const at of hardBreaks) {
      line(start, at);
      const terminal =
        at === hardBreaks.at(-1) &&
        (mode === "normal"
          ? /^[\t\n\f\r ]*$/.test(source.slice(at + 1))
          : at === source.length - 1);
      append(at, at + 1, terminal ? "" : "\n");
      if (terminal) terminalBreak = at;
      start = at + 1;
    }
    line(start, source.length);
    this.text = pieces.join("");
    this.#segments = segments;
    this.#terminalBreak = terminalBreak;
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
    // Clicking the final painted caret inserts before a placeholder BR. A
    // boundary after it would turn a click beside text into a new visual line.
    if (affinity > 0 && offset === this.text.length && this.#terminalBreak !== null)
      return this.#terminalBreak;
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
