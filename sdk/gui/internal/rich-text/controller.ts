import { promiseFrom } from "../../../std/promise.ts";
import type {
  PrepareRichCheckpoint,
  PrepareRichSelection,
  RichEditingTrace,
} from "../../../platform/renderer/rich-editing-host.ts";
import { richFormatInput } from "./format-command.ts";
import type { RichTextFormatCommand } from "../../../platform/renderer/rich-text-contract.ts";
import type { RichSelectionFragment } from "../../../platform/renderer/rich-editing-contract.ts";
import { isRichEmbed } from "../../../platform/renderer/rich-text-embeds.ts";
import { reachesSelection } from "./change.ts";
import type {
  RichTextChange,
  RichTextReceipt,
  RichTextTreeNode,
  RichTextTreePresentation,
} from "../../../platform/renderer/rich-text-contract.ts";
import { RichEditingWorker } from "./worker-client.ts";
import type {
  RichEditingCommand,
  RichEditingInput,
  RichEditingRequest,
} from "../../../platform/renderer/rich-editing-contract.ts";
import type { RichWorkerSnapshot } from "./worker-contract.ts";

/** Host preparation must not mutate the mounted surface. Its returned commit
 * runs synchronously after the mounted lifetime is checked again. */
export type PrepareRichPresentation = (
  value: RichTextTreePresentation,
  signal: AbortSignal,
) => Promise<() => void>;

/** Coordinates the existing rich worker and host projection, without a second
 * editable document. Accepted operations finish after presentation; flush is a
 * boundary over the operations accepted before that call. Command failures are
 * returned unchanged. An operation the host cannot present is refused like one
 * the worker refuses: its caller gets the failure, and the worker goes back to
 * the document the host still shows. Only a host that cannot present that one
 * either stops admission. Whatever is refused, flush gives the document that
 * is shown, so it can always be saved. */
export class RichEditingController {
  readonly #worker: RichEditingWorker;
  readonly #prepare: PrepareRichPresentation;
  readonly #lifetime = new AbortController();
  #isAborted(): boolean {
    return this.#lifetime.signal.aborted;
  }
  readonly #disposedError = new DOMException("Rich editing controller disposed", "AbortError");
  #tail: Promise<RichWorkerSnapshot> | null = null;
  #preparing: AbortController | null = null;
  #installed: AbortController | null = null;
  #current: RichWorkerSnapshot | null = null;
  #committed: RichWorkerSnapshot | null = null;
  #failed = false;
  #queueSeq = 0;
  #failure: unknown;
  #disposal: Promise<void> | null = null;
  readonly #transfers = new Set<Promise<void>>();
  #copyTail: Promise<void> | null = null;
  readonly #mutations = new Set<Promise<RichWorkerSnapshot>>();

  constructor(
    allowCustomLink: (href: string) => boolean,
    prepare: PrepareRichPresentation,
    worker?: RichEditingWorker,
    private readonly trace?: RichEditingTrace,
  ) {
    this.#worker = worker ?? new RichEditingWorker(allowCustomLink, undefined, trace);
    this.#prepare = prepare;
  }

  get session() {
    return this.#worker.session;
  }

  /** Last installed presentation. It may lag an accepted operation. */
  get presented(): RichWorkerSnapshot | null {
    return this.#current;
  }

  /** Last confirmed worker state, which host preparation may still refuse.
   * Callers must await flush before treating it as a save/close checkpoint. */
  get committed(): RichWorkerSnapshot | null {
    return this.#committed;
  }

  open(source: string): Promise<RichWorkerSnapshot> {
    if (this.#tail) return Promise.reject(new Error("Rich controller open already requested"));
    return this.#enqueue(() => this.#worker.open(source));
  }

  /** Explicit document replacement, ordered with already accepted editing.
   * Revision-bound remote work must still use apply with its captured revision. */
  load(source: string): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(() => {
      if (!this.#current) throw new Error("Rich load requires a presented document");
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: this.#current.state.revision,
          command: { type: "load-document", source },
        },
        true,
      );
    });
  }

  /** Structural replacement shares load's ordered worker and presentation boundary. */
  loadTree(root: RichTextTreeNode): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(() => {
      if (!this.#current) throw new Error("Rich load requires a presented document");
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: this.#current.state.revision,
          command: { type: "load-tree", root },
        },
        true,
      );
    });
  }

  /** What others changed, taken in after the input already accepted. */
  receive(content: RichTextReceipt): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(() => this.#receiveNow(content), true);
  }

  /** `content` was made from `over`: anything typed since would be lost under
   * it, so it is refused with null then, and while text is being composed. */
  async receiveOver(content: RichTextReceipt, over: string): Promise<RichWorkerSnapshot | null> {
    const receipt = { isTaken: true };
    const snapshot = await this.#afterOpen(() => {
      const current = this.#current;
      if (current && (current.state.composing || current.current.source !== over)) {
        receipt.isTaken = false;
        return Promise.resolve(current);
      }
      return this.#receiveNow(content);
    }, true);
    return receipt.isTaken ? snapshot : null;
  }

  /** Others' changes, made where they are and after the input already accepted.
   * Null, and nothing changed, when the document is another tree than theirs by
   * then, or when they reach a paragraph that text is being composed in. */
  async applyChange(change: RichTextChange): Promise<RichWorkerSnapshot | null> {
    const receipt = { isTaken: true };
    const snapshot = await this.#afterOpen(() => {
      const current = this.#current;
      if (!current) throw new Error("Rich change requires a presented document");
      if (
        current.at !== change.at ||
        (current.state.composing &&
          reachesSelection(current.current, change.edits, { isEmbed: isRichEmbed }))
      ) {
        receipt.isTaken = false;
        return Promise.resolve(current);
      }
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: current.state.revision,
          command: { type: "receive-change", ...change },
        },
        true,
      );
    }, true);
    return receipt.isTaken ? snapshot : null;
  }

  #receiveNow(content: RichTextReceipt): Promise<RichWorkerSnapshot> {
    if (!this.#current) throw new Error("Rich receipt requires a presented document");
    return this.#worker.apply(
      {
        session: this.session,
        baseRevision: this.#current.state.revision,
        command:
          "html" in content
            ? { type: "receive-document", source: content.html }
            : {
                type: "receive-tree",
                root: content.tree,
                adoptEquivalentStructure: content.adoptEquivalentStructure ?? false,
              },
      },
      true,
    );
  }

  input(command: RichEditingInput, readOnly = false): Promise<RichWorkerSnapshot> {
    this.trace?.("controller:input", { command: command.type, readOnly });
    return this.#afterOpen(() => this.#worker.input(command, readOnly));
  }

  /** Existing retained toolbar commands enter the same ordered worker queue as
   * keyboard input. A rejected command cannot bypass read-only or lifetime checks. */
  async format(
    command: RichTextFormatCommand,
    value?: string,
    readOnly = false,
  ): Promise<RichWorkerSnapshot> {
    return this.input(richFormatInput(command, value), readOnly);
  }

  apply(request: RichEditingRequest, readOnly = false): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(() => this.#worker.apply(request, readOnly));
  }

  /** Select offsets in `text`, after preceding input. A selection changes the
   * revision, so offsets captured from the presented state go stale when an
   * earlier selection is still in flight (Find selects a match per keystroke);
   * they stay valid while the text they were measured in is unchanged. */
  selectText(
    text: string,
    selection: { readonly anchor: number; readonly focus: number },
    readOnly = false,
  ): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(() => {
      const current = this.#current;
      if (!current) throw new Error("Rich selection requires a presented document");
      if (current.state.text !== text)
        throw new Error("Rich selection offsets refer to text that has changed");
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: current.state.revision,
          command: { type: "select", selection },
        },
        readOnly,
      );
    });
  }

  /** Resolve visual movement after preceding input is presented, and admit its
   * exact tree boundaries before later input can change that revision. */
  selectFromHost(prepare: PrepareRichSelection): Promise<RichWorkerSnapshot> {
    return this.#afterOpen(async () => {
      const current = this.#current;
      if (!current) throw new Error("Rich selection requires a presented document");
      const selection = await prepare(current, this.#lifetime.signal);
      if (this.#isAborted()) throw this.#disposedError;
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: current.state.revision,
          command: { type: "select-tree", selection },
        },
        true,
      );
    });
  }

  /** A host resize needs new geometry for the current revision. Admit it in
   * the same queue as edits so later typing cannot overtake shape preparation.
   * No document command or synthetic selection change is sent to the worker. */
  refreshPresentation(): Promise<RichWorkerSnapshot> {
    if (!this.#tail) return Promise.reject(new Error("Rich controller has not been opened"));
    return this.#enqueue(() => {
      return promiseFrom(() => {
        if (!this.#current) throw new Error("Rich refresh requires a presented document");
        return this.#current;
      });
    }, true);
  }

  /** Capture the selection that produced an OS clipboard request. Later input
   * cannot retarget it; a superseded revision rejects before extraction. */
  async selectionFragment(baseRevision: number): Promise<RichSelectionFragment> {
    const value = await this.apply(
      {
        session: this.session,
        baseRevision,
        command: { type: "read-selection-fragment" },
      },
      true,
    );
    if (!value.selectionFragment) throw new Error("Rich worker returned no selection fragment");
    return value.selectionFragment;
  }

  /** The host serializes/publishes the captured fragment. OS work is separate
   * from input ordering, so typing may continue while the write is pending.
   * Retirement aborts admission and awaits every accepted host operation. */
  copySelection(
    baseRevision: number,
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    return this.#transferSelection(baseRevision, write);
  }

  /** Cut only the captured revision after publication succeeds. The host's
   * current editability is checked again after its asynchronous write. */
  async cutSelection(
    baseRevision: number,
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
    canEdit: () => boolean,
  ): Promise<void> {
    if (!canEdit()) throw new Error("Rich editing document is read only");
    return this.#transferSelection(baseRevision, write, canEdit);
  }

  /** Immediate clipboard intentions capture after preceding accepted input.
   * Delayed positional requests continue to use copySelection/cutSelection. */
  copyInput(
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    return this.#transferSelection(undefined, write);
  }

  async cutInput(
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
    canEdit: () => boolean,
  ): Promise<void> {
    if (!canEdit()) throw new Error("Rich editing document is read only");
    return this.#transferSelection(undefined, write, canEdit);
  }

  #transferSelection(
    baseRevision: number | undefined,
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
    canEdit?: () => boolean,
  ): Promise<void> {
    if (this.#isAborted()) return Promise.reject(this.#disposedError);
    const captured = this.#afterOpen(() => {
      if (!this.#current) throw new Error("Rich copy requires a presented document");
      return this.#worker.apply(
        {
          session: this.session,
          baseRevision: baseRevision ?? this.#current.state.revision,
          command: { type: "read-selection-fragment" },
        },
        true,
      );
    });
    void captured.catch(() => {});
    // Capture immediately, but publish in request order: a slow encoder must
    // not overwrite a newer copy after that newer write has already finished.
    const work = (this.#copyTail ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const snapshot = await captured;
        const fragment = snapshot.selectionFragment;
        if (!fragment) throw new Error("Rich worker returned no selection fragment");
        if (this.#isAborted()) throw this.#disposedError;
        if (canEdit && !canEdit()) throw new Error("Rich editing document is read only");
        if (canEdit && !fragment.root.childNodes.length) return snapshot;
        await write(fragment, this.#lifetime.signal);
        if (this.#isAborted()) throw this.#disposedError;
        if (canEdit) {
          if (!canEdit()) throw new Error("Rich editing document is read only");
          return this.apply({
            session: this.session,
            baseRevision: fragment.revision,
            command: { type: "cut-selection" },
          });
        }
        return snapshot;
      });
    if (canEdit) this.#trackMutation(work);
    const transfer = work.then(() => {});
    this.#copyTail = transfer;
    this.#transfers.add(transfer);
    void transfer.then(
      () => this.#transfers.delete(transfer),
      () => this.#transfers.delete(transfer),
    );
    return transfer;
  }

  /** Retain the original selection across asynchronous host clipboard reads. */
  pasteSelection(
    baseRevision: number,
    read: (
      signal: AbortSignal,
    ) => Promise<Extract<RichEditingCommand, { type: "paste" }>["content"]>,
    canEdit: () => boolean,
  ): Promise<void> {
    if (this.#isAborted()) return Promise.reject(this.#disposedError);
    const work = (async () => {
      if (!canEdit()) throw new Error("Rich editing document is read only");
      const captured = await this.apply(
        { session: this.session, baseRevision, command: { type: "read" } },
        true,
      );
      if (this.#isAborted()) throw this.#disposedError;
      if (!canEdit()) throw new Error("Rich editing document is read only");
      const content = await read(this.#lifetime.signal);
      if (this.#isAborted()) throw this.#disposedError;
      if (!canEdit()) throw new Error("Rich editing document is read only");
      if (content.type === "html" ? !content.html : !content.text) return captured;
      return this.apply({
        session: this.session,
        baseRevision: captured.state.revision,
        command: {
          type: "paste",
          content,
        },
      });
    })();
    this.#trackMutation(work);
    const transfer = work.then(() => {});
    this.#transfers.add(transfer);
    void transfer.then(
      () => this.#transfers.delete(transfer),
      () => this.#transfers.delete(transfer),
    );
    return transfer;
  }

  #trackMutation(work: Promise<RichWorkerSnapshot>): void {
    this.#mutations.add(work);
    void work.then(
      () => this.#mutations.delete(work),
      () => this.#mutations.delete(work),
    );
  }

  checkpoint<T>(prepare: PrepareRichCheckpoint<T>) {
    const captured = this.flush();
    const work = captured.then(async (snapshot) => {
      if (this.#isAborted()) throw this.#disposedError;
      const nodes = await prepare(snapshot, this.#lifetime.signal);
      if (this.#isAborted()) throw this.#disposedError;
      return nodes;
    });
    const transfer = work.then(() => {});
    this.#transfers.add(transfer);
    void transfer.then(
      () => this.#transfers.delete(transfer),
      () => this.#transfers.delete(transfer),
    );
    return work;
  }

  /** The document once everything accepted before this call is done. What was
   * refused is not in it and is its own caller's to report; it never keeps
   * the rest from being saved. Rejects only when there is no document. */
  flush(): Promise<RichWorkerSnapshot> {
    if (this.#isAborted()) return Promise.reject(this.#disposedError);
    if (!this.#tail) return Promise.reject(new Error("Rich controller has not been opened"));
    const shown = (error: unknown): RichWorkerSnapshot => {
      if (this.#isAborted() || !this.#current) throw error;
      return this.#current;
    };
    const settled = this.#tail.catch(shown);
    if (!this.#mutations.size) return settled;
    // Capture this set now. Later input/transfers belong to a later checkpoint.
    return Promise.all([settled, ...Array.from(this.#mutations, (work) => work.catch(shown))]).then(
      (values) =>
        values.reduce((latest, value) =>
          value.state.revision > latest.state.revision ? value : latest,
        ),
    );
  }

  #afterOpen(
    operation: () => Promise<RichWorkerSnapshot>,
    fromOthers = false,
  ): Promise<RichWorkerSnapshot> {
    if (!this.#tail) return Promise.reject(new Error("Rich controller has not been opened"));
    return this.#enqueue(operation, false, fromOthers);
  }

  #enqueue(
    operation: () => Promise<RichWorkerSnapshot>,
    refresh = false,
    fromOthers = false,
  ): Promise<RichWorkerSnapshot> {
    const seq = ++this.#queueSeq;
    this.trace?.("controller:enqueue", {
      seq,
      refresh,
      failed: this.#failed,
      presented: this.#current?.state.revision,
      committed: this.#committed?.state.revision,
    });
    if (this.#isAborted()) return Promise.reject(this.#disposedError);
    // Preserve the original worker, host callback, or retirement failure identity for its owner.
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors
    if (this.#failed) return Promise.reject(this.#failure);
    const run = async () => {
      this.trace?.("controller:start", { seq, presented: this.#current?.state.revision });
      if (this.#isAborted()) throw this.#disposedError;
      if (this.#failed) throw this.#failure;
      const snapshot = await operation();
      this.trace?.("controller:worker-result", { seq, revision: snapshot.state.revision });
      this.#committed = snapshot;
      if (this.#isAborted()) throw this.#disposedError;
      // Read-only queries return new transport objects for the same revision.
      // Reinstalling their identical tree would disturb host selection and
      // retire valid geometry solely because a clipboard read was requested.
      if (!refresh && this.#current?.state.revision === snapshot.state.revision) {
        this.#current = snapshot;
        this.trace?.("controller:same-revision", { seq, revision: snapshot.state.revision });
        return snapshot;
      }
      try {
        await this.#present(snapshot, seq, fromOthers);
        return snapshot;
      } catch (error) {
        const back =
          !refresh && !this.#isAborted() && (await this.#goBack(snapshot, seq, fromOthers));
        if (!back) {
          if (!this.#isAborted()) {
            this.#failed = true;
            this.#failure = error;
          }
          this.#installed?.abort(error);
        }
        this.trace?.("controller:projection-failed", {
          seq,
          revision: snapshot.state.revision,
          error: String(error),
          latched: this.#failed,
        });
        throw error;
      }
    };
    // A rejected command leaves the worker unchanged, and one that could not
    // be presented is taken back; neither poisons later input. Every caller
    // receives its own rejection; this catch only orders the following work.
    const result = this.#tail ? this.#tail.then(run, run) : run();
    void result.catch((error: unknown) =>
      this.trace?.("controller:rejected", { seq, error: String(error) }),
    );
    this.#tail = result;
    void result.catch(() => {});
    return result;
  }

  /** Prepare and install one state's presentation, then own it. */
  async #present(snapshot: RichWorkerSnapshot, seq: number, fromOthers = false): Promise<void> {
    const projection = new AbortController();
    this.#preparing = projection;
    try {
      const commit = await this.#prepare(
        {
          root: snapshot.presentation.root,
          selection: snapshot.selection,
          revision: snapshot.state.revision,
          ...(fromOthers ? { fromOthers } : {}),
        },
        projection.signal,
      );
      this.trace?.("controller:prepared", { seq, revision: snapshot.state.revision });
      if (this.#isAborted()) throw this.#disposedError;
      commit();
      this.trace?.("controller:committed", { seq, revision: snapshot.state.revision });
      if (this.#isAborted()) throw this.#disposedError;
      this.#installed?.abort(new DOMException("Rich presentation superseded", "AbortError"));
      this.#installed = projection;
      this.#current = snapshot;
    } catch (error) {
      projection.abort(error);
      throw error;
    } finally {
      this.#preparing = null;
    }
  }

  /** The host could not present `refused`: give the worker back the document
   * it still shows, with its selection, and present that. Its undo history
   * starts again there, as after any document that is replaced whole. */
  async #goBack(refused: RichWorkerSnapshot, seq: number, fromOthers: boolean): Promise<boolean> {
    const shown = this.#current;
    if (!shown) return false;
    let at = refused;
    const step = async (command: RichEditingCommand) => {
      at = await this.#worker.apply(
        { session: this.session, baseRevision: at.state.revision, command },
        true,
      );
      this.#committed = at;
    };
    try {
      if (at.state.composing) await step({ type: "cancel-composition" });
      // The refused document can have the same HTML and be another tree.
      const { root } = shown.current;
      await step({ type: "receive-tree", root, adoptEquivalentStructure: true });
      const { anchor, focus } = shown.state.selection;
      await step({ type: "select", selection: { anchor, focus } });
      if (this.#isAborted()) return false;
      await this.#present(at, seq, fromOthers);
      this.trace?.("controller:went-back", { seq, revision: at.state.revision });
      return true;
    } catch (error) {
      this.trace?.("controller:go-back-failed", { seq, error: String(error) });
      return false;
    }
  }

  dispose(): Promise<void> {
    if (this.#disposal) return this.#disposal;
    this.#lifetime.abort(this.#disposedError);
    this.#preparing?.abort(this.#disposedError);
    this.#installed?.abort(this.#disposedError);
    const work = this.#tail;
    const retirement = this.#worker.dispose();
    const pending: Promise<unknown>[] = [retirement, ...this.#transfers];
    if (work) pending.push(work);
    this.#disposal = Promise.allSettled(pending).then(([retired]) => {
      // Operation failures belong to their returned promises. Retirement is a
      // separate owned obligation and its exact failure must reach the caller.
      if (retired?.status === "rejected") throw retired.reason;
    });
    return this.#disposal;
  }
}
