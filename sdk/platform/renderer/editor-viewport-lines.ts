/** Fixed-height, unwrapped visual lines. Source offsets retain line-ending bytes. */
export class EditorViewportLines {
  #text = "";
  #starts = [0];
  #logical = [1];

  lineCount(text: string): number {
    this.#index(text);
    return this.#logical.at(-1)!;
  }

  lineAt(offset: number): number {
    let low = 0,
      high = this.#starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#starts[middle] <= offset) low = middle + 1;
      else high = middle;
    }
    return Math.max(0, low - 1);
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
    return {
      first,
      last,
      from: this.#starts[first],
      to: this.#starts[last] ?? text.length,
      total: this.#starts.length,
      logicalFirst: this.#logical[first],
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
