/** One total order for port messages and the optional frame mailbox copy. */
export class OrderedWorkerMessages<T extends { readonly seq: number }> {
  #last = 0;
  readonly #future = new Map<number, T>();

  get expected(): number {
    return this.#last + 1;
  }

  deliver(message: T, apply: (message: T) => void): boolean {
    if (message.seq <= this.#last) return false;
    if (message.seq > this.expected) {
      this.#future.set(message.seq, message);
      return false;
    }
    let next: T | undefined = message;
    let error: unknown;
    do {
      this.#future.delete(next.seq);
      this.#last = next.seq;
      try {
        apply(next);
      } catch (caught) {
        error ??= caught;
      } finally {
        // An application handler error must not strand a future port message.
        next = this.#future.get(this.expected);
      }
    } while (next);
    // Propagate the original acquired failure; wrapping would change error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    if (error) throw error;
    return true;
  }

  clear(): void {
    this.#future.clear();
  }
}
