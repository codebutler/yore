import type { WorkerMessage } from "../../../../gui/internal/app-worker-protocol.ts";

/** Keep a single order when an early slot races the worker's FIFO port. */
export class WorkerMessageOrder {
  #last = 0;
  #port = new Map<number, WorkerMessage>();
  #closed = false;
  #gapTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly accept: (message: WorkerMessage) => void,
    private readonly onUnfilledGap?: (expected: number) => void,
  ) {}

  get nextSeq(): number {
    return this.#last + 1;
  }

  get lastSeq(): number {
    return this.#last;
  }

  port(message: WorkerMessage): boolean {
    if (this.#closed) return false;
    if (message.seq <= this.#last) return false;
    this.#port.set(message.seq, message);
    this.#drain();
    return true;
  }

  early(message: WorkerMessage): boolean {
    if (this.#closed) return false;
    if (message.seq !== this.nextSeq) return false;
    this.#deliver(message);
    this.#drain();
    return true;
  }

  clear(): void {
    this.#closed = true;
    this.#port.clear();
    if (this.#gapTimer) clearTimeout(this.#gapTimer);
    this.#gapTimer = null;
  }

  #deliver(message: WorkerMessage): void {
    this.#last = message.seq;
    this.accept(message);
  }

  #drain(): void {
    while (true) {
      const next = this.#port.get(this.nextSeq);
      if (!next) break;
      this.#port.delete(next.seq);
      this.#deliver(next);
    }
    if (!this.#port.size || !this.onUnfilledGap) {
      if (this.#gapTimer) clearTimeout(this.#gapTimer);
      this.#gapTimer = null;
    } else if (!this.#gapTimer) {
      this.#gapTimer = setTimeout(() => {
        this.#gapTimer = null;
        if (!this.#closed && this.#port.size) this.onUnfilledGap?.(this.nextSeq);
      }, 5000);
    }
  }
}
