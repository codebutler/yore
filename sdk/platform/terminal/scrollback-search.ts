import { itemAt } from "../../std/array.ts";
// Search rendered cells, never the raw byte stream: erased output and escape
// sequences are not text. Both renderers expose this small buffer contract.
export interface SearchCell {
  getChars(): string;
  getWidth(): number;
}
export interface SearchLine {
  readonly length: number;
  readonly isWrapped: boolean;
  getCell(column: number): SearchCell | undefined;
}
export interface SearchBuffer {
  readonly length: number;
  getLine(row: number): SearchLine | undefined;
}
export interface SearchMatch {
  row: number;
  column: number;
  length: number;
}
export interface SearchResult {
  query: string;
  current: number;
  total: number;
  searching: boolean;
}
const fold = (text: string) => text.normalize("NFC").toLowerCase();

/** Yield between small batches so a full scrollback scan cannot freeze input.
 * Cell positions stay separate from UTF-16 offsets (wide/combining/emoji text). */
export async function findMatches(
  buffer: SearchBuffer,
  cols: number,
  query: string,
  cancelled: () => boolean = () => false,
  pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
): Promise<SearchMatch[]> {
  const needle = fold(query);
  if (!needle) return [];
  const matches: SearchMatch[] = [];
  let text = "";
  let starts: number[] = [];
  let ends: number[] = [];
  const flush = () => {
    text = text.trimEnd();
    let offset = 0;
    while ((offset = text.indexOf(needle, offset)) !== -1) {
      const start = starts[offset];
      const end = ends[offset + needle.length - 1];
      if (start === undefined || end === undefined) continue;
      matches.push({ row: Math.floor(start / cols), column: start % cols, length: end - start });
      offset += needle.length;
    }
    text = "";
    starts = [];
    ends = [];
  };
  let deadline = performance.now() + 8;
  const rows = buffer.length;
  for (let row = 0; row < rows; row++) {
    if (cancelled()) return [];
    const line = buffer.getLine(row);
    if (!line) {
      flush();
      continue;
    }
    if (!line.isWrapped) flush();
    for (let column = 0; column < line.length; column++) {
      const cell = line.getCell(column);
      if (!cell || cell.getWidth() === 0) continue;
      const value = fold(cell.getChars() || " ");
      text += value;
      for (let i = 0; i < value.length; i++) {
        starts.push(row * cols + column);
        ends.push(row * cols + column + cell.getWidth());
      }
    }
    if (performance.now() >= deadline) {
      await pause();
      deadline = performance.now() + 8;
    }
  }
  flush();
  return matches;
}

export class ScrollbackSearch {
  #query = "";
  #matches: SearchMatch[] = [];
  #index = -1;
  #generation = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;
  constructor(
    private readonly host: {
      buffer(): SearchBuffer;
      cols(): number;
      top(): number;
      select(match: SearchMatch): void;
      clear(): void;
      reveal(row: number): void;
      result(result: SearchResult): void;
    },
  ) {}

  search(query: string, direction: -1 | 0 | 1 = 0): void {
    if (this.#disposed) return;
    if (query !== this.#query) {
      this.#query = query;
      this.#matches = [];
      this.#index = -1;
      this.host.clear();
      this.#schedule(true, direction);
    } else if (direction && this.#matches.length) {
      this.#index = (this.#index + direction + this.#matches.length) % this.#matches.length;
      this.#show(true);
    } else if (query) this.#schedule(true, direction);
    else this.#schedule(false, 0);
  }

  invalidate(): void {
    if (this.#query && !this.#disposed) this.#schedule(false, 0);
  }

  #schedule(reveal: boolean, direction: number): void {
    const generation = ++this.#generation;
    clearTimeout(this.#timer);
    if (!this.#query) {
      this.#matches = [];
      this.#index = -1;
      this.host.clear();
      this.#publish(false);
      return;
    }
    this.#publish(true);
    const search = async () => {
      const previous = itemAt(this.#matches, this.#index);
      const matches = await findMatches(
        this.host.buffer(),
        this.host.cols(),
        this.#query,
        () => this.#disposed || generation !== this.#generation,
      );
      if (this.#disposed || generation !== this.#generation) return;
      this.#matches = matches;
      this.#index = previous
        ? matches.findIndex((m) => m.row === previous.row && m.column === previous.column)
        : -1;
      if (this.#index < 0 && matches.length) {
        this.#index =
          direction < 0
            ? matches.length - 1
            : Math.max(
                0,
                matches.findIndex((m) => m.row >= this.host.top()),
              );
      }
      this.#show(reveal);
    };
    this.#timer = setTimeout(() => {
      search().catch((error: unknown) => {
        console.error("[terminal/search] search failed", error);
      });
    }, 80);
  }

  #show(reveal: boolean): void {
    const match = itemAt(this.#matches, this.#index);
    if (match) {
      if (reveal) this.host.reveal(match.row);
      this.host.select(match);
    } else this.host.clear();
    this.#publish(false);
  }

  #publish(searching: boolean): void {
    this.host.result({
      query: this.#query,
      current: this.#index + 1,
      total: this.#matches.length,
      searching,
    });
  }

  dispose(): void {
    this.#disposed = true;
    this.#generation++;
    clearTimeout(this.#timer);
  }
}
