import type {
  RichEditingCommand,
  RichEditingInput,
  RichEditingRequest,
  RichSelectionFragment,
} from "./rich-editing-contract.ts";
import type { RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type { EditingSessionId } from "../../gui/internal/editing-session-contract.ts";
import type {
  RichTextChange,
  RichTextFormatCommand,
  RichTextReceipt,
  RichTextTreePresentation,
  RichTextTreeNode,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";

/** Host preparation is detached; its commit runs only in the mounted lifetime. */
export type PrepareRichEditingHost = (
  value: RichTextTreePresentation,
  signal: AbortSignal,
) => Promise<() => void>;

/** Optional diagnostics supplied by a renderer; semantic editing stays DOM-free. */
export type RichEditingTrace = (phase: string, data: Record<string, unknown>) => void;

export type PrepareRichSelection = (
  value: RichWorkerSnapshot,
  signal: AbortSignal,
) => Promise<RichTextTreeSelection>;

export type PrepareRichCheckpoint<T> = (
  snapshot: RichWorkerSnapshot,
  signal: AbortSignal,
) => Promise<T>;

/** Mounted shared editing port. The host owns projection/input services; the
 * toolkit owns the worker, editability, generation checks and awaited retirement. */
export interface RichEditingHost {
  readonly session: EditingSessionId;
  /** Last installed worker state; synchronous reads may lag accepted input. */
  readonly presented: RichWorkerSnapshot | null;
  open(source: string): Promise<RichWorkerSnapshot>;
  load(source: string): Promise<RichWorkerSnapshot>;
  loadTree(root: RichTextTreeNode): Promise<RichWorkerSnapshot>;
  /** Take in what others changed, in the order of accepted input. */
  receive(content: RichTextReceipt): Promise<RichWorkerSnapshot>;
  /** Take in what others changed and what was typed here until `over`: null,
   * with nothing changed, when the document is no longer `over` or text is
   * being composed in it. */
  receiveOver(content: RichTextReceipt, over: string): Promise<RichWorkerSnapshot | null>;
  /** Make others' changes where they are: null, with nothing changed, when the
   * document holds another tree than the one they are for, or when they reach a
   * paragraph that text is being composed in. */
  applyChange(change: RichTextChange): Promise<RichWorkerSnapshot | null>;
  input(command: RichEditingInput): Promise<RichWorkerSnapshot>;
  apply(request: RichEditingRequest): Promise<RichWorkerSnapshot>;
  format(command: RichTextFormatCommand, value?: string): Promise<RichWorkerSnapshot>;
  /** Immediate copy/cut captures after preceding accepted input. */
  copyInput(
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
  cutInput(
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
  /** Clipboard work retains the initiating revision and participates in retirement. */
  copySelection(
    baseRevision: number,
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
  cutSelection(
    baseRevision: number,
    write: (fragment: RichSelectionFragment, signal: AbortSignal) => Promise<void>,
  ): Promise<void>;
  pasteSelection(
    baseRevision: number,
    read: (
      signal: AbortSignal,
    ) => Promise<Extract<RichEditingCommand, { type: "paste" }>["content"]>,
  ): Promise<void>;
  selectFromHost(prepare: PrepareRichSelection): Promise<RichWorkerSnapshot>;
  /** Select offsets measured in `text`, ordered after preceding input; fails
   * only when that text has changed since. */
  selectText(
    text: string,
    selection: { readonly anchor: number; readonly focus: number },
  ): Promise<RichWorkerSnapshot>;
  /** Rebuild host geometry after resize/theme changes, ordered with editing.
   * Preserves document revision, selection and history. */
  refreshPresentation(): Promise<RichWorkerSnapshot>;
  checkpoint<T>(prepare: PrepareRichCheckpoint<T>): Promise<T>;
  flush(): Promise<RichWorkerSnapshot>;
}
