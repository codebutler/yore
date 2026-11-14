import { createModuleWorker, type ModuleWorker } from "../../platform/make-worker.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { EditorSyntaxSnapshot } from "./editor-syntax.ts";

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
  #worker: ModuleWorker | null = null;
  #active: Request | null = null;
  #queued: Request | null = null;
  #sequence = 0;
  #disposed = false;
  #disposal: Promise<void> | null = null;
  readonly #retiring = new Set<Promise<void>>();
  readonly #failures: unknown[] = [];

  constructor(
    private readonly spawn = () =>
      createModuleWorker(new URL("./editor-syntax-worker.ts", import.meta.url)),
  ) {}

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
        worker.onmessage = (
          event: MessageEvent<{ id: number; result?: EditorSyntaxSnapshot; error?: unknown }>,
        ) => {
          if (this.#worker !== worker || event.data.id !== this.#active?.id) return;
          const request = this.#active;
          this.#active = null;
          if (!request.cancelled) {
            if (event.data.error !== undefined) request.reject(event.data.error);
            else if (event.data.result) request.resolve(event.data.result);
            else request.reject(new Error("Syntax worker returned no result"));
          }
          this.#pump();
        };
        worker.onerror = (event) => {
          if (this.#worker === worker) this.#fail(event.error ?? new Error(event.message));
        };
        worker.onmessageerror = () => {
          if (this.#worker === worker)
            this.#fail(new Error("Syntax worker result could not be decoded"));
        };
      }
      const { id, document, language } = this.#active;
      this.#worker.postMessage({ id, document, language });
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
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    let retirement: Promise<void>;
    try {
      retirement = Promise.resolve(worker.terminate()).then(() => {});
    } catch (error) {
      // Preserve the original worker, host callback, or retirement failure identity for its owner.
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors
      retirement = Promise.reject(error);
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
