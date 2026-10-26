/** Value-keyed text identity keeps large strings out of composite JSON keys.
 * Text is charged once even when Yoga asks for several widths. One oversized
 * identity may occupy the cache alone, so its completed work remains usable. */
export class SkiaMeasureCache<T> {
  readonly #texts = new Map<
    string,
    Map<string, Map<string, { value: T; text: string; context: string; width: string }>>
  >();
  readonly #lru = new Set<{ value: T; text: string; context: string; width: string }>();
  #units = 0;
  constructor(
    readonly limit = 4096,
    readonly maxUnits = 8_388_608,
  ) {}

  get(text: string, context: string, width: string): T | undefined {
    const entry = this.#texts.get(text)?.get(context)?.get(width);
    if (!entry) return undefined;
    this.#lru.delete(entry);
    this.#lru.add(entry);
    return entry.value;
  }

  set(text: string, context: string, width: string, value: T): void {
    let contexts = this.#texts.get(text);
    if (!contexts) {
      contexts = new Map();
      this.#texts.set(text, contexts);
      this.#units += text.length;
    }
    let widths = contexts.get(context);
    if (!widths) contexts.set(context, (widths = new Map()));
    const old = widths.get(width);
    if (old) this.#lru.delete(old);
    const entry = { value, text, context, width };
    widths.set(width, entry);
    this.#lru.add(entry);
    while (this.#lru.size > this.limit || (this.#units > this.maxUnits && this.#texts.size > 1)) {
      const oldest = this.#lru.values().next().value!;
      this.#lru.delete(oldest);
      const owners = this.#texts.get(oldest.text)!;
      const entries = owners.get(oldest.context)!;
      entries.delete(oldest.width);
      if (!entries.size) owners.delete(oldest.context);
      if (!owners.size) {
        this.#texts.delete(oldest.text);
        this.#units -= oldest.text.length;
      }
    }
  }

  clear(): void {
    this.#texts.clear();
    this.#lru.clear();
    this.#units = 0;
  }
}
