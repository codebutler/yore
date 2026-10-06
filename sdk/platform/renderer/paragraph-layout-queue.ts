/** Admits layout factories before they allocate native builders or job handles. */
export class ParagraphLayoutQueue {
  readonly #waiting: Array<() => void> = [];
  #active = 0;
  #draining = false;

  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("Paragraph layout concurrency must be a positive integer");
  }

  run<T>(operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const abort = () => {
        const index = this.#waiting.indexOf(start);
        if (index < 0) return;
        this.#waiting.splice(index, 1);
        signal?.removeEventListener("abort", abort);
        reject(signal?.reason);
      };
      const start = () => {
        signal?.removeEventListener("abort", abort);
        this.#active++;
        // Active operations own cancellation and must retire their native job
        // before settling. Aborting cannot release their slot prematurely.
        void (async () => {
          try {
            resolve(await operation());
          } catch (error) {
            reject(error);
          } finally {
            this.#active--;
            this.#drain();
          }
        })();
      };
      signal?.addEventListener("abort", abort, { once: true });
      this.#waiting.push(start);
      this.#drain();
    });
  }

  #drain(): void {
    if (this.#draining) return;
    this.#draining = true;
    try {
      while (this.#active < this.limit && this.#waiting.length) this.#waiting.shift()!();
    } finally {
      this.#draining = false;
    }
  }
}
