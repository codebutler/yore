import type { RichScriptFormatState } from "./script-state.ts";
import type { RichDecorationFormatState } from "./decoration-state.ts";
import type { RichParagraphFormatState } from "./paragraph-state.ts";
import type { RichSelectionFragment } from "./clipboard.ts";
import type { RichFontFormatState } from "./font-state.ts";
import type { RichTypingFont } from "../../../platform/renderer/rich-text-style.ts";
import type {
  RichTextLinkInfo,
  RichTextTreeSelection,
} from "../../../platform/renderer/rich-text-contract.ts";
import type { RichEditingCommand, RichEditingInput } from "./session.ts";
import type { EditingState } from "../editing-session-contract.ts";
import type { RichDocumentSnapshot } from "./document.ts";

export interface RichWorkerSnapshot {
  readonly state: EditingState;
  readonly selectionFragment?: RichSelectionFragment;
  readonly typingFont: RichTypingFont;
  readonly scriptFormat: RichScriptFormatState;
  readonly decorationFormat: RichDecorationFormatState;
  readonly fontFormat: RichFontFormatState;
  readonly link: RichTextLinkInfo | null;
  readonly listKind: "UL" | "OL" | null;
  readonly paragraphFormat: RichParagraphFormatState;
  readonly selection: RichTextTreeSelection;
  readonly current: RichDocumentSnapshot;
  readonly presentation: RichDocumentSnapshot;
  readonly undo: readonly string[];
  readonly redo: readonly string[];
}
export type RichWorkerRequest = {
  readonly id: number;
  readonly policyReply: SharedArrayBuffer;
  readonly operation:
    | { readonly type: "open"; readonly source: string }
    | {
        readonly type: "input";
        readonly command: RichEditingInput;
        readonly readOnly: boolean;
      }
    | {
        readonly type: "apply";
        readonly baseRevision: number;
        readonly command: RichEditingCommand;
        readonly readOnly: boolean;
      };
};
export type RichWorkerReply =
  | { readonly type: "policy"; readonly id: number; readonly href: string }
  | {
      readonly type: "result";
      readonly id: number;
      readonly ok: true;
      readonly snapshot: RichWorkerSnapshot;
    }
  | { readonly type: "result"; readonly id: number; readonly ok: false; readonly error: unknown };
