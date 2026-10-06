import type { RichEditingInput, RichEditingRequest } from "./rich-editing-contract.ts";
import type { RichWorkerSnapshot } from "./rich-editing-contract.ts";
import type { EditingSessionId } from "../../gui/internal/editing-session-contract.ts";
import type { RichTextFormatCommand, RichTextTreePresentation } from "./rich-text-contract.ts";

/** Host preparation is detached; its commit runs only in the mounted lifetime. */
export type PrepareRichEditingHost = (
  value: RichTextTreePresentation,
  signal: AbortSignal,
) => Promise<() => void>;

/** Mounted shared editing port. The host owns projection/input services; the
 * toolkit owns the worker, editability, generation checks and awaited retirement. */
export interface RichEditingHost {
  readonly session: EditingSessionId;
  open(source: string): Promise<RichWorkerSnapshot>;
  input(command: RichEditingInput): Promise<RichWorkerSnapshot>;
  apply(request: RichEditingRequest): Promise<RichWorkerSnapshot>;
  format(command: RichTextFormatCommand, value?: string): Promise<RichWorkerSnapshot>;
  flush(): Promise<RichWorkerSnapshot>;
}
