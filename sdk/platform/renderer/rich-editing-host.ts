import type {
  RichEditingCommand,
  RichEditingInput,
  RichEditingRequest,
  RichSelectionFragment,
} from "./rich-editing-contract.ts";
import type { RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type { EditingSessionId } from "../../gui/internal/editing-session-contract.ts";
import type {
  RichTextHtmlNode,
  RichTextFormatCommand,
  RichTextTreePresentation,
  RichTextTreeSelection,
} from "./rich-text-contract.ts";

/** Host preparation is detached; its commit runs only in the mounted lifetime. */
export type PrepareRichEditingHost = (
  value: RichTextTreePresentation,
  signal: AbortSignal,
) => Promise<() => void>;

export type PrepareRichSelection = (
  value: RichWorkerSnapshot,
  signal: AbortSignal,
) => Promise<RichTextTreeSelection>;

export type PrepareRichNodes = (
  snapshot: RichWorkerSnapshot,
  signal: AbortSignal,
) => Promise<readonly RichTextHtmlNode[]>;

/** Mounted shared editing port. The host owns projection/input services; the
 * toolkit owns the worker, editability, generation checks and awaited retirement. */
export interface RichEditingHost {
  readonly session: EditingSessionId;
  open(source: string): Promise<RichWorkerSnapshot>;
  input(command: RichEditingInput): Promise<RichWorkerSnapshot>;
  apply(request: RichEditingRequest): Promise<RichWorkerSnapshot>;
  format(command: RichTextFormatCommand, value?: string): Promise<RichWorkerSnapshot>;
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
  checkpointNodes(prepare: PrepareRichNodes): Promise<readonly RichTextHtmlNode[]>;
  flush(): Promise<RichWorkerSnapshot>;
}
