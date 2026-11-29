/** Host presentation only: blinking never changes editing state or ownership. */
export class CaretBlink {
  #enabled = false;
  #visible = true;
  #cancel: (() => void) | null = null;
  #generation = 0;
  #disposed = false;
  constructor(
    private readonly invalidate: () => void,
    private readonly schedule: (callback: () => void, delay: number) => () => void = (
      callback,
      delay,
    ) => {
      const timer = setTimeout(callback, delay);
      return () => {
        clearTimeout(timer);
      };
    },
  ) {}
  get visible(): boolean {
    return this.#visible;
  }
  enable(enabled: boolean): void {
    if (this.#disposed || enabled === this.#enabled) return;
    this.#enabled = enabled;
    this.reset();
  }
  reset(): void {
    this.#generation++;
    this.#cancel?.();
    this.#cancel = null;
    this.#visible = true;
    if (this.#enabled && !this.#disposed) this.#arm();
  }
  #arm(): void {
    const generation = this.#generation;
    const canContinue = () => !this.#disposed && this.#enabled && generation === this.#generation;
    this.#cancel = this.schedule(() => {
      if (this.#disposed || !this.#enabled || generation !== this.#generation) return;
      this.#cancel = null;
      this.#visible = !this.#visible;
      this.invalidate();
      if (canContinue()) this.#arm();
    }, 600);
  }
  dispose(): void {
    this.#disposed = true;
    this.#enabled = false;
    this.reset();
  }
}
