/** Coalesce mutations, but never lose a request that arrives during a load. */
export function createReloadQueue(reload: () => Promise<void>, changed: () => void) {
  let requested = 0;
  let processed = 0;
  let running: Promise<void> | null = null;
  return {
    request(): void {
      requested++;
    },
    flush(): Promise<void> {
      if (running) return running;
      running = (async () => {
        while (processed < requested) {
          const generation = requested;
          await reload();
          processed = generation;
          changed();
        }
      })().finally(() => {
        running = null;
      });
      return running;
    },
  };
}
