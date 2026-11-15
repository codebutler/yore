import type { OwnedHostWorker } from "../../platform/host-worker.ts";
import { editorBidiWorkers } from "./editor-worker-factories.ts";
import { hostWorkerEvents } from "../../platform/host-worker-events.ts";
import type { EditorBidiInput } from "./editor-worker-contract.ts";
import { itemAt } from "../../std/array.ts";
import type {
  EditorBidiReply,
  EditorBidiRequest,
  EditorBidiResult,
} from "./editor-bidi-contract.ts";
import { validEditingBidi, type EditingSelection } from "./editing-session-contract.ts";

const selectionShape = (range: unknown): range is EditingSelection =>
  typeof range === "object" &&
  range !== null &&
  "anchor" in range &&
  typeof range.anchor === "number" &&
  "focus" in range &&
  typeof range.focus === "number" &&
  (!("bidi" in range) || validEditingBidi(range.bidi));

const validResult = (result: unknown, request: EditorBidiRequest): result is EditorBidiResult => {
  if (!Array.isArray(result)) return false;
  const ranges: readonly unknown[] = result;
  if (request.runsForLine !== undefined) {
    const line = itemAt(request.lines, request.runsForLine);
    if (!line || request.carets.length || !ranges.length) return false;
    if (!line.text.length && result.length !== 1) return false;
    let end = 0;
    for (const range of ranges) {
      if (
        !selectionShape(range) ||
        !range.bidi ||
        !validEditingBidi(range.bidi) ||
        range.anchor !== end ||
        !Number.isInteger(range.focus) ||
        range.focus < range.anchor ||
        range.focus > line.text.length ||
        (line.text.length > 0 && range.focus === range.anchor)
      )
        return false;
      end = range.focus;
    }
    return end === line.text.length;
  }
  return (
    ranges.length === request.carets.length &&
    Array.from(ranges).every((range, index) => {
      if (range === null) return true;
      const caret = itemAt(request.carets, index);
      const line = caret ? itemAt(request.lines, caret.line) : undefined;
      return (
        selectionShape(range) &&
        !!line &&
        Number.isInteger(range.focus) &&
        range.anchor === range.focus &&
        range.focus >= 0 &&
        range.focus <= line.text.length &&
        validEditingBidi(range.bidi)
      );
    })
  );
};

interface Pending {
  readonly id: number;
  readonly request: EditorBidiRequest;
  readonly resolve: (result: EditorBidiResult) => void;
  readonly reject: (error: unknown) => void;
  cancelled: boolean;
}

/** Owns one running ordering request and only the latest queued replacement.
 * Selection/revision admission remains with the shared editing session. */
export class EditorBidiTask {
  #worker: OwnedHostWorker<EditorBidiInput, EditorBidiReply> | null = null;
  #removeEvents: (() => void) | null = null;
  #active: Pending | null = null;
  #queued: Pending | null = null;
  #sequence = 0;
  #disposed = false;
  #disposal: Promise<void> | null = null;
  #retirement: Promise<void> | null = null;
  readonly #failures: unknown[] = [];

  constructor(private readonly spawn = () => editorBidiWorkers.create()) {}

  run(request: EditorBidiRequest): Promise<EditorBidiResult> {
    if (this.#disposed) return Promise.reject(new Error("Editor bidi task is disposed"));
    if (this.#failures.length) return Promise.reject(this.#failures[0]);
    this.cancel(new DOMException("Bidi request superseded", "AbortError"));
    return new Promise((resolve, reject) => {
      this.#queued = { id: ++this.#sequence, request, resolve, reject, cancelled: false };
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
    if (this.#disposed || this.#active || this.#retirement || !this.#queued) return;
    this.#active = this.#queued;
    this.#queued = null;
    try {
      if (!this.#worker) {
        const worker = (this.#worker = this.spawn());
        this.#removeEvents = hostWorkerEvents(
          worker,
          (data) => {
            if (!data || typeof data !== "object" || typeof data.id !== "number") {
              if (this.#worker === worker)
                this.#fail(new Error("Bidi worker returned an invalid reply"));
              return;
            }
            if (this.#worker !== worker || data.id !== this.#active?.id) return;
            const pending = this.#active;
            this.#active = null;
            if (!pending.cancelled) {
              if (data.ok === false) pending.reject(data.error);
              else if (data.ok === true && validResult(data.result, pending.request))
                pending.resolve(data.result);
              else pending.reject(new Error("Bidi worker returned an invalid result"));
            }
            this.#pump();
          },
          (error) => {
            if (this.#worker === worker) this.#fail(error);
          },
        );
      }
      this.#worker.worker.postMessage({ id: this.#active.id, request: this.#active.request });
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
    let termination: Promise<void>;
    try {
      termination = Promise.resolve(worker.dispose());
    } catch (error) {
      termination = Promise.reject(error);
    }
    this.#retirement = termination.then(
      () => {
        this.#retirement = null;
        this.#pump();
      },
      (error) => {
        this.#retirement = null;
        this.#failures.push(error);
        this.cancel(error);
      },
    );
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#disposed = true;
    this.cancel(new DOMException("Editor bidi task disposed", "AbortError"));
    this.#active = null;
    this.#retire();
    return (this.#disposal = (async () => {
      await this.#retirement;
      if (this.#failures.length) throw this.#failures[0];
    })());
  }
}
