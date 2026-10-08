import type { CodeEditorBounds } from "./code-editor-contract.ts";
import type { EditingPresentation } from "./editing-contract.ts";

/** Accepted editor state and measured anchors. No native popup or field peers. */
export interface EditorChrome {
  readonly session: EditingPresentation["session"];
  readonly search: Omit<EditingPresentation["search"], "matches"> & { readonly matchCount: number };
  readonly goToLine: EditingPresentation["goToLine"];
  readonly completion: EditingPresentation["completion"];
  readonly signatureHelp: EditingPresentation["signatureHelp"];
  readonly dataTip: EditingPresentation["dataTip"];
  readonly focused: boolean;
  readonly space: CodeEditorBounds;
  readonly caret: CodeEditorBounds;
  readonly signature: CodeEditorBounds | null;
  readonly tip: CodeEditorBounds | null;
}
