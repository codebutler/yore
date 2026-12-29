import { TAB_SIZE } from "../../std/tabs.ts";

/** Fixed-height, unwrapped visual lines. Source offsets retain line-ending bytes. */
export class EditorViewportLines {
  #text = "";
  #starts = [0];
  #logical = [1];

  lineCount(text: string): number {
    this.#index(text);
    const count = this.#logical.at(-1);
    if (count === undefined) throw new Error("Editor line index is empty");
    return count;
  }

  lineAt(offset: number): number {
    let low = 0,
      high = this.#starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const start = this.#starts[middle];
      if (start !== undefined && start <= offset) low = middle + 1;
      else high = middle;
    }
    return Math.max(0, low - 1);
  }

  /** Resolve an unmounted row without asking the DOM for its caret geometry. */
  offsetAtColumn(text: string, line: number, column: number, tabSize = TAB_SIZE): number {
    this.#index(text);
    const row = Math.max(0, Math.min(this.#starts.length - 1, line));
    const start = this.#starts[row];
    if (start === undefined) throw new RangeError(`Editor row ${String(row)} is out of range`);
    let end = this.#starts[row + 1] ?? text.length;
    while (end > start && (text[end - 1] === "\r" || text[end - 1] === "\n")) end--;
    let offset = start;
    let visual = 0;
    for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      text.slice(start, end),
    )) {
      const width = part.segment === "\t" ? tabSize - (visual % tabSize) : 1;
      if (Math.abs(visual - column) <= Math.abs(visual + width - column)) return offset;
      visual += width;
      offset = start + part.index + part.segment.length;
    }
    return end;
  }

  columnAt(text: string, offset: number, tabSize = TAB_SIZE): number {
    this.#index(text);
    const start = this.#starts[this.lineAt(offset)];
    if (start === undefined)
      throw new RangeError(`Editor offset ${String(offset)} has no indexed row`);
    let column = 0;
    for (const part of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
      text.slice(start, offset),
    ))
      column += part.segment === "\t" ? tabSize - (column % tabSize) : 1;
    return column;
  }

  range(text: string, top: number, height: number, lineHeight: number) {
    this.#index(text);
    if (!Number.isFinite(lineHeight) || lineHeight <= 0) return null;
    const first = Math.max(
      0,
      Math.min(this.#starts.length - 1, Math.floor((top - 12) / lineHeight) - 20),
    );
    const last = Math.max(
      first + 1,
      Math.min(this.#starts.length, Math.ceil((top + height - 12) / lineHeight) + 20),
    );
    const from = this.#starts[first];
    const logicalFirst = this.#logical[first];
    if (from === undefined || logicalFirst === undefined)
      throw new RangeError(`Editor visible row ${String(first)} is out of range`);
    return {
      first,
      last,
      from,
      to: this.#starts[last] ?? text.length,
      total: this.#starts.length,
      logicalFirst,
    };
  }

  #index(text: string): void {
    if (text !== this.#text) {
      this.#text = text;
      this.#starts = [0];
      this.#logical = [1];
      let logical = 1;
      for (let i = 0; i < text.length; i++) {
        if (text[i] === "\n") logical++;
        if (text[i] === "\n" || (text[i] === "\r" && text[i + 1] !== "\n")) {
          this.#starts.push(i + 1);
          this.#logical.push(logical);
        }
      }
    }
  }
}
