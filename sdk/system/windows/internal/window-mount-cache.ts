export class WindowMountCacheDisposedError extends Error {
  constructor() {
    super("Window mount cache has been disposed");
    this.name = "WindowMountCacheDisposedError";
  }
}

export class WindowMountCacheStaleError extends Error {
  constructor() {
    super("Window mount cache entry is no longer current");
    this.name = "WindowMountCacheStaleError";
  }
}

interface PendingEntry<T> {
  readonly promise: Promise<T>;
  readonly cancel: (error: Error) => void;
  settled: boolean;
  value?: T;
}

/** Generation-owned async cache. Entry identity, rather than key equality,
 * guards settlement so a cleared/replaced mount cannot overwrite or remove a
 * newer mount for the same application identity. */
export class WindowMountCache<Key, Value> {
  readonly #entries = new Map<Key | symbol, PendingEntry<Value>>();
  readonly #pending = new Set<PendingEntry<Value>>();
  #disposed = false;

  constructor(
    private readonly isLive: (value: Value) => boolean,
    private readonly disposeValue: (value: Value) => void,
    private readonly reportLateError: (error: unknown) => void,
  ) {}

  get disposed(): boolean {
    return this.#disposed;
  }

  get(key: Key): Value | null {
    const entry = this.#entries.get(key);
    if (!entry?.settled) return null;
    if (this.isLive(entry.value as Value)) return entry.value as Value;
    if (this.#entries.get(key) === entry) this.#entries.delete(key);
    return null;
  }

  mount(key: Key, create: () => Promise<Value>): Promise<Value> {
    const existing = this.#entries.get(key);
    if (existing) {
      if (!existing.settled || this.isLive(existing.value as Value)) return existing.promise;
      this.#entries.delete(key);
    }
    return this.#start(key, create, true);
  }

  run(create: () => Promise<Value>): Promise<Value> {
    return this.#start(Symbol("uncached-window-mount"), create, false);
  }

  clear(key: Key): void {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.delete(key);
    if (!entry.settled) entry.cancel(new WindowMountCacheStaleError());
  }

  values(): Value[] {
    const values: Value[] = [];
    for (const entry of this.#entries.values()) {
      if (entry.settled && this.isLive(entry.value as Value)) values.push(entry.value as Value);
    }
    return values;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const entries = [...this.#entries.values()];
    this.#entries.clear();
    const failure = new WindowMountCacheDisposedError();
    const failures: unknown[] = [];
    for (const entry of entries) {
      if (!entry.settled) continue;
      try {
        this.disposeValue(entry.value as Value);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const entry of this.#pending) {
      try {
        entry.cancel(failure);
      } catch (error) {
        failures.push(error);
      }
    }
    this.#pending.clear();
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "Window mount cache disposal failed");
  }

  #start(key: Key | symbol, create: () => Promise<Value>, retain: boolean): Promise<Value> {
    if (this.#disposed) return Promise.reject(new WindowMountCacheDisposedError());

    let resolvePublic!: (value: Value) => void;
    let rejectPublic!: (error: unknown) => void;
    let publicSettled = false;
    let cancel!: (error: Error) => void;
    const promise = new Promise<Value>((resolve, reject) => {
      resolvePublic = resolve;
      rejectPublic = reject;
      cancel = (error) => {
        if (publicSettled) return;
        publicSettled = true;
        reject(error);
      };
    });
    // clear() or dispose() may cancel synchronously before the caller installs
    // its reaction. Observe the public promise immediately while preserving
    // the same rejection for the caller.
    void promise.catch(() => {});

    const created = Promise.resolve().then(create);
    const entry: PendingEntry<Value> = { promise, cancel, settled: false };
    this.#entries.set(key, entry);
    this.#pending.add(entry);

    void created.then(
      (value) => {
        this.#pending.delete(entry);
        if (this.#disposed) {
          const failure = new WindowMountCacheDisposedError();
          try {
            this.disposeValue(value);
          } catch (cleanupError) {
            this.#reportLate(
              new AggregateError([failure, cleanupError], "Disposed window mount cleanup failed"),
            );
          }
          cancel(failure);
          return;
        }
        if (this.#entries.get(key) !== entry) {
          const failure = new WindowMountCacheStaleError();
          try {
            this.disposeValue(value);
          } catch (cleanupError) {
            this.#reportLate(
              new AggregateError([failure, cleanupError], "Stale window mount cleanup failed"),
            );
          }
          cancel(failure);
          return;
        }
        try {
          if (!this.isLive(value)) {
            this.#entries.delete(key);
            if (!publicSettled) {
              publicSettled = true;
              resolvePublic(value);
            }
            return;
          }
          if (retain) {
            entry.value = value;
            entry.settled = true;
          } else this.#entries.delete(key);
          if (!publicSettled) {
            publicSettled = true;
            resolvePublic(value);
          }
        } catch (error) {
          if (this.#entries.get(key) === entry) this.#entries.delete(key);
          let failure: unknown = error;
          try {
            this.disposeValue(value);
          } catch (cleanupError) {
            failure = new AggregateError(
              [error, cleanupError],
              "Window mount settlement and cleanup failed",
            );
          }
          if (!publicSettled) {
            publicSettled = true;
            rejectPublic(failure);
          } else this.#reportLate(failure);
        }
      },
      (error: unknown) => {
        this.#pending.delete(entry);
        if (this.#entries.get(key) === entry) this.#entries.delete(key);
        if (!publicSettled) {
          publicSettled = true;
          rejectPublic(error);
        }
      },
    );
    return promise;
  }

  #reportLate(error: unknown): void {
    try {
      this.reportLateError(error);
    } catch (reportError) {
      console.error("Window mount late-error reporter failed", reportError, "original:", error);
    }
  }
}
