import { resolveRichTreePoint } from "../../../platform/renderer/rich-text-selection.ts";
import type { OwnedHostWorker } from "../../../platform/host-worker.ts";
import { richEditingWorkers } from "../editor-worker-factories.ts";
import { hostWorkerEvents } from "../../../platform/host-worker-events.ts";
import {
  beginEditingProtocol,
  createEditingSessionId,
  createMountedLifetime,
} from "../editing-session-contract.ts";
import type {
  RichEditingInput,
  RichEditingRequest,
} from "../../../platform/renderer/rich-editing-contract.ts";
import type { RichWorkerReply, RichWorkerRequest, RichWorkerSnapshot } from "./worker-contract.ts";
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
  #worker: OwnedHostWorker<RichWorkerRequest, RichWorkerReply> | null = null;
  #removeEvents: (() => void) | null = null;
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
    private readonly spawn = () => richEditingWorkers.create(),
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
    // Preserve the original policy/worker failure, including non-Error thrown values.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Replay the exact prior failure identity.
    if (this.#failed) return Promise.reject(this.#failure);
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
          this.#removeEvents = hostWorkerEvents(
            worker,
            (data) => {
              if (this.#worker !== worker || this.#ended) return;
              if (!isRecord(data)) {
                this.#fail(new Error("Invalid rich worker reply"));
                return;
              }
              if (data.type === "debug") {
                this.trace?.(`worker:${data.phase}`, { id: data.id, ...data.details });
                return;
              }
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
              else if (isResult(data, false)) pending.reject(data.error);
              else if (isResult(data, true)) {
                try {
                  const value = data.snapshot;
                  beginEditingProtocol(this.session, value.state);
                  if (
                    value.selectionFragment &&
                    (value.selectionFragment.revision !== value.state.revision ||
                      typeof value.selectionFragment.offsetText !== "string" ||
                      !isFragment(value.selectionFragment.root))
                  )
                    throw new Error("Invalid rich worker selection fragment");
                  if (
                    !hasMarks(value.scriptFormat, ["subscript", "superscript"]) ||
                    !hasMarks(value.decorationFormat, ["underline", "strikeThrough"]) ||
                    !hasMarks(value.fontFormat, ["bold", "italic"])
                  )
                    throw new Error("Invalid rich worker font state");
                  if (
                    !isRecord(value.paragraphFormat) ||
                    ![
                      null,
                      "P",
                      "DIV",
                      "PRE",
                      "BLOCKQUOTE",
                      "H1",
                      "H2",
                      "H3",
                      "H4",
                      "H5",
                      "H6",
                    ].includes(value.paragraphFormat.tag) ||
                    ![null, "left", "right", "center", "justify"].includes(
                      value.paragraphFormat.alignment,
                    )
                  )
                    throw new Error("Invalid rich worker paragraph state");
                  if (
                    value.link !== null &&
                    (!isRecord(value.link) ||
                      typeof value.link.href !== "string" ||
                      typeof value.link.text !== "string" ||
                      !Number.isInteger(value.link.from) ||
                      !Number.isInteger(value.link.to) ||
                      value.link.from < 0 ||
                      value.link.to < value.link.from ||
                      value.link.to > value.state.text.length)
                  )
                    throw new Error("Invalid rich worker link state");
                  if (![null, "UL", "OL"].includes(value.listKind))
                    throw new Error("Invalid rich worker list state");
                  for (const document of [value.current, value.presentation]) {
                    if (
                      !isRecord(document) ||
                      typeof document.html !== "string" ||
                      typeof document.source !== "string" ||
                      !isFragment(document.root)
                    )
                      throw new Error("Invalid rich worker document");
                  }
                  resolveRichTreePoint(value.presentation.root, value.selection.anchor);
                  resolveRichTreePoint(value.presentation.root, value.selection.focus);
                  if (!isHistory(value.undo) || !isHistory(value.redo))
                    throw new Error("Invalid rich worker history");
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
            },
            (error) => {
              if (this.#worker === worker) this.#fail(error);
            },
          );
        }
        this.#worker.worker.postMessage({
          id,
          debug: !!this.trace,
          policyReply: reply.buffer,
          operation,
        } satisfies RichWorkerRequest);
      } catch (error) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Preserve the synchronous worker/policy throw as the request rejection.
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
    this.#removeEvents?.();
    this.#removeEvents = null;
    try {
      this.#retirement = Promise.resolve(worker.dispose());
    } catch (error) {
      // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- dispose propagates the original retirement failure without wrapping.
      this.#retirement = Promise.reject(error);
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

// These checks deliberately take unknown: worker protocol types describe the
// producer, but malformed replies must still fail at this receiving boundary.
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
function isResult<Ok extends boolean>(
  value: RichWorkerReply,
  ok: Ok,
): value is Extract<RichWorkerReply, { type: "result"; ok: Ok }> {
  const fields: { readonly type?: unknown; readonly ok?: unknown } = value;
  return fields.type === "result" && fields.ok === ok;
}
function isFragment(value: unknown): boolean {
  return isRecord(value) && value.nodeType === 11 && Array.isArray(value.childNodes);
}
function hasMarks(value: unknown, names: readonly string[]): boolean {
  return (
    isRecord(value) &&
    names.every((name) => value[name] === null || typeof value[name] === "boolean")
  );
}
function isHistory(value: unknown): boolean {
  if (!Array.isArray(value)) return false;
  const labels: readonly unknown[] = value;
  return labels.length <= 100 && Array.from(labels).every((label) => typeof label === "string");
}
