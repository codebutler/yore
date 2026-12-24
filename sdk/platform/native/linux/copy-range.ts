// `copy_file_range`, on threads of its own: the call comes back only once the
// piece is copied, and a server may take its time, or not answer at all.
import type { CopyRangeHost } from "../../copy-range.ts";
import { workerHost, type OwnedWorker } from "../../worker-host.ts";

export interface CopyRangeRequest {
  readonly from: number;
  readonly to: number;
  readonly at: number;
  readonly length: number;
}

/** How many copies the system makes at a time. (Each has a thread, so that none
 *  waits for a server that another one's piece is at.) */
const THREADS = 4;

interface Thread {
  readonly owned: OwnedWorker;
  /** Whoever waits for its piece; null while it has none. */
  answer: ((copied: number) => void) | null;
}

const isBusy = ({ answer }: Thread) => answer !== null;

export function createCopyRanges(): { readonly host: CopyRangeHost; dispose(): Promise<void> } {
  const threads = new Set<Thread>();
  /** The system does not copy pieces here, or the desktop ends. */
  let isOver = false;
  const settle = (thread: Thread, copied: number) => {
    const { answer } = thread;
    thread.answer = null;
    answer?.(copied);
  };
  const start = (): Thread => {
    const owned = workerHost().createModuleWorker(
      new URL("./copy-range-worker.ts", import.meta.url),
    );
    const thread: Thread = { owned, answer: null };
    threads.add(thread);
    const { signal, worker } = owned;
    signal.addEventListener(
      "abort",
      () => {
        threads.delete(thread);
        settle(thread, 0);
      },
      { once: true },
    );
    worker.onmessage = ({ data }: MessageEvent<number>) => {
      settle(thread, data);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      console.warn("[copy-range] files are copied byte by byte:", event.message);
      isOver = true;
      void owned.dispose();
    };
    return thread;
  };
  return {
    host: {
      copy(from, to, at, length) {
        const free = [...threads].find((thread) => !isBusy(thread));
        if (isOver || (!free && threads.size >= THREADS)) return Promise.resolve(0);
        const thread = free ?? start();
        const request: CopyRangeRequest = { from, to, at, length };
        return new Promise((resolve) => {
          thread.answer = resolve;
          thread.owned.worker.postMessage(request);
        });
      },
    },
    async dispose() {
      isOver = true;
      const [busy, free] = [[...threads].filter(isBusy), [...threads].filter((it) => !isBusy(it))];
      for (const { owned } of busy) owned.abandon();
      await Promise.all(free.map(({ owned }) => owned.dispose()));
    },
  };
}
