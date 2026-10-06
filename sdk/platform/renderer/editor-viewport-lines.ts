/** Fixed-height, unwrapped line projection. Source offsets retain CRLF bytes. */
export class EditorViewportLines {
  #text = "";
  #starts = [0];
  #supported = true;

  range(text: string, top: number, height: number, lineHeight: number) {
    if (text !== this.#text) {
      this.#text = text;
      this.#starts = [0];
      this.#supported = true;
      for (let i = 0; i < text.length; i++) {
        if (text[i] === "\n") this.#starts.push(i + 1);
        else if (text[i] === "\r" && text[i + 1] !== "\n") this.#supported = false;
      }
    }
    if (!this.#supported || !Number.isFinite(lineHeight) || lineHeight <= 0) return null;
    const first = Math.max(
      0,
      Math.min(this.#starts.length - 1, Math.floor((top - 12) / lineHeight) - 20),
    );
    const last = Math.max(
      first + 1,
      Math.min(this.#starts.length, Math.ceil((top + height - 12) / lineHeight) + 20),
    );
    return { first, last, from: this.#starts[first], to: this.#starts[last] ?? text.length };
  }
}
