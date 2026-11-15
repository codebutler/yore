import { editorSearchWorkers } from "./editor-worker-factories.ts";
import { hostWorkerEvents } from "../../platform/host-worker-events.ts";
import type { EditorSearchResult } from "./editor-worker-contract.ts";
export type { EditorSearchResult } from "./editor-worker-contract.ts";
import type { EditorSearchQuery } from "./editor-search.ts";
import { rejected } from "../../std/promise.ts";

/** One search owner. Superseding a query terminates even a stuck RegExp engine. */
export class EditorSearchTask {
  #cancel: ((reason: unknown) => void) | null = null;
  #stopped = false;
  readonly #retiring = new Set<Promise<void>>();
  readonly #failures: unknown[] = [];
  #disposal: Promise<void> | null = null;

  constructor(
    readonly timeoutMs = 1000,
    private readonly spawn = () => editorSearchWorkers.create(),
  ) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
      throw new Error("Search timeout must be positive and finite");
  }

  run(document: string, query: EditorSearchQuery): Promise<EditorSearchResult> {
    if (this.#stopped) return Promise.reject(new Error("Editor search task is disposed"));
    this.cancel();
    return new Promise((resolve, _reject) => {
      const worker = this.spawn();
      let removeEvents: (() => void) | null = null;
      let finished = false;
      const finish = (result: EditorSearchResult | null, failure?: unknown) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        removeEvents?.();
        removeEvents = null;
        this.#cancel = null;
        let retirement: Promise<void>;
        try {
          retirement = Promise.resolve(worker.dispose()).then(() => {});
        } catch (error) {
          retirement = rejected(error);
        }
        this.#retiring.add(retirement);
        void retirement.then(
          () => this.#retiring.delete(retirement),
          (error: unknown) => {
            this.#failures.push(error);
            this.#retiring.delete(retirement);
          },
        );
        if (result) resolve(result);
        else resolve(rejected(failure));
      };
      // This bounds a stuck expression without blocking input or accepting
      // partial matches. No timing check inside JS can interrupt RegExp.exec.
      const timer = setTimeout(() => {
        finish({ matches: [], error: "Search timed out" });
      }, this.timeoutMs);
      this.#cancel = (reason) => {
        finish(null, reason);
      };
      try {
        removeEvents = hostWorkerEvents(
          worker,
          (result) => {
            finish(result);
          },
          (error) => {
            finish(null, error);
          },
        );
        worker.worker.postMessage({ document, query });
      } catch (error) {
        finish(null, error);
      }
    });
  }

  cancel(reason: unknown = new DOMException("Search superseded", "AbortError")): void {
    this.#cancel?.(reason);
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#stopped = true;
    this.cancel(new DOMException("Editor search disposed", "AbortError"));
    return (this.#disposal = (async () => {
      await Promise.allSettled(this.#retiring);
      if (this.#failures.length === 1) throw this.#failures[0];
      if (this.#failures.length)
        throw new AggregateError(this.#failures, "Search worker retirement failed");
    })());
  }
}
