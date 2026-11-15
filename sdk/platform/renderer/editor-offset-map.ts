/** Monotone UTF-16 offset mapping, compressed into identity and constant runs.
 * Most text advances one source and one display unit together; insertions and
 * hidden text are the exceptions. Keep those exceptions without one allocation
 * per document unit. Values and indices retain ordinary array semantics. */
export class EditorOffsetMap {
  readonly #runs: { start: number; length: number; value: number; step: number }[] = [];
  #length = 0;

  get length(): number {
    return this.#length;
  }

  get runCount(): number {
    return this.#runs.length;
  }

  push(value: number): void {
    const last = this.#runs.at(-1);
    const delta = last ? value - (last.value + (last.length - 1) * last.step) : NaN;
    if (last && (last.length === 1 ? delta === 0 || delta === 1 : delta === last.step)) {
      if (last.length === 1) last.step = delta;
      last.length++;
    } else {
      this.#runs.push({ start: this.#length, length: 1, value, step: 0 });
    }
    this.#length++;
  }

  append(value: number, length: number, step: 0 | 1): void {
    if (length === 0) return;
    if (!Number.isSafeInteger(length) || length < 0)
      throw new RangeError("Invalid offset run length");
    this.push(value);
    if (length === 1) return;
    const last = this.#runs.at(-1);
    if (!last) throw new Error("Offset run was not installed");
    if (last.length === 1 || last.step === step) {
      last.step = step;
      last.length += length - 1;
    } else {
      this.#runs.push({ start: this.#length, length: length - 1, value: value + step, step });
    }
    this.#length += length - 1;
  }

  at(offset: number): number | undefined {
    if (!Number.isInteger(offset) || offset < 0 || offset >= this.#length) return undefined;
    let low = 0,
      high = this.#runs.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const run = this.#runs[middle];
      if (!run) throw new RangeError("Offset map search index is out of range");
      if (run.start <= offset) low = middle + 1;
      else high = middle;
    }
    const run = this.#runs[low - 1];
    if (!run) return undefined;
    return run.value + (offset - run.start) * run.step;
  }

  /** Geometry already admitted to this projection must have a mapped offset. */
  requiredAt(offset: number): number {
    const value = this.at(offset);
    if (value === undefined) throw new RangeError("Offset is outside the editor projection");
    return value;
  }
}
