import type { UiScheduler } from "../ui-environment.ts";

/** Browser jobs are owned by one environment, including cancellable microtasks. */
export class DomUiScheduler implements UiScheduler {
  #disposed = false;
  readonly #jobs = new Set<() => void>();
  constructor(private readonly view: Window) {}

  now(): number {
    return this.view.performance.now();
  }
  get pending(): number {
    return this.#jobs.size;
  }

  #schedule(start: (run: () => void) => () => void, callback: () => void): () => void {
    if (this.#disposed) throw new Error("UI scheduler is disposed");
    let active = true;
    const cancel = () => {
      if (!active) return;
      active = false;
      this.#jobs.delete(cancel);
      stop();
    };
    const stop = start(() => {
      if (!active) return;
      active = false;
      this.#jobs.delete(cancel);
      callback();
    });
    this.#jobs.add(cancel);
    return cancel;
  }

  microtask(callback: () => void): () => void {
    return this.#schedule((run) => {
      this.view.queueMicrotask(run);
      return () => {};
    }, callback);
  }
  frame(callback: (time: number) => void): () => void {
    let timestamp = 0;
    return this.#schedule(
      (run) => {
        const id = this.view.requestAnimationFrame((time) => {
          timestamp = time;
          run();
        });
        return () => {
          this.view.cancelAnimationFrame(id);
        };
      },
      () => {
        callback(timestamp);
      },
    );
  }
  delay(milliseconds: number, callback: () => void): () => void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) throw new Error("Invalid UI delay");
    return this.#schedule((run) => {
      const id = this.view.setTimeout(run, milliseconds);
      return () => {
        this.view.clearTimeout(id);
      };
    }, callback);
  }
  dispose(): void {
    this.#disposed = true;
    for (const cancel of this.#jobs) cancel();
  }
}
