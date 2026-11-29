// What macOS asks the app to open: a file double-clicked in Finder or
// dropped on its Dock icon, a URL of one of its schemes. They may arrive
// before the app has finished starting (a document double-clicked while the
// app is not running is handed over as it launches), so they wait until the
// session is ready, then open one at a time, in the order they came.

export interface OpenRequest {
  readonly kind: "file" | "url";
  /** A file's absolute path, or the URL. */
  readonly value: string;
}

export function createOpenRequests(
  open: { file(path: string): Promise<void>; url(url: string): Promise<void> },
  /** Hears an open that failed; the next still runs. */
  report: (error: unknown, request: OpenRequest) => void,
): {
  push(request: OpenRequest): void;
  /** The session is ready: what waits opens. Answers how many requests
   *  were waiting (a launch from a document hands its documents over
   *  before the session is ready). */
  ready(): number;
  /** Settles once nothing waits to open and no open runs. */
  idle(): Promise<void>;
  /** The session is going (a restart): nothing more opens until the next
   *  is ready, and what waits is kept for it. */
  pause(): void;
} {
  const waiting: OpenRequest[] = [];
  let isReady = false;
  // Read through a call: a pause() during an open changes it.
  const ready = () => isReady;
  /** The drain in progress: the queue opens one request at a time. */
  let running: Promise<void> | null = null;
  function drain(): Promise<void> {
    if (running) return running;
    if (!isReady || waiting.length === 0) return Promise.resolve();
    // Each turn awaits an open, so the drain is held here before it ends.
    running = (async () => {
      try {
        while (ready()) {
          const request = waiting.shift();
          if (!request) break;
          try {
            await (request.kind === "file" ? open.file(request.value) : open.url(request.value));
          } catch (error) {
            report(error, request);
          }
        }
      } finally {
        running = null;
      }
    })();
    return running;
  }
  return {
    push(request) {
      waiting.push(request);
      if (isReady) void drain();
    },
    ready() {
      isReady = true;
      const waited = waiting.length;
      void drain();
      return waited;
    },
    async idle() {
      while (running || (isReady && waiting.length)) await drain();
    },
    pause() {
      isReady = false;
    },
  };
}
