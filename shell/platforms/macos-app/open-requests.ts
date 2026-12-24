// What macOS asks the app to open: a file double-clicked in Finder or
// dropped on its Dock icon, a URL of one of its schemes. They may arrive
// before the app has finished starting (a document double-clicked while the
// app is not running is handed over as it launches), so they wait until the
// session is ready, then open one at a time, in the order they came.
//
// An app that has begun to end takes nothing more: what it has not opened by
// then is never answered for, so whoever asked can start the app anew.

export interface OpenRequest {
  readonly kind: "file" | "url" | "command";
  /** A file's absolute path, the URL, or the command's program. */
  readonly value: string;
  /** A command's arguments, and the folder it was given in. */
  readonly args?: readonly string[];
  readonly cwd?: string;
}

/** What a launch shows: the documents it brought, and nothing more (no empty
 *  Draft beside them); the app as it opens by itself when nothing came with
 *  the launch, or nothing it brought opened. A document the app refuses has a
 *  dialog about it: an empty window would only cover that, so the app ends
 *  once it is answered. */
export async function openLaunch(
  requests: { ready(): number; idle(): Promise<void> },
  app: {
    /** Whether it has a window, needs none, or its session is over. */
    settled(): boolean;
    /** The end of the dialogs about what it refused; null when there is none. */
    refused(): Promise<unknown> | null;
    openByItself(): Promise<void>;
    quit(): Promise<unknown>;
    failed(error: unknown): void;
  },
): Promise<void> {
  if (requests.ready()) {
    await requests.idle();
    if (app.settled()) return;
    if (app.refused()) {
      const end = async () => {
        // More may be refused while a dialog waits.
        for (let seen: Promise<unknown> | null = null; seen !== app.refused(); ) {
          seen = app.refused();
          await seen;
          await requests.idle();
        }
        if (!app.settled()) await app.quit();
      };
      void end().catch((error: unknown) => {
        app.failed(error);
      });
      return;
    }
  }
  await app.openByItself();
}

/** An open that takes longer waits for the user or for something slow: the
 *  app has it by then. */
const SLOW_MS = 5000;

export function createOpenRequests(
  open: {
    file(path: string): Promise<void>;
    url(url: string): Promise<void>;
    command(command: readonly string[], cwd: string | undefined): Promise<void>;
  },
  /** Hears an open that failed; the next still runs. */
  report: (error: unknown, request: OpenRequest) => void,
  /** While the app quits or a window of it is closing, the end of that: the
   *  app may be gone by then. */
  ending: () => Promise<void> | null = () => null,
): {
  /** Settles once the app has taken the request: it opened, or its failure
   *  was reported. Never, when the app ends first. */
  push(request: OpenRequest): Promise<void>;
  /** Settles once it is sure that the app goes on: at once, or when a quit
   *  that runs is cancelled. Never, when the app ends. */
  stays(): Promise<void>;
  /** The session is ready: what waits opens. Answers how many requests
   *  were waiting (a launch from a document hands its documents over
   *  before the session is ready). */
  ready(): number;
  /** Settles once nothing waits to open and no open runs, or the app ended. */
  idle(): Promise<void>;
  /** The session is going (a restart): nothing more opens until the next
   *  is ready, and what waits is kept for it. */
  pause(): void;
  /** The app has ended: nothing opens any more. */
  end(): void;
} {
  const waiting: { readonly request: OpenRequest; readonly taken: () => void }[] = [];
  let isReady = false;
  let hasEnded = false;
  // Read through calls: they change during an await.
  const ready = () => isReady;
  const ended = () => hasEnded;
  /** The drain in progress: the queue opens one request at a time. */
  let running: Promise<void> | null = null;
  /** Whether the app ends, once that is sure. */
  async function ends(): Promise<boolean> {
    while (!ended()) {
      const unsure = ending();
      if (!unsure) return false;
      await unsure;
    }
    return true;
  }
  async function openOne(request: OpenRequest, taken: () => void): Promise<void> {
    const takenIfStays = async () => {
      if (!(await ends())) taken();
    };
    const slow = setTimeout(() => void takenIfStays(), SLOW_MS);
    try {
      if (request.kind === "file") await open.file(request.value);
      else if (request.kind === "url") await open.url(request.value);
      else await open.command([request.value, ...(request.args ?? [])], request.cwd);
    } catch (error) {
      // One the app's end cut short did not fail.
      if (!(await ends())) report(error, request);
    } finally {
      clearTimeout(slow);
    }
    await takenIfStays();
  }
  function drain(): Promise<void> {
    if (running) return running;
    if (!isReady || hasEnded || waiting.length === 0) return Promise.resolve();
    // Each turn awaits, so the drain is held here before it ends.
    running = (async () => {
      try {
        while (!(await ends()) && ready()) {
          const next = waiting.shift();
          if (!next) break;
          await openOne(next.request, next.taken);
        }
      } finally {
        running = null;
      }
    })();
    return running;
  }
  return {
    push(request) {
      return new Promise((taken) => {
        waiting.push({ request, taken });
        void drain();
      });
    },
    stays: () =>
      new Promise((resolve) => {
        void ends().then((isOver) => {
          if (!isOver) resolve();
        });
      }),
    ready() {
      isReady = true;
      const waited = waiting.length;
      void drain();
      return waited;
    },
    async idle() {
      while (running || (ready() && !ended() && waiting.length)) await drain();
    },
    pause() {
      isReady = false;
    },
    end() {
      hasEnded = true;
    },
  };
}
