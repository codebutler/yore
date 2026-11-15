import type { OwnedHostWorker } from "../../platform/host-worker.ts";
import { editorSyntaxWorkers } from "./editor-worker-factories.ts";
import { hostWorkerEvents } from "../../platform/host-worker-events.ts";
import type { EditorSyntaxInput, EditorSyntaxReply } from "./editor-worker-contract.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { EditorSyntaxSnapshot } from "./editor-syntax.ts";
import { rejected } from "../../std/promise.ts";

interface Request {
  readonly id: number;
  readonly document: string;
  readonly language: CodeEditorLanguage;
  readonly resolve: (result: EditorSyntaxSnapshot) => void;
  readonly reject: (error: unknown) => void;
  cancelled: boolean;
}

/** One retained parser worker, at most one running parse and one latest request.
 * Supersession rejects stale consumers immediately without queueing every edit
 * or discarding the parser's incremental tree after every keystroke. */
export class EditorSyntaxTask {
  #worker: OwnedHostWorker<EditorSyntaxInput, EditorSyntaxReply> | null = null;
  #removeEvents: (() => void) | null = null;
  #active: Request | null = null;
  #queued: Request | null = null;
  #sequence = 0;
  #disposed = false;
  #disposal: Promise<void> | null = null;
  readonly #retiring = new Set<Promise<void>>();
  readonly #failures: unknown[] = [];

  constructor(private readonly spawn = () => editorSyntaxWorkers.create()) {}

  run(document: string, language: CodeEditorLanguage): Promise<EditorSyntaxSnapshot> {
    if (this.#disposed) return Promise.reject(new Error("Editor syntax task is disposed"));
    this.cancel(new DOMException("Syntax request superseded", "AbortError"));
    return new Promise((resolve, reject) => {
      this.#queued = {
        id: ++this.#sequence,
        document,
        language,
        resolve,
        reject,
        cancelled: false,
      };
      this.#pump();
    });
  }

  cancel(reason: unknown): void {
    if (this.#active && !this.#active.cancelled) {
      this.#active.cancelled = true;
      this.#active.reject(reason);
    }
    this.#queued?.reject(reason);
    this.#queued = null;
  }

  #pump(): void {
    if (this.#active || !this.#queued || this.#disposed) return;
    this.#active = this.#queued;
    this.#queued = null;
    try {
      if (!this.#worker) {
        const worker = (this.#worker = this.spawn());
        this.#removeEvents = hostWorkerEvents(
          worker,
          (data) => {
            if (this.#worker !== worker || data.id !== this.#active?.id) return;
            const request = this.#active;
            this.#active = null;
            if (!request.cancelled) {
              if (data.error !== undefined) request.reject(data.error);
              else if (data.result) request.resolve(data.result);
              else request.reject(new Error("Syntax worker returned no result"));
            }
            this.#pump();
          },
          (error) => {
            if (this.#worker === worker) this.#fail(error);
          },
        );
      }
      const { id, document, language } = this.#active;
      this.#worker.worker.postMessage({ id, document, language });
    } catch (error) {
      this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    this.cancel(error);
    this.#active = null;
    this.#retire();
  }

  #retire(): void {
    const worker = this.#worker;
    if (!worker) return;
    this.#worker = null;
    this.#removeEvents?.();
    this.#removeEvents = null;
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
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#disposed = true;
    this.cancel(new DOMException("Editor syntax disposed", "AbortError"));
    this.#active = null;
    this.#retire();
    return (this.#disposal = (async () => {
      await Promise.allSettled(this.#retiring);
      if (this.#failures.length === 1) throw this.#failures[0];
      if (this.#failures.length)
        throw new AggregateError(this.#failures, "Syntax worker retirement failed");
    })());
  }
}
