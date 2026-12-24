import type { EditorKeyboardPlatform } from "./editor-key.ts";

/** Expected invalidation of a prepared navigation snapshot, not a worker failure. */
export class EditingNavigationCancelled extends Error {
  override readonly name = "AbortError";
}

export interface EditingPointerRun {
  readonly from: number;
  readonly to: number;
  readonly level: number;
}
/** Closed input values for shared plain-text editing. Hosts shape and hit-test
 * text; the mounted toolkit session owns mutations, selection and history. */
import type {
  EditingSessionId,
  EditingState,
  EditingSelection,
  EditingReplacementRequest,
  EditingReplacementAck,
} from "../../gui/internal/editing-session-contract.ts";
import type {
  CodeEditorAction,
  CodeEditorResult,
  CodeEditorBounds,
  CodeEditorHover,
  CodeEditorDataTip,
} from "./code-editor-contract.ts";
import type { EventModifiers, TextRangeState } from "./types.ts";
import type { EditorInlineHint } from "../../gui/internal/editor-decorations.ts";
import type { EditorDiagnostic } from "../../gui/internal/editor-annotations.ts";
import type { EditorSearchInput, EditorSearchState } from "../../gui/internal/editor-search.ts";
import type { EditorCompletion } from "../../gui/internal/editor-completion.ts";
import type { EditorFold } from "../../gui/internal/editor-folds.ts";
import type { EditorLineMarker } from "../../gui/internal/editor-line-markers.ts";
import type {
  RemoteEditingSelection,
  CollaborationEdits,
} from "../../gui/internal/text-collaboration-contract.ts";

export type EditingInput =
  | { readonly type: "accept-inlay"; readonly document: string; readonly hint: EditorInlineHint }
  | {
      readonly type: "go-to-line";
      readonly revision?: number;
      readonly text?: string;
      readonly action: "open" | "submit" | "close";
    }
  | { readonly type: "search-ready" }
  | { readonly type: "syntax-ready" }
  | { readonly type: "indent-ready" }
  | { readonly type: "hover"; readonly offset: number | null }
  | { readonly type: "data-tip-link" }
  | {
      readonly type: "gutter";
      readonly kind: "breakpoint" | "action" | "test";
      readonly offset: number;
      readonly bounds: CodeEditorBounds;
    }
  | { readonly type: "fold"; readonly from: number }
  | {
      readonly type: "completion";
      readonly action: "accept" | "select" | "close";
      readonly index?: number;
    }
  | { readonly type: "search"; readonly input: EditorSearchInput }
  | { readonly type: "read" }
  | { readonly type: "replacement"; readonly request: EditingReplacementRequest }
  | { readonly type: "remote"; readonly edits: CollaborationEdits }
  | { readonly type: "focus"; readonly focused: boolean }
  | { readonly type: "command"; readonly action: CodeEditorAction }
  | {
      readonly type: "text";
      readonly text: string;
      readonly label?: string;
      readonly source?: "paste";
    }
  | {
      readonly type: "reconcile";
      readonly base: string;
      readonly edit: { readonly from: number; readonly to: number; readonly text: string };
      readonly selection: EditingSelection;
    }
  | {
      readonly type: "preedit";
      readonly text: string;
      readonly start: number;
      readonly length: number;
    }
  | { readonly type: "cancel-composition" }
  | { readonly type: "select"; readonly anchor: number; readonly focus: number }
  | {
      readonly type: "select-ranges";
      readonly ranges: readonly EditingSelection[];
      readonly primary: number;
    }
  | {
      readonly type: "pointer";
      /** `context`: a right press, which moves the caret there unless it is
       *  inside the selection, since what its menu does acts on the caret. */
      readonly phase: "down" | "move" | "up" | "cancel" | "context";
      readonly bidi?: EditingSelection["bidi"];
      readonly clicks?: number;
      readonly rectangular?: boolean;
      /** Columns beyond a short line's end, measured by the host. */
      readonly extraColumns?: number;
      readonly offset: number;
      readonly extend: boolean;
      readonly add: boolean;
    }
  | {
      readonly type: "key";
      readonly platform?: EditorKeyboardPlatform;
      readonly key: string;
      readonly modifiers: EventModifiers;
      readonly visual?: readonly {
        readonly up: number;
        readonly down: number;
        readonly start: number;
        readonly end: number;
        readonly cursorAbove?: number | null;
        readonly cursorBelow?: number | null;
        readonly pageUp: number;
        readonly pageDown: number;
        readonly x: number;
      }[];
    }
  | { readonly type: "copy" }
  | { readonly type: "cut" };

export type EditingClipboardRequest =
  | { readonly action: "copy" | "cut"; readonly text: string }
  | { readonly action: "paste" };

export interface EditingRequest {
  readonly session?: EditingSessionId;
  readonly input: EditingInput;
}

export interface EditingPresentation {
  readonly hover: CodeEditorHover | null;
  readonly hoverChanged: boolean;
  readonly dataTip: (CodeEditorDataTip & { readonly offset: number }) | null;
  readonly lineMarkers: readonly EditorLineMarker[];
  readonly movedBreakpoints: readonly number[] | null;
  readonly folds: readonly EditorFold[];
  readonly hiddenFolds: readonly EditorFold[];
  readonly completion: EditorCompletion | null;
  readonly completionChanged: boolean;
  /** Application intents emitted once by this input, never by a presentation read. */
  readonly intent:
    | { readonly type: "submit"; readonly document: string }
    | { readonly type: "history"; readonly direction: "previous" | "next" }
    | { readonly type: "breakpoint"; readonly line: number }
    | { readonly type: "action"; readonly line: number; readonly bounds: CodeEditorBounds }
    | { readonly type: "test"; readonly line: number; readonly bounds: CodeEditorBounds }
    | { readonly type: "data-tip-link"; readonly line: number; readonly col: number }
    | null;
  readonly goToLine: { readonly revision: number; readonly text: string } | null;
  readonly search: EditorSearchState & { readonly focusRevision: number };
  readonly session: EditingSessionId;
  readonly state: EditingState;
  readonly selections: readonly EditingSelection[];
  readonly primarySelection: number;
  readonly bookmarks: readonly number[];
  readonly signatureHelp: {
    readonly offset: number;
    readonly text: string;
    readonly ranges: readonly TextRangeState[];
  } | null;
  /** Ordered, disjoint ranges after syntax and service overlays are merged. */
  readonly syntax: readonly TextRangeState[];
  readonly syntaxPending?: boolean;
  readonly diagnostics: readonly EditorDiagnostic[];
  readonly activeLines: readonly { readonly from: number; readonly to: number }[];
  readonly brackets: readonly { readonly offset: number; readonly matched: boolean }[];
  readonly inlayHints: readonly EditorInlineHint[];
  readonly preferredVisualX: readonly number[] | null;
  /** A command may reveal a secondary selection without changing the primary. */
  readonly revealOffset?: number | null;
  /** Async commands request a reveal even when a host next observes them through read. */
  readonly revealRevision?: number;
  /** Authored debugger navigation; retained until superseded, consumed once by each host. */
  readonly executionReveal?: { readonly revision: number; readonly offset: number } | null;
  readonly remoteSelections: readonly RemoteEditingSelection[];
  /** Preedit is presentation-only; persistence sees committed text only. */
  readonly document: string;
  readonly handled: boolean;
  readonly changed: boolean;
  readonly selectionChanged: boolean;
  readonly userEdit: boolean;
  /** The input was refused, with nothing changed: it would have left lines too
   *  long for a host that lays each out whole. */
  readonly linesTooLong?: true;
  readonly result: CodeEditorResult | null;
  /** A clipboard chord the session recognized in this key input, for the
   *  projection to carry out with its host's clipboard
   *  (`fulfilEditingClipboard`). Copy and cut carry the selected text; a cut
   *  removes it only once the host took it. Absent for anything else. */
  readonly clipboard?: EditingClipboardRequest | null;
  /** Last accepted whole-document replacement; stable across typing and remote edits. */
  readonly replacementIdentity: EditingReplacementRequest["request"] | null;
  readonly replacementAcknowledgment: EditingReplacementAck | null;
}
