/** Makes a FileWatch: assigned by its static block (the constructor is private). */
export let vfsWatch: (stop: () => void, signal?: AbortSignal) => FileWatch;

/** A watch `Files.watch` started: cancel it to stop hearing changes. */
export class FileWatch {
  #stop: (() => void) | null;

  static {
    vfsWatch = (stop, signal) => new FileWatch(stop, signal);
  }

  private constructor(stop: () => void, signal?: AbortSignal) {
    this.#stop = stop;
    if (signal?.aborted) this.cancel();
    else
      signal?.addEventListener(
        "abort",
        () => {
          this.cancel();
        },
        { once: true },
      );
  }

  /** Whether it still reports changes. */
  get active(): boolean {
    return this.#stop !== null;
  }

  /** Stops it for good. */
  cancel(): void {
    const stop = this.#stop;
    this.#stop = null;
    stop?.();
  }
}

/** A watch's options. */
export interface WatchOptions {
  /** Ends the watch when aborted (a script's run supplies its own). */
  signal?: AbortSignal;
}
