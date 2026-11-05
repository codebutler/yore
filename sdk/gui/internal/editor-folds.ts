import type { CodeEditorFoldRange } from "../../platform/renderer/code-editor-contract.ts";

export interface EditorFold {
  readonly from: number;
  readonly to: number;
  readonly collapsed: boolean;
}

/** Fold offsets belong to the shared document, never the rendered placeholder. */
export class EditorFolds {
  #source: readonly CodeEditorFoldRange[] | null | undefined;
  #ranges: EditorFold[] = [];
  get ranges(): readonly EditorFold[] {
    return this.#ranges;
  }
  get hidden(): readonly EditorFold[] {
    const result: EditorFold[] = [];
    for (const range of this.#ranges
      .filter((r) => r.collapsed)
      .sort((a, b) => a.from - b.from || b.to - a.to)) {
      if (!result.some((r) => r.to >= range.to)) result.push(range);
    }
    return result;
  }
  update(document: string, source: readonly CodeEditorFoldRange[] | null | undefined): void {
    if (source === this.#source) return;
    this.#source = source;
    const lines = document.split("\n");
    const starts: number[] = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 1;
    }
    const ends = new Map<number, number>();
    for (const range of source ?? []) {
      const from = Math.floor(range.from),
        to = Math.min(lines.length, Math.floor(range.to));
      if (from >= 1 && from < to) ends.set(from, Math.max(ends.get(from) ?? 0, to));
    }
    this.#ranges = [...ends]
      .map(([first, last]) => {
        const firstStart = starts[first - 1];
        const firstLine = lines[first - 1];
        const lastStart = starts[last - 1];
        const lastLine = lines[last - 1];
        if (
          firstStart === undefined ||
          firstLine === undefined ||
          lastStart === undefined ||
          lastLine === undefined
        )
          return null;
        const from = firstStart + firstLine.length;
        const end = lastLine.trimEnd();
        const closing = /[}\])]$/.test(end) && end.trim().length === 1;
        const to = lastStart + (closing ? end.length - 1 : lastLine.length);
        return {
          from,
          to,
          collapsed: this.#ranges.some((r) => r.from === from && r.to === to && r.collapsed),
        };
      })
      .filter((range): range is EditorFold => range !== null)
      .filter((r) => r.to > r.from);
  }
  map(map: (offset: number) => number): void {
    this.#ranges = this.#ranges
      .map((r) => ({ ...r, from: map(r.from), to: map(r.to) }))
      .filter((r) => r.to > r.from);
  }
  toggle(from: number): void {
    this.#ranges = this.#ranges.map((r) =>
      r.from === from ? { ...r, collapsed: !r.collapsed } : r,
    );
  }
  all(collapse: boolean): void {
    this.#ranges = this.#ranges.map((r, _, ranges) => ({
      ...r,
      collapsed:
        collapse &&
        !ranges.some((inner) => inner !== r && inner.from >= r.from && inner.to <= r.to),
    }));
  }
  reveal(offsets: readonly number[]): void {
    this.#ranges = this.#ranges.map((r) =>
      r.collapsed && offsets.some((at) => at > r.from && at < r.to)
        ? { ...r, collapsed: false }
        : r,
    );
  }
}
