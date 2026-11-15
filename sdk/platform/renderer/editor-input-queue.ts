import { requiredValue as checkedInvariant } from "../required-value.ts";
/** A geometry-dependent attempt must suspend before changing document state. */
export class EditorInputPending {
  constructor(readonly ready: Promise<void>) {}
}

export type EditorInputDispatch<T> =
  | { readonly pending: false; readonly value: T }
  | { readonly pending: true };

/** Orders host input around pending geometry. It owns no document or selection. */
export class EditorInputQueue {
  readonly #waiting: Array<() => unknown> = [];
  readonly #failures: unknown[] = [];
  readonly #results = new Set<(error: unknown) => void>();
  #active: Promise<void> | null = null;
  #executing = false;
  #disposed = false;

  get pending(): boolean {
    return this.#active !== null || this.#waiting.length > 0;
  }

  dispatch<T>(attempt: () => T): EditorInputDispatch<T> {
    if (this.#disposed) throw new Error("Editor input queue is disposed");
    this.#throwFailure();
    if (this.#active || this.#executing) {
      this.#waiting.push(attempt);
      return { pending: true };
    }
    this.#executing = true;
    const hasActive = () => this.#active !== null;
    try {
      return { pending: false, value: attempt() };
    } catch (error) {
      if (!(error instanceof EditorInputPending)) {
        this.#discard(error);
        throw error;
      }
      this.#waiting.unshift(attempt);
      this.#start(error.ready);
      return { pending: true };
    } finally {
      this.#executing = false;
      if (!hasActive() && this.#waiting.length) this.#start(Promise.resolve());
    }
  }

  /** A result follows the same input order as mutations and host effects.
   * In particular, a clipboard promise must not read the pre-navigation caret. */
  result<T>(attempt: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const fail = (error: unknown) => {
        this.#results.delete(fail);
        // Preserve the original native cancellation or operation failure identity for the owner.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
      };
      this.#results.add(fail);
      try {
        this.dispatch(() => {
          const value = attempt();
          this.#results.delete(fail);
          resolve(value);
        });
      } catch (error) {
        fail(error);
      }
    });
  }

  #discard(error: unknown): void {
    this.#waiting.length = 0;
    for (const fail of this.#results) fail(error);
  }

  #start(ready: Promise<void>): void {
    const active = (async () => {
      try {
        await ready;
        while (!this.#disposed && this.#waiting.length) {
          const attempt = checkedInvariant(this.#waiting[0], "required this.#waiting[0]");
          try {
            attempt();
            this.#waiting.shift();
          } catch (error) {
            if (!(error instanceof EditorInputPending)) throw error;
            // A newer document/viewport may require another layout. Keep this
            // action ahead of all subsequent input until its geometry is ready.
            await error.ready;
          }
        }
      } catch (error) {
        this.#failures.push(error);
        this.#discard(error);
      } finally {
        this.#active = null;
      }
    })();
    this.#active = active;
  }

  #throwFailure(): void {
    if (this.#failures.length === 1) throw this.#failures[0];
    if (this.#failures.length > 1)
      throw new AggregateError(this.#failures, "Deferred editor input failed");
  }

  /** Closing the owner cancels undelivered input, but still awaits active work. */
  dispose(): void {
    this.#disposed = true;
    this.#discard(new DOMException("Editor input queue disposed", "AbortError"));
  }

  async settled(): Promise<void> {
    while (this.#active) await this.#active;
    this.#throwFailure();
  }
}
