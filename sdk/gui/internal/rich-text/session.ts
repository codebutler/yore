import { buildOffsetMap } from "../../../platform/text-offsets.ts";
import {
  acceptEditingObservation,
  beginEditingProtocol,
  createEditingSessionId,
  createMountedLifetime,
  endEditingProtocol,
  sameEditingSelection,
  type EditingProtocolState,
  type EditingSelection,
  type EditingSessionId,
} from "../editing-session-contract.ts";
import {
  createRichDocument,
  markRichDocument,
  redoRichDocument,
  replaceRichDocument,
  selectRichDocument,
  undoRichDocument,
  type RichDocumentOptions,
  type RichDocumentState,
} from "./document.ts";

type ReplaceCommand = Parameters<typeof replaceRichDocument>[1];
type MarkCommand = Parameters<typeof markRichDocument>[1];
export type RichEditingCommand =
  | { readonly type: "read" }
  | { readonly type: "select"; readonly selection: EditingSelection }
  | ({ readonly type: "replace" } & Omit<ReplaceCommand, "baseRevision">)
  | ({ readonly type: "mark" } & Omit<MarkCommand, "baseRevision">)
  | { readonly type: "undo" | "redo" };

/** Commands carry the exact mounted owner and document revision that produced
 * them. Async clipboard/geometry work must retain both through its await. */
export interface RichEditingRequest {
  readonly session: EditingSessionId;
  readonly baseRevision: number;
  readonly command: RichEditingCommand;
}

/** The rich tree is authoritative. Offset text is a derived protocol projection,
 * never an independently editable flat buffer. This owner is not yet the host
 * input adapter: keyboard structural commands/composition and worker execution
 * must be connected before replacing the retained browser capability. */
export class RichEditingSession {
  #document: RichDocumentState;
  #protocol: EditingProtocolState;
  readonly #options: RichDocumentOptions;

  constructor(source: string, options: RichDocumentOptions) {
    this.#options = options;
    this.#document = createRichDocument(source, options);
    this.#protocol = beginEditingProtocol(createEditingSessionId(createMountedLifetime()), {
      text: buildOffsetMap(this.#document.current.root, options.offsets).text,
      selection: this.#document.current.selection,
      composing: null,
      revision: this.#document.revision,
    });
  }

  snapshot() {
    return Object.freeze({
      session: this.#protocol.session,
      sequence: this.#protocol.lastSequence,
      ended: this.#protocol.ended,
      document: this.#document,
      state: Object.freeze({ ...this.#protocol.semantic }),
    });
  }

  apply(request: RichEditingRequest, readOnly = false) {
    if (this.#protocol.ended || request.session !== this.#protocol.session)
      throw new Error("Editing input targets an inactive mounted session");
    if (request.baseRevision !== this.#document.revision)
      throw new Error("Rich editing command has a stale base revision");
    const { command } = request;
    if (readOnly && command.type !== "read" && command.type !== "select")
      throw new Error("Rich editing document is read only");
    const before = this.#document;
    let next = before;
    switch (command.type) {
      case "read":
        break;
      case "select":
        next = selectRichDocument(before, request.baseRevision, command.selection, this.#options);
        break;
      case "replace":
        next = replaceRichDocument(
          before,
          { ...command, baseRevision: request.baseRevision },
          this.#options,
        );
        break;
      case "mark":
        next = markRichDocument(
          before,
          { ...command, baseRevision: request.baseRevision },
          this.#options,
        );
        break;
      case "undo":
        next = undoRichDocument(before, request.baseRevision);
        break;
      case "redo":
        next = redoRichDocument(before, request.baseRevision);
        break;
      default:
        throw new Error("Unsupported rich editing command");
    }
    if (next !== before) {
      const observed = acceptEditingObservation(this.#protocol, {
        type: "editing-state-observed",
        session: this.#protocol.session,
        sequence: this.#protocol.lastSequence + 1,
        state: {
          text: buildOffsetMap(next.current.root, this.#options.offsets).text,
          selection: next.current.selection,
          composing: null,
          revision: next.revision,
        },
      });
      if (!observed.accepted) throw new Error("Rich document projection was rejected");
      // Publish both only after policy, transaction, offset and protocol checks
      // succeed. A thrown callback leaves the previous owner snapshot intact.
      this.#document = next;
      this.#protocol = observed.state;
    }
    return Object.freeze({
      ...this.snapshot(),
      documentChanged: next.current.html !== before.current.html,
      selectionChanged: !sameEditingSelection(next.current.selection, before.current.selection),
    });
  }

  dispose(): void {
    this.#protocol = endEditingProtocol(this.#protocol);
  }
}
