// Retained source-code editor capability. A shared editing session owns behavior;
// DOM and native projections consume its document-shaped state.

import { flagLog } from "../../../platform/perf-debug.ts";
import { EditorChromeWidgets } from "./editor-chrome-widgets.ts";
import type { KeyInput } from "../../../platform/keyboard.ts";

import type { Bounds } from "../floating-layer.ts";
import type {
  CodeEditorAction,
  CodeEditorCollaborationId,
  CodeEditorCompletionScope,
  CodeEditorDataTip,
  CodeEditorDiagnostic,
  CodeEditorFoldRange,
  CodeEditorHighlight,
  CodeEditorHistory,
  CodeEditorInlayHint,
  CodeEditorSemanticToken,
  CodeEditorHover,
  CodeEditorLanguage,
  CodeEditorResult,
  CodeEditorBounds,
  CodeEditorSelection,
  CodeEditorSelectionRange,
  CodeEditorContextCompletion,
  CodeEditorSignatureHelp,
  CodeEditorState,
  CodeEditorTestMark,
  CodeEditorTextEdit,
} from "../../../platform/renderer/types.ts";
import { applyCodeEditorEdits } from "../../../platform/renderer/code-editor-contract.ts";
import { Style } from "../style.ts";
import { uncaptured } from "../listeners.ts";
import { Widget, accentColor, type EditOperation } from "./widget.ts";
import {
  claimEditingKeys,
  performSessionEdit,
  sessionEditOperations,
  textEditsChanged,
  watchTextEdits,
} from "../edit-operations.ts";
import { editorKeyDefault } from "../text-keys.ts";

/** The editor's line box (13px at line-height 1.5), its content padding (12px
 *  top and bottom) and a 1px frame top and bottom: what `fitContent` sizes
 *  to. The same face metrics the Console's prompt grows by. */
const FIT_LINE = 19.5;
const FIT_PAD = 24 + 2;
/** A command line's line box (13px at line-height 1.5) and its padding plus
 *  the 1px border, top and bottom; it grows with its lines up to
 *  COMMAND_MAX_ROWS, then scrolls. */
const COMMAND_LINE = 19.5;
const COMMAND_PAD = 6 + 2;
const COMPACT_COMMAND_LINE = 18;
const COMPACT_COMMAND_PAD = 4;
const COMMAND_MAX_ROWS = 6;

/**
 * A code editor: syntax colouring, bracket closing, find and replace, folding,
 * bookmarks and completion, in the desktop's code face. Every field that
 * edits code is one.
 *
 * @example
 * ```wren
 * import "gui/content" for CodeEditor
 * var code = CodeEditor.new().language("wren").doc("System.print(1)").lineNumbers()
 * code.onChange {|e| System.print(e.document.count) }
 * ```
 *
 * @wren-control icon=code size=320x160 min=80x40 event=Change
 * @wren-category Content
 */
export class CodeEditor extends Widget {
  override _keyDefault(sample: KeyInput): "replay" | "native" | "none" {
    return editorKeyDefault(sample);
  }
  override _replayKey(sample: KeyInput): void {
    this.#write({ type: "type-text", text: sample.key });
  }
  readonly #chrome: EditorChromeWidgets;
  #fit = false;
  #commandLine = false;
  #completionOpen = false;
  #state: CodeEditorState = {
    document: "",
    documentWrites: 0,
    language: null,
    readOnly: false,
    lineNumbers: false,
    wrap: false,
    completions: null,
    contextCompletions: null,
    diagnostics: [],
    separators: [],
    breakpoints: null,
    breakpointWrites: 0,
    testMarks: null,
    executionLine: null,
    dataTips: false,
    dataTip: null,
    foldRanges: null,
    signatureHelp: null,
    highlights: [],
    semanticTokens: [],
    inlayHints: [],
    codeActions: null,
    commandLine: false,
    transparentBackground: false,
    placeholder: null,
    collaboration: null,
  };

  /** @internal Floating controls follow the editor's mounted lifetime. */
  override _publishLifecycle(): void {
    if (this.lifecycle !== "mounted") this.#chrome.detach();
  }

  /** An empty editor, in plain text. */
  constructor() {
    super("code-editor");
    this.semantics({ label: "Text editor" });
    this.content({ codeEditor: this.#state });
    this.layout({ minWidth: { unit: "px", value: 0 }, minHeight: { unit: "px", value: 0 } });
    // Tab is editing input here, not focus traversal: it indents, Shift+Tab
    // dedents, and it accepts an open completion. Shared focus policy stands
    // down while this widget holds focus; Escape-then-Tab is the escape route.
    this.tabKey("input");
    // A Tab stop in its own right: its focusable content element is private
    // to the renderer, which forwards traversal focus there.
    this.focusStop();
    // The desktop's focus ring, as on every text field (`focus-ring.ts`).
    this.paintState("focus", new Style().focusRing());
    const chrome = (this.#chrome = new EditorChromeWidgets(
      this,
      (request) => {
        this.applyEditing(request);
      },
      () => this.#state.readOnly,
      () => this._root?.editing(this.id, { input: { type: "read" } }).session ?? null,
    ));
    this.onCodeEditorHoverPositionEvent((event) => {
      chrome.hover(event.offset);
    });
    this.onCodeEditorChromeEvent((event) => {
      chrome.observe(event.chrome);
    });
    this.onCodeEditorChangeEvent((event) => {
      flagLog(
        "yore.codeEditor.inputDebug",
        "code-editor-input",
        "change",
        this.id,
        event.userEdit ? "user" : "code",
        "length",
        event.document.length,
      );
      this.#observeState({ document: event.document });
      if (this.#commandLine) this.#commandHeight();
    });
    this.onCodeEditorCompletionEvent((event) => {
      this.#completionOpen = event.open;
    });
    // Escape while a completion popup is open closes the popup and consumes
    // the key before it can bubble to an enclosing dialog's Escape fallback.
    uncaptured(() => {
      this.onKeyDown((sample) => {
        if (sample.key === "Escape" && this.#completionOpen) {
          this.closeCompletion();
          sample.consume();
        }
      });
    });
    // The renderer already moved its marks; keep the retained copy in step so
    // the next state push does not move them back.
    this.onCodeEditorBreakpointsMovedEvent((event) => {
      this.#observeState({ breakpoints: event.lines });
    });
    // The standard Edit commands (Undo, Copy…) act on the editor through its
    // editing session; its editing keys (⌘C, ⌘Z…) stay with it.
    claimEditingKeys(this);
    this.deriveEditOperations(() => this.#editOperationsNow());
    this.onEditCommand((operation) => {
      if (this.lifecycle !== "mounted") return;
      performSessionEdit(
        {
          state: () => (this.lifecycle === "mounted" ? this.textEditState() : null),
          apply: (input) => void this.applyEditing({ input }),
        },
        operation,
      );
    });
  }

  #editOperationsNow(): EditOperation[] {
    // Runs again after an edit, and when the editor turns read-only.
    watchTextEdits(this);
    const session = this.textEditState();
    return session ? sessionEditOperations(session, this.#state.readOnly) : [];
  }

  #observeState(changes: Partial<CodeEditorState>): void {
    this.#state = { ...this.#state, ...changes };
    // The editing owner has already committed this observation. Retain it for
    // future attachments without issuing a replacement to the current owner.
    this.updateContentFromRenderer({ codeEditor: this.#state });
  }

  #setState(changes: Partial<CodeEditorState>): this {
    // localStorage["yore.codeEditor.inputDebug"]="1" traces what reaches an
    // editor (with the Skia renderer's text input, `[code-editor-input]`): a
    // document a program loads replaces whatever was typed before it.
    if (changes.document !== undefined && changes.document !== this.#state.document)
      flagLog(
        "yore.codeEditor.inputDebug",
        "code-editor-input",
        "doc",
        this.id,
        this.lifecycle,
        "length",
        changes.document.length,
      );
    const writes = changes.document !== undefined && changes.document !== this.#state.document;
    // The program storing the list an edit moved, and setting it, is no write.
    const marks =
      changes.breakpoints !== undefined &&
      JSON.stringify(changes.breakpoints) !== JSON.stringify(this.#state.breakpoints);
    this.#state = {
      ...this.#state,
      ...changes,
      documentWrites: this.#state.documentWrites + (writes ? 1 : 0),
      breakpointWrites: this.#state.breakpointWrites + (marks ? 1 : 0),
    };
    if (this.#fit && changes.document !== undefined) this.#fitHeight();
    if (
      this.#commandLine &&
      (changes.document !== undefined || changes.transparentBackground !== undefined)
    )
      this.#commandHeight();
    return this.content({ codeEditor: this.#state });
  }

  #commandHeight(): void {
    const lines = Math.min(Math.max(1, this.#state.document.split("\n").length), COMMAND_MAX_ROWS);
    this.h(
      Math.ceil(
        lines * (this.#state.transparentBackground ? COMPACT_COMMAND_LINE : COMMAND_LINE) +
          (this.#state.transparentBackground ? COMPACT_COMMAND_PAD : COMMAND_PAD),
      ),
    );
  }

  #fitHeight(): void {
    const lines = this.#state.document.split("\n").length;
    this.h(Math.ceil(lines * FIT_LINE + FIT_PAD));
  }

  #result(action: CodeEditorAction): CodeEditorResult {
    const response = this.invokeRendererResult({ type: "code-editor", id: this.id, action });
    if (response.type !== "code-editor") throw new Error("renderer returned no code-editor result");
    return response.result;
  }

  #write(action: CodeEditorAction): this {
    if (this.lifecycle !== "mounted") return this;
    const response = this.invokeRenderer({ type: "code-editor", id: this.id, action });
    if (response.type !== "none")
      throw new Error("renderer returned a value for a code-editor write");
    return this;
  }

  /** Loads a new document (replacing the text, its history and marks). */
  doc(document: string): this {
    return this.#setState({ document });
  }

  /** The language it colours and folds (null: plain text). */
  language(language: CodeEditorLanguage): this {
    return this.#setState({ language });
  }

  /** The language it colours and folds (null: plain text). */
  getLanguage(): CodeEditorLanguage {
    return this.#state.language;
  }

  /** Whether the text can be edited. */
  readOnly(readOnly: boolean): this {
    this.#setState({ readOnly });
    textEditsChanged(this);
    return this;
  }

  /** Whether the text is read-only. */
  isReadOnly(): boolean {
    return this.#state.readOnly;
  }

  /** Shows line numbers in a gutter. */
  lineNumbers(lineNumbers = true): this {
    return this.#setState({ lineNumbers });
  }

  /** Whether line numbers show in a gutter. */
  isLineNumbers(): boolean {
    return this.#state.lineNumbers;
  }

  /** Soft-wrap long lines at the editor's width. Off by default: long lines
   *  scroll horizontally, as in any code editor. Opt in for prose (Text's
   *  Word Wrap). (`wrap()` is Widget's flex-wrap; this is the text's.) */
  /** A command line (a REPL prompt, a watch's expression): Enter reports
   *  `onSubmit` (Shift+Enter breaks the line), and Up on the first line or
   *  Down on the last reports `onHistoryStep`. An open completion list keeps
   *  those keys. It wears the text field's face (a thin accent border, an
   *  outline while focused) and is as tall as its lines, up to six. */
  commandLine(on = true): this {
    this.#commandLine = on;
    if (on) {
      this.border(accentColor(0.4));
      this.#commandHeight();
    }
    return this.#setState({ commandLine: on });
  }

  /** Let a surrounding prompt row supply the editor's background. */
  transparentBackground(on = true): this {
    return this.#setState({ transparentBackground: on });
  }

  /** Whether a surrounding prompt row supplies the editor's background. */
  isTransparentBackground(): boolean {
    return this.#state.transparentBackground;
  }

  /** Text shown while the document is empty; null for none. */
  placeholder(text: string | null): this {
    return this.#setState({ placeholder: text });
  }

  /** The text shown while the document is empty, or null for none. */
  getPlaceholder(): string | null {
    return this.#state.placeholder;
  }

  /** A code sample in a page (Help's examples): as tall as its document, in
   *  a thin frame, so nothing scrolls up and down and the page's own scroll
   *  carries it. The height follows the document; long lines still scroll
   *  sideways. Pair it with `readOnly(true)` for a sample nobody edits. */
  fitContent(): this {
    this.#fit = true;
    this.border(accentColor(0.2));
    this.#fitHeight();
    return this;
  }

  /** Wraps long lines at the edge (off by default: they scroll sideways). */
  lineWrap(on = true): this {
    return this.#setState({ wrap: on });
  }

  /** Whether long lines wrap at the edge. */
  isLineWrap(): boolean {
    return this.#state.wrap;
  }

  /** The completion vocabulary: bare words complete from `symbols`, and
   *  `<Name>.` completes from that symbol's `members`. Data, not a callback —
   *  no app parsing runs inside the renderer. `null` turns completion off. */
  completions(completions: CodeEditorCompletionScope | null): this {
    return this.#setState({ completions });
  }

  /**
   * The completion vocabulary, or null where completion is off.
   *
   * @wren-after-release The vocabulary is a deep structure of records (symbols, members, types,
   * edits) that Wren gives but cannot yet read back as values; Wren sets it with completions().
   */
  getCompletions(): CodeEditorCompletionScope | null {
    return this.#state.completions;
  }

  /** Completions for one place, worked out by the app (the values an
   *  argument takes: `"left"`, a record's keys). Offered while the caret is
   *  there, inside a string literal too; the list opens by itself when a
   *  new place arrives under the caret. Data only; null offers none. */
  contextCompletions(value: CodeEditorContextCompletion | null): this {
    if (value === null && this.#state.contextCompletions === null) return this;
    return this.#setState({ contextCompletions: value });
  }

  /** The completions offered for one place, or null for none. */
  getContextCompletions(): CodeEditorContextCompletion | null {
    return this.#state.contextCompletions;
  }

  /** Gutter marks + squiggles, each message shown on hover. `line` is
   *  1-based; `col`/`endCol` narrow the squiggle to a span of the line. The
   *  renderer clamps to the live document, so a stale marker from an earlier
   *  run cannot point past the end. An empty list clears every mark and
   *  hides the lint gutter. */
  diagnostics(diagnostics: readonly CodeEditorDiagnostic[]): this {
    return this.#setState({ diagnostics });
  }

  /** The gutter marks and squiggles given last. */
  getDiagnostics(): readonly CodeEditorDiagnostic[] {
    return this.#state.diagnostics;
  }

  /** Thin rules above these 1-based lines — a code editor's procedure
   *  separators. Data only: the app decides where procedures begin. */
  separators(lines: readonly number[]): this {
    return this.#setState({ separators: lines });
  }

  /** The 1-based lines that have a rule above them. */
  getSeparators(): readonly number[] {
    return this.#state.separators;
  }

  /** Show the breakpoint gutter with a mark on each 1-based line, or remove
   *  the gutter with `null`. A click in the gutter reports
   *  `onToggleBreakpoint`, and the app decides. Marks follow the text as it
   *  is edited (a line inserted above moves them down; deleting a marked
   *  line drops its mark) and `onBreakpointsMoved` reports the new set. */
  breakpoints(lines: readonly number[] | null): this {
    return this.#setState({ breakpoints: lines });
  }

  /** The 1-based lines with a breakpoint mark, or null where there is no breakpoint gutter. */
  getBreakpoints(): readonly number[] | null {
    return this.#state.breakpoints;
  }

  /** Show the run gutter with a ▶ beside each marked test line, tinted by
   *  its last result, or remove the gutter with `null` (the default).
   *  An empty list keeps the gutter with no marks. A click on a ▶ reports
   *  `onTestMarkClick`; the app decides what runs.
   *
   * @example
   * ```wren
   * import "gui/content" for CodeEditor
   * var code = CodeEditor.new().language("wren").doc("test(\"adds\") {}")
   * code.testMarks([{"line": 1, "status": "pass"}])
   * code.onTestMarkClick {|e| System.print("run line %(e.line)") }
   * ```
   */
  testMarks(marks: readonly CodeEditorTestMark[] | null): this {
    return this.#setState({ testMarks: marks });
  }

  /** The run gutter's test marks, or null where there is no run gutter. */
  getTestMarks(): readonly CodeEditorTestMark[] | null {
    return this.#state.testMarks;
  }

  /** Highlight the 1-based line a stopped program resumes at; `null` clears
   *  it. The line is also scrolled into view. */
  executionLine(line: number | null): this {
    return this.#setState({ executionLine: line });
  }

  /** The 1-based line a stopped program resumes at, or null for none. */
  getExecutionLine(): number | null {
    return this.#state.executionLine;
  }

  /** Report the expression the pointer rests on (`onHoverExpression`), so
   *  the app can answer with `dataTip` — a debugger's data tips. */
  dataTips(on: boolean): this {
    return this.#setState({ dataTips: on, ...(on ? {} : { dataTip: null }) });
  }

  /** Whether the editor reports the expression the pointer rests on. */
  isDataTips(): boolean {
    return this.#state.dataTips;
  }

  /** The tip for the last hover: shown under the expression while the
   *  pointer stays on it. A tip for another place is ignored; null hides.
   *  `detail` adds a paragraph under `text`; `link` adds a link at its foot
   *  that reports `onDataTipLink`. */
  dataTip(tip: CodeEditorDataTip | null): this {
    return this.#setState({ dataTip: tip });
  }

  /** The tip shown for the last hover, or null for none. */
  getDataTip(): CodeEditorDataTip | null {
    return this.#state.dataTip;
  }

  /** The regions a fold gutter offers to fold (1-based lines; the `from`
   *  line stays visible), or null for no fold gutter at all. Data only: the
   *  app decides what a region is (Wrench: its classes and members). Folds
   *  already made follow the text; a region that no longer exists unfolds. */
  foldRanges(ranges: readonly CodeEditorFoldRange[] | null): this {
    return this.#setState({ foldRanges: ranges });
  }

  /** The regions the fold gutter offers, or null where there is no fold gutter. */
  getFoldRanges(): readonly CodeEditorFoldRange[] | null {
    return this.#state.foldRanges;
  }

  /** Signature help: every way to call what the caret is inside, the one
   *  the arguments match, and the parameter being typed — drawn in a popup
   *  over the call that, like completion's list, stays inside the editor.
   *  Data only: the app decides when it shows (a typed `(` or `,`) and
   *  what it says; null hides it. */
  signatureHelp(help: CodeEditorSignatureHelp | null): this {
    if (help === null && this.#state.signatureHelp === null) return this;
    return this.#setState({ signatureHelp: help });
  }

  /** The signature help shown, or null for none. */
  getSignatureHelp(): CodeEditorSignatureHelp | null {
    return this.#state.signatureHelp;
  }

  /** Mark every occurrence of the symbol under the caret (document
   *  highlight): a declaration differently from a use. The marks follow the
   *  text as it is edited until the next list replaces them; an empty list
   *  (the default) draws nothing. */
  highlights(highlights: readonly CodeEditorHighlight[]): this {
    if (highlights.length === 0 && this.#state.highlights.length === 0) return this;
    return this.#setState({ highlights });
  }

  /** The occurrences marked by document highlight. */
  getHighlights(): readonly CodeEditorHighlight[] {
    return this.#state.highlights;
  }

  /** Classify names (semantic colouring): each token draws over the syntax
   *  colouring by what it is — a class, a field, a parameter — and how
   *  (static, the library's, deprecated). The marks follow edits until the
   *  next list replaces them; an empty list (the default) draws nothing. */
  semanticTokens(tokens: readonly CodeEditorSemanticToken[]): this {
    if (tokens.length === 0 && this.#state.semanticTokens.length === 0) return this;
    return this.#setState({ semanticTokens: tokens });
  }

  /** The names classified for semantic colouring. */
  getSemanticTokens(): readonly CodeEditorSemanticToken[] {
    return this.#state.semanticTokens;
  }

  /** Draw inlay hints — a parameter's name before an argument, a variable's
   *  class after its name — that are never part of the text. They follow
   *  edits until the next list replaces them; an empty list (the default)
   *  draws nothing. */
  inlayHints(hints: readonly CodeEditorInlayHint[]): this {
    if (hints.length === 0 && this.#state.inlayHints.length === 0) return this;
    return this.#setState({ inlayHints: hints });
  }

  /** The inlay hints drawn. */
  getInlayHints(): readonly CodeEditorInlayHint[] {
    return this.#state.inlayHints;
  }

  /** Lightbulbs on these 1-based lines (code actions are offered there),
   *  or null for no lightbulb gutter at all (the default). An empty list
   *  keeps the gutter, so the text does not shift as lightbulbs come and
   *  go. A click reports `onCodeActionClick`; the app decides what shows. */
  codeActions(lines: readonly number[] | null): this {
    const now = this.#state.codeActions;
    if (now === lines) return this;
    if (now && lines && now.length === lines.length && now.every((l, i) => l === lines[i]))
      return this;
    return this.#setState({ codeActions: lines });
  }

  /** The 1-based lines with a lightbulb, or null where there is no lightbulb gutter. */
  getCodeActions(): readonly number[] | null {
    return this.#state.codeActions;
  }

  /** Fold every innermost region `foldRanges` offers (one that holds no
   *  other): members fold and the classes around them stay open, so the
   *  text reads as its outline. */
  foldAll(): this {
    return this.#write({ type: "fold-all" });
  }

  /** Unfold everything. */
  unfoldAll(): this {
    return this.#write({ type: "unfold-all" });
  }

  /** Where the caret is drawn, in the page's client coordinates (the space a
   *  right-click reports and a popover anchors in), or null before the
   *  editor is laid out. An inline prompt (Rename) anchors here. */
  caretBounds(): Bounds | null {
    if (this.lifecycle !== "mounted") return null;
    const result = this.#result({ type: "read-caret-bounds" });
    if (result.type !== "bounds") throw new Error("renderer returned no caret bounds");
    return result.value;
  }

  /** The selected text when it is on one line, else the expression at the
   *  caret ("text1.text"); "" when there is none. For a Quick Watch. */
  expressionAtCaret(): string {
    if (this.lifecycle !== "mounted") return "";
    const result = this.#result({ type: "read-expression" });
    if (result.type !== "string") throw new Error("renderer returned no expression");
    return result.value;
  }

  /**
   * Binds the text to a shared editing session (null: its own text again).
   *
   * @wren-ts-only It binds the editor to a live shared-editing document (a Yjs text). A Wren
   * program shares a document through YoreLink's Session instead; sharing a CodeEditor that way
   * comes with G7.3's document sharing.
   */
  collaboration(collaboration: CodeEditorCollaborationId | null): this {
    return this.#setState({ collaboration });
  }

  /**
   * The shared editing session the text is bound to, or null for its own text.
   *
   * @wren-ts-only It reads the editor's binding to a live shared-editing document (a Yjs text),
   * which `collaboration` leaves out of Wren for the same reason.
   */
  getCollaboration(): CodeEditorCollaborationId | null {
    return this.#state.collaboration;
  }

  /** The text now. */
  getValue(): string {
    if (this.lifecycle !== "mounted") return this.#state.document;
    const result = this.#result({ type: "read-document" });
    if (result.type !== "string") throw new Error("renderer returned no code-editor document");
    this.#observeState({ document: result.value });
    return result.value;
  }

  /** Replaces the text (the same as `doc`). */
  setValue(document: string): this {
    return this.#setState({ document });
  }

  /** Where the caret is: its line and column, 1-based. */
  getSelection(): CodeEditorSelection {
    if (this.lifecycle !== "mounted") return { line: 1, col: 1 };
    const result = this.#result({ type: "read-selection" });
    if (result.type !== "selection") throw new Error("renderer returned no code-editor selection");
    return result.value;
  }

  /** The main selection's extent, `from` before `to`; the two are equal
   *  when nothing is selected. Format Selection and Extract Method read it. */
  selectionRange(): CodeEditorSelectionRange {
    if (this.lifecycle !== "mounted") return { from: { line: 1, col: 1 }, to: { line: 1, col: 1 } };
    const result = this.#result({ type: "read-selection-range" });
    if (result.type !== "range") throw new Error("renderer returned no selection range");
    return result.value;
  }

  /** Whether there is an edit to undo. */
  canUndo(): boolean {
    if (this.lifecycle !== "mounted") return false;
    const result = this.#result({ type: "can-undo" });
    if (result.type !== "boolean") throw new Error("renderer returned no code-editor undo state");
    return result.value;
  }

  /** Whether there is an undone edit to redo. */
  canRedo(): boolean {
    if (this.lifecycle !== "mounted") return false;
    const result = this.#result({ type: "can-redo" });
    if (result.type !== "boolean") throw new Error("renderer returned no code-editor redo state");
    return result.value;
  }

  /** The undo history's step names — applied events oldest first, undone
   *  events next-redo first. Changes arrive with `onChange`. */
  history(): CodeEditorHistory {
    if (this.lifecycle !== "mounted") return { undo: [], redo: [] };
    const result = this.#result({ type: "read-history" });
    if (result.type !== "history") throw new Error("renderer returned no code-editor history");
    return result.value;
  }

  /** Replace spans of the document (1-based, end exclusive) as ONE undo
   *  step named `label` — a rename's edits. Unlike `setValue`, the caret,
   *  bookmarks, folds and breakpoints follow the text, and the change is
   *  reported through `onChange` as the user's edit. */
  applyEdits(edits: readonly CodeEditorTextEdit[], label?: string): this {
    if (edits.length === 0) return this;
    if (this.lifecycle !== "mounted") {
      return this.#setState({ document: applyCodeEditorEdits(this.#state.document, edits) });
    }
    return this.#write({ type: "apply-edits", edits, label: label ?? null });
  }

  /** Name the undo step of the next document change the program makes
   *  (`setValue` of a restored version, say). Typing names its own steps. */
  labelNextEdit(label: string): this {
    return this.#write({ type: "label-next-edit", label });
  }

  /** Undoes the last edit. */
  undo(): this {
    return this.#write({ type: "undo" });
  }

  /** Redoes the last undone edit. */
  redo(): this {
    return this.#write({ type: "redo" });
  }

  /** Bookmarks — marks on lines that follow the text as it is edited
   *  (replacing the whole document clears them). Toggle acts on the caret's
   *  line; next/previous move the caret, wrapping around. */
  toggleBookmark(): this {
    return this.#write({ type: "toggle-bookmark" });
  }

  /** Moves the caret to the next bookmarked line (wrapping round). */
  nextBookmark(): this {
    return this.#write({ type: "next-bookmark" });
  }

  /** Moves the caret to the previous bookmarked line (wrapping round). */
  previousBookmark(): this {
    return this.#write({ type: "previous-bookmark" });
  }

  /** Removes every bookmark. */
  clearBookmarks(): this {
    return this.#write({ type: "clear-bookmarks" });
  }

  /** How many lines are bookmarked. */
  bookmarkCount(): number {
    if (this.lifecycle !== "mounted") return 0;
    const result = this.#result({ type: "count-bookmarks" });
    if (result.type !== "number") throw new Error("renderer returned no bookmark count");
    return result.value;
  }

  /** Close the completion list; true when one was open. Escape closes an open
   *  completion list inside the editor before bubbling to an enclosing dialog. */
  closeCompletion(): boolean {
    if (this.lifecycle !== "mounted") return false;
    const result = this.#result({ type: "close-completion" });
    if (result.type !== "boolean") throw new Error("renderer returned no completion state");
    return result.value;
  }

  /** Open the in-editor find/replace panel (also bound to mod+f inside the
   * editor). For an app's Edit ▸ Find menu item. */
  openSearch(): this {
    return this.#write({ type: "open-search" });
  }

  /** Selects the next match of the find panel's text. */
  findNext(): this {
    return this.#write({ type: "find-next" });
  }

  /** Selects the previous match of the find panel's text. */
  findPrevious(): this {
    return this.#write({ type: "find-previous" });
  }

  override focus(): this {
    if (this.lifecycle !== "mounted") return this;
    // Reacquiring an editor already remembered by its renderer still needs a
    // shared focus request after another window took semantic ownership.
    return super.focus();
  }

  /** Move the caret to a 1-based line/column and scroll it into view. */
  setSelection(selection: CodeEditorSelection): this {
    return this.#write({ type: "set-selection", line: selection.line, col: selection.col });
  }

  /** Types text at the caret (replacing the selection). */
  insertAtCursor(text: string): this {
    return this.#write({ type: "insert-at-cursor", text });
  }

  /** Adds text as a line of its own at the end and puts the caret there (at `cursorOffset` into it, or after it). */
  insertAtEnd(text: string, cursorOffset: number | null = null): this {
    return this.#write({ type: "insert-at-end", text, cursorOffset });
  }

  /** Adds a line at the end. */
  appendLine(text: string): this {
    return this.#write({ type: "append-line", text });
  }

  /** Replaces the whole text as one edit that can be undone (`doc` loads a new document instead). */
  replaceAll(text: string): this {
    return this.#write({ type: "replace-all", text });
  }

  /**
   * The text changed (by typing or from code): the text now.
   *
   * @wren-design
   */
  onChange(handler: (document: string) => void): this {
    return this.onCodeEditorChangeEvent((event) => {
      handler(event.document);
    });
  }

  /**
   * The user changed the text (typing, pasting, undo), not code.
   *
   * @wren-design
   */
  onUserEdit(handler: () => void): this {
    return this.onCodeEditorChangeEvent((event) => {
      if (event.userEdit) handler();
    });
  }

  /**
   * The caret moved.
   *
   * @wren-design
   */
  onSelectionChange(handler: (selection: CodeEditorSelection) => void): this {
    return this.onCodeEditorSelectionEvent((event) => {
      handler(event.selection);
    });
  }

  /** The editor took the focus. */
  override onFocus(handler: () => void): this {
    return this.onCodeEditorFocusEvent(() => {
      handler();
    });
  }

  /** A click in the breakpoint gutter, with the 1-based line clicked. */
  onToggleBreakpoint(handler: (line: number) => void): this {
    return this.onCodeEditorBreakpointEvent((event) => {
      handler(event.line);
    });
  }

  /** An edit moved breakpoint marks; `lines` is the whole new set. */
  onBreakpointsMoved(handler: (lines: readonly number[]) => void): this {
    return this.onCodeEditorBreakpointsMovedEvent((event) => {
      handler(event.lines);
    });
  }

  /** With `dataTips(true)`: the pointer rests on an expression, or left it
   *  (null). Answer with `dataTip`. */
  onHoverExpression(handler: (hover: CodeEditorHover | null) => void): this {
    return this.onCodeEditorHoverEvent((event) => {
      handler(event.hover);
    });
  }

  /** With `commandLine()`: Enter submitted this document. */
  onSubmit(handler: (document: string) => void): this {
    return this.onCodeEditorSubmitEvent((event) => {
      handler(event.document);
    });
  }

  /** With `commandLine()`: Up on the first line (previous) or Down on the
   *  last (next) asked for a history step. */
  onHistoryStep(handler: (direction: "previous" | "next") => void): this {
    return this.onCodeEditorHistoryEvent((event) => {
      handler(event.direction);
    });
  }

  /** The completion list opened (true) or closed (false). */
  onCompletionChange(handler: (open: boolean) => void): this {
    return this.onCodeEditorCompletionEvent((event) => {
      handler(event.open);
    });
  }

  /** A lightbulb was clicked: its 1-based line and where it is drawn (a
   *  menu of the line's code actions opens under it). */
  onCodeActionClick(handler: (line: number, bounds: CodeEditorBounds) => void): this {
    return this.onCodeEditorCodeActionEvent((event) => {
      handler(event.line, event.bounds);
    });
  }

  /** A test's ▶ was clicked: its 1-based line and where it is drawn.
   *
   * @example
   * ```wren
   * import "gui/content" for CodeEditor
   * var code = CodeEditor.new().testMarks([{"line": 1, "status": "none"}])
   * code.onTestMarkClick {|e| System.print("run the test on line %(e.line)") }
   * ```
   */
  onTestMarkClick(handler: (line: number, bounds: CodeEditorBounds) => void): this {
    return this.onCodeEditorTestMarkEvent((event) => {
      handler(event.line, event.bounds);
    });
  }

  /** The link of the data tip shown for this place was clicked. */
  onDataTipLink(handler: (at: CodeEditorSelection) => void): this {
    return this.onCodeEditorDataTipLinkEvent((event) => {
      handler({ line: event.line, col: event.col });
    });
  }
}
