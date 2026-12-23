// Renderer-neutral contract for the retained source-code editor capability.
// Documents, languages, selections, and editing operations cross this seam;
// CodeMirror views, extensions, DOM nodes, CSS, and browser events do not.
import type { ThemeColor } from "./types.ts";

export type CodeEditorLanguage = "markdown" | "html" | "wren" | "json" | "typescript" | null;
export type CodeEditorCollaborationId = string & {
  readonly __codeEditorCollaborationId: unique symbol;
};

/** One named step of the editor's undo history (the History panel). */
export interface CodeEditorHistoryStep {
  /** The step's id (what `jumpTo` names). */
  readonly id: number;
  /** What the step did ("Typing", "Paste", a rename). */
  readonly label: string;
}

/** An editor's undo history: the steps it can undo and redo. */
export interface CodeEditorHistory {
  /** Applied events, oldest first. */
  readonly undo: readonly CodeEditorHistoryStep[];
  /** Undone events, the next redo first. */
  readonly redo: readonly CodeEditorHistoryStep[];
}

/** A place in the text: a line and column, 1-based. */
export interface CodeEditorSelection {
  /** The line, from 1. */
  readonly line: number;
  /** The column, from 1. */
  readonly col: number;
}

/** The main selection's extent, 1-based, `from` before `to` whichever way
 *  it was made; equal when nothing is selected (the caret). */
export interface CodeEditorSelectionRange {
  /** Where it starts. */
  readonly from: CodeEditorSelection;
  /** Where it ends (the same place for a caret). */
  readonly to: CodeEditorSelection;
}

/** One completable member of a symbol — what an editor offers after
 *  `<Symbol>.`. Pure data: the renderer never asks the app to compute a
 *  completion list, so no parsing or app knowledge crosses this seam. */
export interface CodeEditorCompletionMember {
  readonly name: string;
  readonly kind: "property" | "method" | "event";
  readonly detail?: string;
  /** Documentation shown beside the list while this row is highlighted. */
  readonly info?: string;
  /** The scope `types` entry whose members follow `<chain>.<name>.` —
   *  `Forms.Card.` offers Card's members. None: the chain stops here. */
  readonly type?: string;
  /** The `types` entry after `<chain>.<name>(…).` when a call gives back
   *  something else than reading the name — a property's fluent setter
   *  (`b.text("OK").` offers the Button's members). None: `type`. */
  readonly callType?: string;
}

/** 1-based lines from `from` to `to`, inclusive. */
export interface CodeEditorLineRange {
  readonly from: number;
  readonly to: number;
}

/** A top-level completable name — what an editor offers on a bare word. */
export interface CodeEditorCompletionSymbol {
  readonly name: string;
  readonly kind: "object" | "class" | "function";
  readonly detail?: string;
  /** Documentation shown beside the list while this row is highlighted. */
  readonly info?: string;
  readonly members: readonly CodeEditorCompletionMember[];
  /** A `types` entry whose members `<name>.` offers instead of `members`. */
  readonly type?: string;
  /** Only visible on these 1-based lines (a local, a parameter, `this` in
   *  one class). A scoped symbol shadows an unscoped one of its name. */
  readonly lines?: CodeEditorLineRange;
  /** Edits made with the name when it is accepted, in the document as the
   *  scope was computed (a class's `import` line). They must not overlap
   *  the word being completed. */
  readonly additionalEdits?: readonly CodeEditorTextEdit[];
}

/** Members shared by every name of one class, so a scope names them once. */
export interface CodeEditorCompletionType {
  readonly name: string;
  readonly members: readonly CodeEditorCompletionMember[];
  /** The `types` entry a subscript gives (`list[0].` offers a
   *  `List<Control>`'s Control members). None: a subscript stops the chain. */
  readonly element?: string;
}

export interface CodeEditorCompletionScope {
  /** Exact source used to compute positional additionalEdits. When supplied,
   * edit-bearing options are admitted only if this matches the document when
   * the scope arrives. Static vocabularies without positional edits may omit it. */
  readonly sourceDocument?: string;
  readonly symbols: readonly CodeEditorCompletionSymbol[];
  readonly types?: readonly CodeEditorCompletionType[];
}

/** One value a place in the text takes: an argument's literal (`"left"`),
 *  a record's key. */
export interface CodeEditorContextOption {
  /** The value as the list shows it. */
  readonly label: string;
  /** What accepting it writes, when not the label (`"title": `). */
  readonly apply?: string;
  /** Whether it is a value an argument takes or a record key. */
  readonly kind: "value" | "key";
  /** A dim note beside the label (its type). */
  readonly detail?: string;
}

/** Completions the app worked out for ONE place: the values an argument
 *  takes where the caret is. They are offered from 1-based `line`/`col`
 *  (where the word being completed starts: after the quote, inside a
 *  string) while the caret stays on that line past it with only a word
 *  typed — inside a string literal too, where the vocabulary scope offers
 *  nothing. The app pushes a new value as the caret moves; null offers none. */
export interface CodeEditorContextCompletion {
  /** The 1-based line the completed word starts on. */
  readonly line: number;
  /** The 1-based column the completed word starts at. */
  readonly col: number;
  /** The place is inside a string literal: the typed word has no quote. */
  readonly inString: boolean;
  /** Only these; otherwise they lead the scope's own names. */
  readonly exclusive: boolean;
  /** The values offered. */
  readonly options: readonly CodeEditorContextOption[];
}

/** A marker in the gutter plus a squiggle under a span of one line, its
 *  message shown when the pointer rests on either. `line` is 1-BASED (Wren's
 *  convention, and every compiler's); `col`/`endCol` (1-based, end exclusive)
 *  narrow the squiggle to a span of it — absent, it underlines the line's
 *  text. The renderer converts to character offsets and CLAMPS to the live
 *  document, so a diagnostic left over from a run against longer source can
 *  never address past the end. */
export interface CodeEditorDiagnostic {
  /** The 1-based line it marks. */
  readonly line: number;
  /** The 1-based column its squiggle starts at (absent: the line's text). */
  readonly col?: number;
  /** The 1-based column its squiggle ends before. */
  readonly endCol?: number;
  /** What is wrong, shown when the pointer rests on it. */
  readonly message: string;
  /** How bad it is: "error", "warning" or "info". */
  readonly severity: "error" | "warning" | "info";
}

/** A value shown beside an expression the pointer rests on (a debugger's
 *  data tip). `line`/`col` are the 1-based start of the expression the
 *  editor reported in its hover; a tip for any other place is not shown. */
export interface CodeEditorDataTip {
  /** The 1-based line of the expression it describes. */
  readonly line: number;
  /** The 1-based column the expression starts at. */
  readonly col: number;
  /** The value shown. */
  readonly text: string;
  /** A second paragraph under `text` (documentation under a signature). */
  readonly detail?: string;
  /** A link at the foot of the tip, by its label ("Open in Help"). A click
   *  reports a data-tip-link event; the app knows which tip it showed. */
  readonly link?: string;
}

/** One parameter of a signature: where it is written in the label
 *  (`[start, end)` string offsets), so the one being typed can be marked. */
export interface CodeEditorSignatureParameter {
  /** Where the parameter starts in the signature's label (a string offset). */
  readonly start: number;
  /** Where the parameter ends in the label (exclusive). */
  readonly end: number;
}

/** One way to call something: `every(ms: num, fn: Fn) → TimerHandle`. */
export interface CodeEditorSignature {
  /** The signature as written (`every(ms: num, fn: Fn) → TimerHandle`). */
  readonly label: string;
  /** Where each parameter is written in the label. */
  readonly parameters: readonly CodeEditorSignatureParameter[];
  /** A paragraph under the list while this signature is the active one. */
  readonly documentation?: string;
}

/** Signature help: the ways to call what the caret is inside (every
 *  overload), which one the arguments written so far match, and the
 *  parameter being typed. The app decides all three; the renderer only
 *  draws them, in a popup that hangs from `line`/`col` (1-based — the
 *  call's opening parenthesis) and, like completion's list, stays inside
 *  the editor's box. */
export interface CodeEditorSignatureHelp {
  /** The 1-based line of the call's opening parenthesis. */
  readonly line: number;
  /** The 1-based column of the call's opening parenthesis. */
  readonly col: number;
  /** Every way to call it. */
  readonly signatures: readonly CodeEditorSignature[];
  /** Which signature the arguments written so far match. */
  readonly active: number;
  /** In the active signature; -1 when the argument is past its last. */
  readonly activeParameter: number;
}

/** One occurrence of the symbol under the caret (document highlight):
 *  1-based line and columns, the end exclusive. A `declaration` is drawn
 *  differently from a use; a `write` is an assignment. */
export interface CodeEditorHighlight {
  /** The 1-based line of the occurrence. */
  readonly line: number;
  /** The 1-based column it starts at. */
  readonly col: number;
  /** The 1-based column it ends before. */
  readonly endCol: number;
  /** Whether it is the declaration, a write or a read. */
  readonly kind: "declaration" | "write" | "read";
}

/** What a classified name is (semantic colouring). */
export type CodeEditorSemanticType =
  | "class"
  | "method"
  | "property"
  | "field"
  | "parameter"
  | "variable"
  | "object"
  | "module"
  | "type";

/** How a classified name is drawn beyond its type: its declaration, the
 *  class side, the library's, the host's (a generated binding, a `foreign`
 *  member), imported, deprecated. */
export type CodeEditorSemanticModifier =
  | "declaration"
  | "static"
  | "library"
  | "binding"
  | "imported"
  | "deprecated";

/** One classified name: 1-based line and columns, the end exclusive. The
 *  renderer draws it over the syntax colouring; the app decides what it is. */
export interface CodeEditorSemanticToken {
  /** The 1-based line of the name. */
  readonly line: number;
  /** The 1-based column it starts at. */
  readonly col: number;
  /** The 1-based column it ends before. */
  readonly endCol: number;
  /** What the name is (a class, a method, a field…). */
  readonly type: CodeEditorSemanticType;
  /** How it is drawn beyond its type (declaration, static, library…). */
  readonly modifiers: readonly CodeEditorSemanticModifier[];
}

/** A label drawn in the text that is not part of it, at a 1-based place:
 *  a parameter's name before an argument (`parameter`, `path:`), a
 *  variable's class after its name (`type`, `: Date`). It never becomes
 *  text: copying, the caret and the document skip it. */
export interface CodeEditorInlayHint {
  /** The 1-based line it is drawn on. */
  readonly line: number;
  /** The 1-based column it is drawn before. */
  readonly col: number;
  /** A parameter's name before an argument, or a variable's type after it. */
  readonly kind: "parameter" | "type";
  /** The text drawn. */
  readonly label: string;
  /** Double-clicking the hint writes this into the text at its place, as
   *  one ordinary edit (a type hint's annotation); absent, the hint is only
   *  drawn. */
  readonly insert?: string;
}

/** A replacement of one span of the document, 1-BASED lines and columns
 *  (the end is exclusive). A rename's edits are a list of these. */
export interface CodeEditorTextEdit {
  readonly line: number;
  readonly col: number;
  readonly endLine: number;
  readonly endCol: number;
  readonly text: string;
}

/** Resolve one atomic batch against the original document. The mounted editor
 * supplies its indexed line lookup; detached configuration supplies a string lookup. */
export function resolveCodeEditorEdits(
  edits: readonly CodeEditorTextEdit[],
  offsetAt: (line: number, col: number) => number,
): { from: number; to: number; text: string }[] {
  const spans = edits
    .map((edit) => {
      if (![edit.line, edit.col, edit.endLine, edit.endCol].every(Number.isInteger))
        throw new Error("Invalid or overlapping editing changes");
      return {
        from: offsetAt(edit.line, edit.col),
        to: offsetAt(edit.endLine, edit.endCol),
        text: edit.text,
      };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);
  let end = -1;
  for (const span of spans) {
    if (
      !Number.isInteger(span.from) ||
      !Number.isInteger(span.to) ||
      span.from < 0 ||
      span.to < span.from ||
      span.from < end
    )
      throw new Error("Invalid or overlapping editing changes");
    end = span.to;
  }
  return spans;
}

/** Apply non-overlapping edits in their original-coordinate order. */
export function applyCodeEditorEdits(
  document: string,
  edits: readonly CodeEditorTextEdit[],
): string {
  const starts = [0];
  for (let i = 0; i < document.length; i++) if (document.charCodeAt(i) === 10) starts.push(i + 1);
  const spans = resolveCodeEditorEdits(edits, (line, col) => {
    const index = Math.max(1, Math.min(starts.length, line)) - 1;
    const from = starts[index];
    if (from === undefined)
      throw new RangeError(`Editor line ${String(line)} is outside the document`);
    const nextStart = starts[index + 1];
    let end = nextStart === undefined ? document.length : nextStart - 1;
    if (nextStart !== undefined && end > from && document.charAt(end - 1) === "\r") end--;
    return from + Math.max(0, Math.min(end - from, col - 1));
  });
  const chunks: string[] = [];
  let end = 0;
  for (const span of spans) {
    chunks.push(document.slice(end, span.from), span.text);
    end = span.to;
  }
  chunks.push(document.slice(end));
  return chunks.join("");
}

/** A ▶ in the run gutter beside a test, tinted by its last result. */
export interface CodeEditorTestMark {
  /** The 1-based line the ▶ sits on. */
  readonly line: number;
  /** The test's last result: not run, passed, failed, skipped, or a new snapshot. */
  readonly status: "none" | "pass" | "fail" | "skip" | "new";
}

/** A run mark's ▶ is tinted by the test's last result, in both renderers. */
export const CODE_EDITOR_TEST_MARK_COLORS = {
  none: { token: "foreground", opacity: 0.5 },
  pass: { token: "success", opacity: 1 },
  fail: { token: "danger", opacity: 1 },
  skip: { token: "foreground", opacity: 0.35 },
  new: { token: "accent", opacity: 1 },
} as const satisfies Record<CodeEditorTestMark["status"], ThemeColor>;

/** Decoration colors shared by the DOM and Skia code-editor projections. */
export const CODE_EDITOR_MARK_LOOK = {
  bookmark: { token: "accent", opacity: 0.12 },
  search: { token: "accent", opacity: 0.12 },
  selection: { token: "accent", opacity: 0.25 },
  inlayBackground: { token: "accent", opacity: 0.12 },
  inlayOpacity: 0.6,
} as const;

/** A foldable region: `from` is the line that stays visible (a member's
 *  header), `to` its last line, both 1-BASED. A last line that ends in a
 *  closing bracket keeps that bracket visible (`foo() {…}`). */
export interface CodeEditorFoldRange {
  /** The 1-based line that stays visible (the header). */
  readonly from: number;
  /** The 1-based last line it folds. */
  readonly to: number;
}

/** The expression under the pointer: a name or a dotted chain of names up to
 *  the word the pointer is on (`text1.text`, `this.count`, `_total`), with
 *  the 1-based line and column it starts at. */
export interface CodeEditorHover {
  /** The expression under the pointer (a dotted chain up to the word). */
  readonly expression: string;
  /** Its line, from 1. */
  readonly line: number;
  /** Its column, from 1. */
  readonly col: number;
}

export interface CodeEditorState {
  readonly document: string;
  /** How many documents the program has written. An edit made in the editor
   *  keeps the count, so a state that crossed a thread (an app worker's) says
   *  whether its `document` is a write or only the sender's copy, which may be
   *  older than what the user has typed since. */
  readonly documentWrites: number;
  readonly language: CodeEditorLanguage;
  readonly readOnly: boolean;
  /** Show the line-number gutter. Off by default: prose editors (Text, Weave's
   * Markdown pages) read better without it; code editors opt in. */
  readonly lineNumbers: boolean;
  /** Soft-wrap long lines at the editor's width. Off by default: a code
   *  editor scrolls long lines horizontally, as every IDE does; an editor
   *  that shows prose (Text's Word Wrap) opts in. */
  readonly wrap: boolean;
  /** Completion vocabulary, or null for no completion at all. */
  readonly completions: CodeEditorCompletionScope | null;
  /** Completions for the place the caret is (an argument's values), or
   *  null (the default: none). */
  readonly contextCompletions: CodeEditorContextCompletion | null;
  /** Current markers. Empty (the default) shows no lint gutter at all, so an
   *  editor that never diagnoses is pixel-identical to one without them. */
  readonly diagnostics: readonly CodeEditorDiagnostic[];
  /** 1-based lines that get a thin rule drawn above them (procedure
   *  separators). Clamped to the live document like diagnostics; empty (the
   *  default) draws nothing. */
  readonly separators: readonly number[];
  /** 1-based lines carrying a breakpoint, or null for no breakpoint gutter at
   *  all (the default: an editor that never debugs stays pixel-identical).
   *  An empty list shows the gutter with no marks, so lines can be clicked. */
  readonly breakpoints: readonly number[] | null;
  /** How many breakpoint lists the program has written, as `documentWrites`
   *  counts documents: a list that an edit moved keeps the count. */
  readonly breakpointWrites: number;
  /** Run marks (a ▶ beside each test, tinted by its last result), or null
   *  for no run gutter at all (the default: an editor without tests stays
   *  pixel-identical). An empty list keeps the gutter with no marks. */
  readonly testMarks: readonly CodeEditorTestMark[] | null;
  /** 1-based line where a stopped program will resume, highlighted in the
   *  text and marked in the breakpoint gutter; null when none. Clamped to the
   *  live document like diagnostics. */
  readonly executionLine: number | null;
  /** Report the expression the pointer rests on (hover events), so an app
   *  can answer with a data tip. Off by default. */
  readonly dataTips: boolean;
  /** The tip to show for the last reported hover, or null for none. */
  readonly dataTip: CodeEditorDataTip | null;
  /** Regions that can be folded, or null for no fold gutter at all (the
   *  default: an editor that never folds stays pixel-identical). Clamped to
   *  the live document; a range of one line folds nothing. */
  readonly foldRanges: readonly CodeEditorFoldRange[] | null;
  /** The signature popup, or null (the default: none). */
  readonly signatureHelp: CodeEditorSignatureHelp | null;
  /** Marked occurrences of the symbol under the caret. Empty (the default)
   *  draws nothing. Marks follow the text until the next list replaces
   *  them; offsets clamp to the live document. */
  readonly highlights: readonly CodeEditorHighlight[];
  /** Classified names, drawn over the syntax colouring. Empty (the
   *  default) draws nothing, so an editor without a language service stays
   *  pixel-identical. Like highlights, they follow edits until the next
   *  list replaces them; offsets clamp to the live document. */
  readonly semanticTokens: readonly CodeEditorSemanticToken[];
  /** Inlay hints. Empty (the default) draws nothing; they follow edits
   *  until the next list replaces them. */
  readonly inlayHints: readonly CodeEditorInlayHint[];
  /** 1-based lines with a lightbulb (code actions are offered there), or
   *  null for no lightbulb gutter at all (the default: an editor without
   *  code actions stays pixel-identical). An empty list keeps the gutter
   *  with no marks, so the text does not shift as lightbulbs come and go. */
  readonly codeActions: readonly number[] | null;
  /** A command line (a REPL prompt): Enter reports a submit instead of
   *  breaking the line (Shift+Enter breaks it), and Up on the first line or
   *  Down on the last reports a history step instead of moving the caret.
   *  An open completion list keeps Enter and the arrows. Off by default. */
  readonly commandLine: boolean;
  /** Let the containing widget paint the editor surface. */
  readonly transparentBackground: boolean;
  /** Text shown while the document is empty, or null (the default). */
  readonly placeholder: string | null;
  readonly collaboration: CodeEditorCollaborationId | null;
}

export type CodeEditorAction =
  | { readonly type: "read-document" }
  | { readonly type: "read-selection" }
  /** The main selection's extent (`range` result). */
  | { readonly type: "read-selection-range" }
  /** The selected text when it is on one line, else the expression at the
   *  caret (as a hover reports one); "" when there is none. */
  | { readonly type: "read-expression" }
  /** Where the caret is drawn, in the page's client coordinates (what a
   *  right-click reports), or null while it is not laid out. */
  | { readonly type: "read-caret-bounds" }
  | { readonly type: "set-document"; readonly document: string }
  | { readonly type: "insert-at-cursor"; readonly text: string }
  /** Text the user typed that a handler looked at first: an edit of theirs. */
  | { readonly type: "type-text"; readonly text: string }
  | {
      readonly type: "insert-at-end";
      readonly text: string;
      readonly cursorOffset: number | null;
    }
  | { readonly type: "append-line"; readonly text: string }
  | { readonly type: "replace-all"; readonly text: string }
  /** Replace spans of the document in ONE transaction — one undo step
   *  (named `label` in the history), counted as the user's edit. The caret,
   *  bookmarks, folds and breakpoints follow the text, as with typing. */
  | {
      readonly type: "apply-edits";
      readonly edits: readonly CodeEditorTextEdit[];
      readonly label: string | null;
    }
  | { readonly type: "can-undo" }
  /** The undo history's step names, applied and undone (History panel). */
  | { readonly type: "read-history" }
  /** Name the history step of the next document change. */
  | { readonly type: "label-next-edit"; readonly label: string }
  | { readonly type: "can-redo" }
  | { readonly type: "undo" }
  | { readonly type: "redo" }
  | { readonly type: "focus" }
  /** Put the caret at a 1-based line/column (clamped) and scroll it into
   *  view. Applied once the editor exists if it has not mounted yet. */
  | { readonly type: "set-selection"; readonly line: number; readonly col: number }
  /** Bookmarks live with the editor's text and follow its edits; replacing
   *  the whole document clears them. */
  | { readonly type: "toggle-bookmark" }
  | { readonly type: "next-bookmark" }
  | { readonly type: "previous-bookmark" }
  | { readonly type: "clear-bookmarks" }
  | { readonly type: "count-bookmarks" }
  /** Fold every innermost foldable range, or unfold everything. */
  | { readonly type: "fold-all" }
  | { readonly type: "unfold-all" }
  /** Close the completion list; true when one was open. */
  | { readonly type: "close-completion" }
  | { readonly type: "open-search" }
  | { readonly type: "find-next" }
  | { readonly type: "find-previous" };

export type CodeEditorResult =
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "number"; readonly value: number }
  | { readonly type: "selection"; readonly value: CodeEditorSelection }
  | { readonly type: "range"; readonly value: CodeEditorSelectionRange }
  | { readonly type: "history"; readonly value: CodeEditorHistory }
  | { readonly type: "bounds"; readonly value: CodeEditorBounds | null };

/** A box in the page's client coordinates. */
export interface CodeEditorBounds {
  /** The left edge, in desktop pixels. */
  readonly left: number;
  /** The top edge. */
  readonly top: number;
  /** The right edge. */
  readonly right: number;
  /** The bottom edge. */
  readonly bottom: number;
}
