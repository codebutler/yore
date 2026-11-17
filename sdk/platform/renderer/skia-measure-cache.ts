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
    readonly allowOversizedText = true,
  ) {}

  peek(text: string, context: string, width: string): T | undefined {
    return this.#texts.get(text)?.get(context)?.get(width)?.value;
  }

  delete(text: string, context: string, width: string): void {
    const contexts = this.#texts.get(text);
    if (!contexts) return;
    const widths = contexts.get(context);
    if (!widths) return;
    const entry = widths.get(width);
    if (!entry) return;
    this.#lru.delete(entry);
    widths.delete(width);
    this.#units -= context.length + width.length;
    if (!widths.size) contexts.delete(context);
    if (!contexts.size) {
      this.#texts.delete(text);
      this.#units -= text.length;
    }
  }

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
    if (!widths) {
      widths = new Map();
      contexts.set(context, widths);
    }
    const old = widths.get(width);
    if (old) this.#lru.delete(old);
    else this.#units += context.length + width.length;
    const entry = { value, text, context, width };
    widths.set(width, entry);
    this.#lru.add(entry);
    while (
      this.#lru.size > this.limit ||
      (this.#units > this.maxUnits && (!this.allowOversizedText || this.#texts.size > 1))
    ) {
      const oldest = this.#lru.values().next().value;
      if (!oldest) throw new Error("Text measure cache has no eviction candidate");
      this.delete(oldest.text, oldest.context, oldest.width);
    }
  }

  clear(): void {
    this.#texts.clear();
    this.#lru.clear();
    this.#units = 0;
  }
}
