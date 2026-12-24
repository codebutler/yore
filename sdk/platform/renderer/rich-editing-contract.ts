import type {
  EditingSessionId,
  EditingState,
  EditingSelection,
} from "../../gui/internal/editing-session-contract.ts";
import type { ThemeColor } from "./types.ts";
import type {
  RichTextChange,
  RichTextHistory,
  RichTextHistoryStep,
  RichTextTreeNode,
  RichTextTreePoint,
  RichTextTreeSelection,
  RichTextLinkInfo,
} from "./rich-text-contract.ts";

// Pure editing data contract: renderer import graphs must not reach parsers or
// document mutation implementations merely to name inputs and worker receipts.
export type RichFontChoice = { readonly family: string } | { readonly size: number };
export type RichParagraphTag =
  | "P"
  | "DIV"
  | "PRE"
  | "BLOCKQUOTE"
  | "H1"
  | "H2"
  | "H3"
  | "H4"
  | "H5"
  | "H6";
type ReplaceCommand = {
  readonly baseRevision: number;
  readonly label: string;
  readonly range: { readonly from: number; readonly to: number };
  readonly caret?: RichTextTreePoint;
  readonly content:
    | { readonly type: "text" | "paste-text"; readonly text: string }
    | { readonly type: "html"; readonly html: string };
};
type MarkCommand = {
  readonly baseRevision: number;
  readonly label: string;
  readonly range: { readonly from: number; readonly to: number };
  readonly mark: "bold" | "italic" | "underline" | "strikeThrough" | "subscript" | "superscript";
  readonly enabled: boolean;
};
export type RichEditingCommand =
  | { readonly type: "read" }
  | {
      readonly type: "set-embed-layout";
      readonly layout: "left" | "right" | "inline";
      readonly range: { readonly from: number; readonly to: number };
    }
  | {
      readonly type: "replace-embed";
      readonly html: string;
      readonly range: { readonly from: number; readonly to: number };
    }
  | {
      readonly type: "insert-inline";
      readonly html: string;
      readonly range?: { readonly from: number; readonly to: number };
    }
  | {
      readonly type: "format-script";
      readonly mark: "subscript" | "superscript";
      readonly enabled?: boolean;
    }
  | {
      readonly type: "format-decoration";
      readonly mark: "underline" | "strikeThrough";
      readonly enabled?: boolean;
    }
  | { readonly type: "text-color"; readonly color: ThemeColor }
  | {
      readonly type: "typing-mark";
      readonly mark: "underline" | "strikeThrough" | "subscript" | "superscript";
      readonly enabled: boolean;
    }
  | { readonly type: "font-choice"; readonly choice: RichFontChoice }
  | {
      readonly type: "set-link";
      readonly range: { readonly from: number; readonly to: number };
      readonly href: string | null;
      readonly text?: string;
    }
  | { readonly type: "toggle-list"; readonly kind: "UL" | "OL" }
  | { readonly type: "outdent-list" }
  | { readonly type: "indent-list" }
  | { readonly type: "remove-list" }
  | { readonly type: "create-list"; readonly kind: "UL" | "OL" }
  | { readonly type: "align-block"; readonly alignment: "left" | "center" | "right" | "justify" }
  | { readonly type: "format-block"; readonly tag: RichParagraphTag }
  | { readonly type: "receive-document"; readonly source: string }
  | {
      readonly type: "receive-tree";
      readonly root: RichTextTreeNode;
      readonly adoptEquivalentStructure?: boolean;
    }
  /** What others changed, made where it is. Taken while text is composed too,
   * when it does not reach a paragraph that is composed in. */
  | ({ readonly type: "receive-change" } & RichTextChange)
  | { readonly type: "load-document"; readonly source: string }
  | { readonly type: "load-tree"; readonly root: RichTextTreeNode }
  | { readonly type: "read-selection-fragment" }
  | { readonly type: "cut-selection" }
  | {
      readonly type: "paste";
      readonly content: ReplaceCommand["content"];
      /** Where it lands; the selection when absent (the paste key). A Paste
       *  command names the range it read, and both take one normalization. */
      readonly range?: { readonly from: number; readonly to: number };
    }
  /** Drag and drop of the selection to offset `target` (a copy leaves it). */
  | { readonly type: "move-selection"; readonly target: number; readonly copy: boolean }
  | { readonly type: "typing-font"; readonly mark: "bold" | "italic"; readonly enabled?: boolean }
  | { readonly type: "format-font"; readonly mark: "bold" | "italic"; readonly enabled?: boolean }
  | { readonly type: "insert-text"; readonly text: string }
  | { readonly type: "delete"; readonly direction: -1 | 1 }
  | { readonly type: "break"; readonly kind: "paragraph" | "line" }
  | {
      readonly type: "preedit";
      readonly text: string;
      readonly start: number;
      readonly length: number;
    }
  | { readonly type: "commit-composition"; readonly text?: string }
  | { readonly type: "cancel-composition" }
  | { readonly type: "select"; readonly selection: EditingSelection }
  | { readonly type: "select-tree"; readonly selection: RichTextTreeSelection }
  | ({ readonly type: "replace" } & Omit<ReplaceCommand, "baseRevision">)
  | {
      readonly type: "replace-ranges";
      readonly ranges: readonly { readonly from: number; readonly to: number }[];
      readonly text: string;
    }
  | ({ readonly type: "mark" } & Omit<MarkCommand, "baseRevision">)
  /** The next letter begins a step of its own. The answer names the step the
   * last edit before this is in. */
  | { readonly type: "end-step" }
  | { readonly type: "undo" | "redo" };

/** Immediate host intentions, interpreted at the caret left by preceding input.
 * Paste here means bytes already captured synchronously by the host event.
 * Positions and results of asynchronous work must use RichEditingRequest. */
export type RichEditingInput = Extract<
  RichEditingCommand,
  {
    type:
      | "toggle-list"
      | "outdent-list"
      | "indent-list"
      | "remove-list"
      | "create-list"
      | "align-block"
      | "format-block"
      | "format-script"
      | "format-decoration"
      | "typing-mark"
      | "text-color"
      | "font-choice"
      | "format-font"
      | "break"
      | "delete"
      | "insert-text"
      | "paste"
      | "preedit"
      | "commit-composition"
      | "cancel-composition"
      | "end-step"
      | "undo"
      | "redo";
  }
>;

/** Commands carry the exact mounted owner and document revision that produced
 * them. Async clipboard/geometry work must retain both through its await. */
export interface RichEditingRequest {
  readonly session: EditingSessionId;
  readonly baseRevision: number;
  readonly command: RichEditingCommand;
}

export interface RichTypingFont {
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikeThrough?: boolean;
  readonly subscript?: boolean;
  readonly superscript?: boolean;
  readonly family?: string;
  readonly size?: number;
  readonly color?: ThemeColor;
}
export interface RichDocumentSnapshot {
  /** Persistence source. On initial load and undo to it this remains exactly
   * the input string. Hosts render root/html, never this unsanitized source. */
  readonly source: string;
  readonly html: string;
  readonly root: RichTextTreeNode;
  readonly selection: EditingSelection;
  /** Exact host boundaries when flat offsets cannot distinguish empty containers. */
  readonly treeSelection?: RichTextTreeSelection;
}
export interface RichSelectionFragment {
  readonly root: RichTextTreeNode;
  /** Text in the editing protocol's UTF-16 offset space, not rendered TSV. */
  readonly offsetText: string;
  readonly revision: number;
}
interface RichScriptFormatState {
  readonly subscript: boolean | null;
  readonly superscript: boolean | null;
}
interface RichDecorationFormatState {
  readonly underline: boolean | null;
  readonly strikeThrough: boolean | null;
}
interface RichFontFormatState {
  readonly bold: boolean | null;
  readonly italic: boolean | null;
}
interface RichParagraphFormatState {
  readonly tag: RichParagraphTag | null;
  readonly alignment: "left" | "center" | "right" | "justify" | null;
}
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
  /** The number of the tree in `current`: another whenever that tree is. */
  readonly at: number;
  /** The selection in `current`; `selection` is the one in `presentation`. */
  readonly currentSelection: RichTextTreeSelection;
  readonly current: RichDocumentSnapshot;
  readonly presentation: RichDocumentSnapshot;
  readonly history: RichTextHistory;
  /** The step the last edit is in, also when `history` was started again. */
  readonly step: RichTextHistoryStep | null;
  readonly undo: readonly string[];
  readonly redo: readonly string[];
}
