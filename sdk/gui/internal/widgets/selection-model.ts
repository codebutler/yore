// Retained SelectionModel widget infrastructure (#950).

import { signal } from "../../../std/signal.ts";

export class SelectionModel<K> {
  readonly #selected = signal<ReadonlySet<K>>(new Set());
  #anchor: K | null = null;

  constructor(readonly mode: "single" | "multiple" = "single") {}

  values(): ReadonlySet<K> {
    return this.#selected.get();
  }

  isSelected(key: K): boolean {
    return this.#selected.get().has(key);
  }

  anchor(): K | null {
    return this.#anchor;
  }

  clear(): void {
    this.#anchor = null;
    this.#selected.set(new Set());
  }

  select(key: K, opts: { toggle?: boolean; additive?: boolean } = {}): void {
    if (this.mode === "single") {
      this.#anchor = key;
      this.#selected.set(opts.toggle && this.isSelected(key) ? new Set() : new Set([key]));
      return;
    }
    const next = opts.additive || opts.toggle ? new Set(this.#selected.get()) : new Set<K>();
    if (opts.toggle && next.has(key)) next.delete(key);
    else next.add(key);
    this.#anchor = key;
    this.#selected.set(next);
  }

  selectRange(keys: readonly K[], to: K, additive = false): void {
    if (this.mode === "single") {
      this.select(to);
      return;
    }
    const from = this.#anchor === null ? -1 : keys.indexOf(this.#anchor);
    const end = keys.indexOf(to);
    if (from < 0 || end < 0) {
      this.select(to, { additive });
      return;
    }
    const next = additive ? new Set(this.#selected.get()) : new Set<K>();
    const low = Math.min(from, end);
    const high = Math.max(from, end);
    for (let index = low; index <= high; index++) next.add(keys[index]);
    this.#selected.set(next);
  }
}
