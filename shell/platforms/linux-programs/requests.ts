// What a helper program is asked by the desktop for other programs: each
// request is one dialog, by a name of its own, and can be called off.

export interface Requests {
  /** Runs `work` for request `id`: null when it is called off, before or
   *  meanwhile. */
  run<T>(id: string, work: (signal: AbortSignal) => Promise<T | null>): Promise<T | null>;
  cancel(id: string): void;
  isAsking(): boolean;
  /** Calls everything off. */
  end(): void;
}

export function createRequests(): Requests {
  const open = new Map<string, AbortController>();
  /** Cancelled before they were asked: the two calls may cross. */
  const cancelled = new Set<string>();
  return {
    isAsking: () => open.size > 0,
    end() {
      for (const each of open.values()) each.abort();
      open.clear();
    },
    async run(id, work) {
      if (cancelled.delete(id)) return null;
      const ended = new AbortController();
      open.get(id)?.abort();
      open.set(id, ended);
      // A withdrawn dialog never answers.
      const withdrawn = new Promise<null>((resolve) => {
        ended.signal.addEventListener("abort", () => {
          resolve(null);
        });
      });
      try {
        return await Promise.race([work(ended.signal), withdrawn]);
      } finally {
        if (open.get(id) === ended) open.delete(id);
      }
    },
    cancel(id) {
      const asked = open.get(id);
      if (asked) asked.abort();
      else cancelled.add(id);
    },
  };
}
