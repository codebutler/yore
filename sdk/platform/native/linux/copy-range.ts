// `copy_file_range`, on a thread of its own: the call comes back only once the
// piece is copied, and a server may take its time.
import type { CopyRangeHost } from "../../copy-range.ts";
import { workerHost, type OwnedWorker } from "../../worker-host.ts";

export interface CopyRangeRequest {
  readonly id: number;
  readonly from: number;
  readonly to: number;
  readonly at: number;
  readonly length: number;
}

export interface CopyRangeReply {
  readonly id: number;
  /** How much was copied, or the name of the error. */
  readonly result: number | string;
}

/** What a copy hears that is to do without: it goes on byte by byte, from
 *  where the piece began. */
const NONE = "ENOSYS";

export function createCopyRanges(): { readonly host: CopyRangeHost; dispose(): Promise<void> } {
  let owned: OwnedWorker | null = null;
  let last = 0;
  let isOver = false;
  const waiting = new Map<number, (result: number | string) => void>();
  const giveUp = () => {
    isOver = true;
    for (const answer of waiting.values()) answer(NONE);
    waiting.clear();
  };
  const start = (): OwnedWorker => {
    const made = workerHost().createModuleWorker(
      new URL("./copy-range-worker.ts", import.meta.url),
    );
    made.signal.addEventListener("abort", giveUp, { once: true });
    made.worker.onmessage = ({ data }: MessageEvent<CopyRangeReply>) => {
      waiting.get(data.id)?.(data.result);
      waiting.delete(data.id);
    };
    made.worker.onerror = (event) => {
      event.preventDefault();
      console.warn("[copy-range] files are copied byte by byte:", event.message);
      giveUp();
      void made.dispose();
    };
    return made;
  };
  return {
    host: {
      copy(from, to, at, length) {
        if (isOver) return Promise.resolve(NONE);
        const { worker } = (owned ??= start());
        const request: CopyRangeRequest = { id: ++last, from, to, at, length };
        return new Promise((resolve) => {
          waiting.set(request.id, resolve);
          worker.postMessage(request);
        });
      },
    },
    async dispose() {
      giveUp();
      await owned?.dispose();
    },
  };
}
