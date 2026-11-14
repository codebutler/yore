import { promiseFrom } from "../../../std/promise.ts";
import { assertRichWorkerSnapshot, workerRecord } from "./worker-snapshot.ts";
import { createModuleWorker, type ModuleWorker } from "../../../platform/make-worker.ts";
import {
  beginEditingProtocol,
  createEditingSessionId,
  createMountedLifetime,
} from "../editing-session-contract.ts";
import type {
  RichEditingInput,
  RichEditingRequest,
} from "../../../platform/renderer/rich-editing-contract.ts";
import type { RichWorkerRequest, RichWorkerSnapshot } from "./worker-contract.ts";
import type { RichEditingTrace } from "../../../platform/renderer/rich-editing-host.ts";

interface Pending {
  readonly resolve: (snapshot: RichWorkerSnapshot) => void;
  readonly reject: (error: unknown) => void;
  readonly reply: Int32Array<SharedArrayBuffer>;
  policyFailed: boolean;
  policyError?: unknown;
}

/** One worker owns one rich document/history. Callback policy stays at its
 * original owner; only the worker waits for the synchronous policy decision.
 * A failed worker never respawns with silently discarded document state. */
export class RichEditingWorker {
  readonly session = createEditingSessionId(createMountedLifetime());
  readonly #pending = new Map<number, Pending>();
  #worker: ModuleWorker | null = null;
  #id = 0;
  #ended = false;
  #failed = false;
  #failure: unknown;
  #disposal: Promise<void> | null = null;
  #retirement: Promise<void> | null = null;
  #opened = false;
  readonly #disposedError = new DOMException("Rich editing worker disposed", "AbortError");

  constructor(
    private readonly allowCustomLink: (href: string) => boolean,
    private readonly spawn = () => createModuleWorker(new URL("./worker.ts", import.meta.url)),
    private readonly trace?: RichEditingTrace,
  ) {}

  open(source: string): Promise<RichWorkerSnapshot> {
    if (this.#opened) return Promise.reject(new Error("Rich worker open already requested"));
    this.#opened = true;
    return this.#send({ type: "open", source });
  }

  apply(request: RichEditingRequest, readOnly = false): Promise<RichWorkerSnapshot> {
    if (request.session !== this.session)
      return Promise.reject(new Error("Editing input targets an inactive mounted session"));
    if (!this.#opened) return Promise.reject(new Error("Rich worker has not been opened"));
    return this.#send({
      type: "apply",
      baseRevision: request.baseRevision,
      command: request.command,
      readOnly,
    });
  }

  /** Enqueue immediate input in worker message order. Never use this after an
   * async clipboard read or hit test: apply() retains their originating revision. */
  input(command: RichEditingInput, readOnly = false): Promise<RichWorkerSnapshot> {
    if (!this.#opened) return Promise.reject(new Error("Rich worker has not been opened"));
    return this.#send({ type: "input", command, readOnly });
  }

  #send(operation: RichWorkerRequest["operation"]): Promise<RichWorkerSnapshot> {
    if (this.#ended) return Promise.reject(this.#disposedError);
    if (this.#failed)
      return promiseFrom(() => {
        throw this.#failure;
      });
    return new Promise((resolve, reject) => {
      try {
        if (typeof SharedArrayBuffer === "undefined")
          throw new Error("Rich editing worker requires shared memory");
        const reply = new Int32Array(new SharedArrayBuffer(4));
        const id = ++this.#id;
        this.#pending.set(id, { resolve, reject, reply, policyFailed: false });
        this.trace?.("worker-client:post", {
          id,
          operation: operation.type,
          command: operation.type === "open" ? undefined : operation.command.type,
          pending: this.#pending.size,
        });
        if (!this.#worker) {
          const worker = (this.#worker = this.spawn());
          worker.onmessage = ({ data }: MessageEvent<unknown>) => {
            if (this.#worker !== worker || this.#ended) return;
            if (!workerRecord(data)) {
              this.#fail(new Error("Invalid rich worker reply"));
              return;
            }
            if (data.type === "debug") {
              if (typeof data.phase !== "string" || !workerRecord(data.details)) {
                this.#fail(new Error("Invalid rich worker reply"));
                return;
              }
              this.trace?.(`worker:${data.phase}`, { id: data.id, ...data.details });
              return;
            }
            if (typeof data.id !== "number") return;
            const pending = this.#pending.get(data.id);
            if (!pending) return;
            this.trace?.("worker-client:reply", {
              id: data.id,
              type: data.type,
              ok: data.type === "result" ? data.ok : undefined,
              pending: this.#pending.size,
            });
            if (data.type === "policy") {
              let verdict = 3;
              try {
                if (typeof data.href !== "string") throw new Error("Invalid rich worker policy");
                verdict = this.allowCustomLink(data.href) ? 2 : 1;
              } catch (error) {
                pending.policyFailed = true;
                pending.policyError = error;
              }
              Atomics.store(pending.reply, 0, verdict);
              Atomics.notify(pending.reply, 0);
              return;
            }
            this.#pending.delete(data.id);
            if (pending.policyFailed) pending.reject(pending.policyError);
            else if (data.type === "result" && data.ok === false) pending.reject(data.error);
            else if (data.type === "result" && data.ok === true) {
              try {
                const value = data.snapshot;
                assertRichWorkerSnapshot(value);
                beginEditingProtocol(this.session, value.state);
                pending.resolve(value);
                this.trace?.("worker-client:accepted", {
                  id: data.id,
                  revision: value.state.revision,
                });
              } catch (error) {
                this.trace?.("worker-client:validation-failed", {
                  id: data.id,
                  error: String(error),
                });
                pending.reject(error);
                this.#fail(error);
              }
            } else pending.reject(new Error("Invalid rich worker result"));
          };
          worker.onerror = (event) => {
            if (this.#worker === worker) this.#fail(event.error ?? new Error(event.message));
          };
          worker.onmessageerror = () => {
            if (this.#worker === worker)
              this.#fail(new Error("Rich worker reply could not be decoded"));
          };
        }
        this.#worker.postMessage({
          id,
          debug: !!this.trace,
          policyReply: reply.buffer,
          operation,
        } satisfies RichWorkerRequest);
      } catch (error) {
        // The request owner observes the original transport/startup failure identity.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error);
        this.#fail(error);
      }
    });
  }

  #rejectPending(error: unknown): void {
    for (const pending of this.#pending.values()) {
      Atomics.store(pending.reply, 0, 3);
      Atomics.notify(pending.reply, 0);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  #fail(error: unknown): void {
    this.trace?.("worker-client:failed", { error: String(error), pending: this.#pending.size });
    if (!this.#failed) {
      this.#failed = true;
      this.#failure = error;
    }
    this.#rejectPending(error);
    this.#retire();
  }

  #retire(): void {
    const worker = this.#worker;
    if (!worker) return;
    this.#worker = null;
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    try {
      this.#retirement = Promise.resolve(worker.terminate());
    } catch (error) {
      this.#retirement = promiseFrom(() => {
        throw error;
      });
    }
    // Observe now; dispose still awaits and propagates the original failure.
    void this.#retirement.catch(() => {});
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#ended = true;
    this.#rejectPending(this.#disposedError);
    this.#retire();
    return (this.#disposal = this.#retirement ?? Promise.resolve());
  }
}
