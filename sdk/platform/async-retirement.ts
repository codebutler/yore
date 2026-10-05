/** Tracks host resources whose cancellation is immediate but retirement is async. */
export class AsyncRetirement {
  readonly #pending = new Set<Promise<void>>();
  readonly #failures: unknown[] = [];

  own(retirement: Promise<void>): void {
    this.#pending.add(retirement);
    void retirement.then(
      () => this.#pending.delete(retirement),
      (error) => {
        this.#pending.delete(retirement);
        this.#failures.push(error);
      },
    );
  }

  async settled(): Promise<void> {
    while (this.#pending.size) await Promise.allSettled(this.#pending);
    if (this.#failures.length === 1) throw this.#failures[0];
    if (this.#failures.length)
      throw new AggregateError(this.#failures, "Asynchronous resource retirement failed");
  }
}
