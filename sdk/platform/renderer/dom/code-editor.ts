// Renderer-private lifetime and command adapter for CodeMirror. The retained
// renderer owns this object; app/widget code sees only code-editor-contract.ts.

import type { createCodeEditor } from "./code-editor-vendor.ts";
import type {
  CodeEditorAction,
  CodeEditorBounds,
  CodeEditorHover,
  CodeEditorResult,
  CodeEditorSelection,
  CodeEditorSelectionRange,
  CodeEditorState,
} from "../code-editor-contract.ts";
import { EMPTY_CODE_EDITOR_HISTORY } from "../../code-editor-history.ts";
import { applyCodeEditorEdits } from "../code-editor-contract.ts";
import { codeEditorCollaborationExtensions } from "../../code-editor-collaboration.ts";
import { deliverSearch, runSearch, type PendingSearch } from "../../code-editor-search.ts";

type CodeEditorHandle = ReturnType<typeof createCodeEditor>;

export interface CodeEditorCallbacks {
  readonly onChange: (document: string, userEdit: boolean) => void;
  readonly onSelectionChange: (selection: CodeEditorSelection) => void;
  readonly onFocus: () => void;
  readonly onToggleBreakpoint: (line: number) => void;
  readonly onBreakpointsMoved: (lines: readonly number[]) => void;
  readonly onHover: (hover: CodeEditorHover | null) => void;
  readonly onDataTipLink: (line: number, col: number) => void;
  readonly onCompletionChange: (open: boolean) => void;
  readonly onCodeAction: (line: number, bounds: CodeEditorBounds) => void;
  readonly onSubmit: (document: string) => void;
  readonly onHistory: (direction: "previous" | "next") => void;
}

function selection(handle: CodeEditorHandle | null): CodeEditorSelection {
  if (!handle) return { line: 1, col: 1 };
  const state = handle.view.state;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return { line: line.number, col: head - line.from + 1 };
}

function selectionRange(handle: CodeEditorHandle | null): CodeEditorSelectionRange {
  if (!handle) return { from: { line: 1, col: 1 }, to: { line: 1, col: 1 } };
  const state = handle.view.state;
  const at = (offset: number): CodeEditorSelection => {
    const line = state.doc.lineAt(offset);
    return { line: line.number, col: offset - line.from + 1 };
  };
  const { from, to } = state.selection.main;
  return { from: at(from), to: at(to) };
}

export class CodeEditorSurface {
  #state: CodeEditorState;
  #handle: CodeEditorHandle | null = null;
  #observer: ResizeObserver;
  #mounting = false;
  #disposed = false;
  #focusWhenReady = false;
  #selectionWhenReady: CodeEditorSelection | null = null;
  #searchWhenReady: PendingSearch[] = [];

  constructor(
    private readonly host: HTMLElement,
    state: CodeEditorState,
    private readonly callbacks: CodeEditorCallbacks,
  ) {
    this.#state = state;
    this.#observer = new ResizeObserver(() => void this.#mountWhenReady());
    this.#observer.observe(host);
    queueMicrotask(() => void this.#mountWhenReady());
  }

  /** The host moved to another tree (a window): once it has landed, let
   *  CodeMirror follow it into the new shadow root. */
  rootChanged(): void {
    queueMicrotask(() => {
      if (!this.#disposed) this.#handle?.syncRoot();
    });
  }

  update(state: CodeEditorState): void {
    const previous = this.#state;
    this.#state = state;
    const handle = this.#handle;
    if (!handle) {
      void this.#mountWhenReady();
      return;
    }
    if (state.document !== previous.document && state.document !== handle.getValue()) {
      handle.setValue(state.document);
    }
    if (state.language !== previous.language) handle.setLanguage(state.language);
    if (state.readOnly !== previous.readOnly) handle.setReadOnly(state.readOnly);
    if (state.lineNumbers !== previous.lineNumbers) handle.setLineNumbers(state.lineNumbers);
    if (state.wrap !== previous.wrap) handle.setWrap(state.wrap);
    if (state.completions !== previous.completions) handle.setCompletions(state.completions);
    // Scribe clears diagnostics on every user edit, so the common transition is
    // empty → empty: skip it rather than dispatch a no-op lint transaction per
    // keystroke.
    if (
      state.diagnostics !== previous.diagnostics &&
      (state.diagnostics.length > 0 || previous.diagnostics.length > 0)
    ) {
      handle.setDiagnostics(state.diagnostics);
    }
    if (
      state.separators !== previous.separators &&
      (state.separators.length > 0 || previous.separators.length > 0)
    ) {
      handle.setSeparators(state.separators);
    }
    if (state.breakpoints !== previous.breakpoints) handle.setBreakpoints(state.breakpoints);
    if (state.executionLine !== previous.executionLine) {
      handle.setExecutionLine(state.executionLine);
    }
    if (state.dataTips !== previous.dataTips) handle.setDataTips(state.dataTips);
    if (state.dataTip !== previous.dataTip) handle.setDataTip(state.dataTip);
    if (state.foldRanges !== previous.foldRanges) handle.setFoldRanges(state.foldRanges);
    if (state.signatureHelp !== previous.signatureHelp)
      handle.setSignatureHelp(state.signatureHelp);
    if (state.highlights !== previous.highlights) handle.setHighlights(state.highlights);
    if (state.semanticTokens !== previous.semanticTokens)
      handle.setSemanticTokens(state.semanticTokens);
    if (state.inlayHints !== previous.inlayHints) handle.setInlayHints(state.inlayHints);
    if (state.codeActions !== previous.codeActions) handle.setCodeActions(state.codeActions);
    if (state.commandLine !== previous.commandLine) handle.setCommandLine(state.commandLine);
    if (state.placeholder !== previous.placeholder) handle.setPlaceholder(state.placeholder);
    if (state.collaboration !== previous.collaboration) {
      handle.setCollab(
        state.collaboration ? [...codeEditorCollaborationExtensions(state.collaboration)] : null,
      );
    }
  }

  command(action: CodeEditorAction): CodeEditorResult | null {
    const handle = this.#handle;
    switch (action.type) {
      case "read-document":
        return { type: "string", value: handle?.getValue() ?? this.#state.document };
      case "read-selection":
        return { type: "selection", value: selection(handle) };
      case "read-selection-range":
        return { type: "range", value: selectionRange(handle) };
      case "read-expression":
        return { type: "string", value: handle?.expressionAtCaret() ?? "" };
      case "read-caret-bounds":
        return { type: "bounds", value: handle?.caretBounds() ?? null };
      case "set-document":
        this.#state = { ...this.#state, document: action.document };
        handle?.setValue(action.document);
        return null;
      case "can-undo":
        return { type: "boolean", value: handle?.canUndo() ?? false };
      case "read-history":
        return { type: "history", value: handle?.history() ?? EMPTY_CODE_EDITOR_HISTORY };
      case "label-next-edit":
        handle?.labelNextEdit(action.label);
        return null;
      case "can-redo":
        return { type: "boolean", value: handle?.canRedo() ?? false };
      case "undo":
        handle?.undo();
        return null;
      case "redo":
        handle?.redo();
        return null;
      case "toggle-bookmark":
        handle?.toggleBookmark();
        return null;
      case "next-bookmark":
      case "previous-bookmark":
        handle?.gotoBookmark(action.type === "next-bookmark");
        return null;
      case "clear-bookmarks":
        handle?.clearBookmarks();
        return null;
      case "count-bookmarks":
        return { type: "number", value: handle?.bookmarkCount() ?? 0 };
      case "fold-all":
        handle?.foldAll();
        return null;
      case "close-completion":
        return { type: "boolean", value: handle?.closeCompletion() ?? false };
      case "unfold-all":
        handle?.unfoldAll();
        return null;
      case "open-search":
      case "find-next":
      case "find-previous":
        deliverSearch(handle, action.type, this.#searchWhenReady);
        return null;
      case "set-selection":
        if (handle) handle.setSelection(action.line, action.col);
        else this.#selectionWhenReady = { line: action.line, col: action.col };
        return null;
      case "focus":
        if (handle) handle.focus();
        else this.#focusWhenReady = true;
        return null;
      case "insert-at-cursor":
        if (handle) handle.view.dispatch(handle.view.state.replaceSelection(action.text));
        return null;
      case "insert-at-end": {
        if (!handle) return null;
        const end = handle.view.state.doc.length;
        const last = end === 0 ? "\n" : handle.view.state.doc.sliceString(end - 1, end);
        const prefix = last === "\n" ? "" : "\n";
        const insert = prefix + action.text + "\n";
        const cursor =
          action.cursorOffset == null
            ? end + prefix.length + action.text.length
            : end + prefix.length + action.cursorOffset;
        handle.view.dispatch({
          changes: { from: end, insert },
          selection: { anchor: cursor, head: cursor },
        });
        handle.focus();
        return null;
      }
      case "append-line": {
        if (!handle) return null;
        const end = handle.view.state.doc.length;
        const insert = (end > 0 ? "\n" : "") + action.text;
        handle.view.dispatch({
          changes: { from: end, insert },
          selection: { anchor: end + insert.length },
        });
        return null;
      }
      case "apply-edits":
        if (handle) handle.applyEdits(action.edits, action.label);
        else {
          const document = applyCodeEditorEdits(this.#state.document, action.edits);
          this.#state = { ...this.#state, document };
          this.callbacks.onChange(document, true);
        }
        return null;
      case "replace-all":
        if (handle) {
          handle.view.dispatch({
            changes: { from: 0, to: handle.view.state.doc.length, insert: action.text },
          });
        }
        return null;
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#searchWhenReady = [];
    this.#observer.disconnect();
    this.#handle?.destroy();
    this.#handle = null;
  }

  async #mountWhenReady(): Promise<void> {
    if (
      this.#disposed ||
      this.#mounting ||
      this.#handle ||
      !this.host.isConnected ||
      !this.host.clientWidth ||
      !this.host.clientHeight
    ) {
      return;
    }
    this.#mounting = true;
    try {
      const { createCodeEditor } = await import("./code-editor-vendor.ts");
      if (this.#disposed) return;
      const state = this.#state;
      let userEdit = false;
      const handle = createCodeEditor({
        parent: this.host,
        doc: state.document,
        language: state.language,
        readOnly: state.readOnly,
        lineNumbers: state.lineNumbers,
        wrap: state.wrap,
        completions: state.completions,
        diagnostics: state.diagnostics,
        separators: state.separators,
        breakpoints: state.breakpoints,
        executionLine: state.executionLine,
        onToggleBreakpoint: (line) => this.callbacks.onToggleBreakpoint(line),
        onBreakpointsMoved: (lines) => {
          this.#state = { ...this.#state, breakpoints: lines };
          this.callbacks.onBreakpointsMoved(lines);
        },
        dataTips: state.dataTips,
        onHover: (hover) => this.callbacks.onHover(hover),
        onDataTipLink: (line, col) => this.callbacks.onDataTipLink(line, col),
        onCompletionChange: (open) => this.callbacks.onCompletionChange(open),
        foldRanges: state.foldRanges,
        signatureHelp: state.signatureHelp,
        highlights: state.highlights,
        semanticTokens: state.semanticTokens,
        inlayHints: state.inlayHints,
        codeActions: state.codeActions,
        onCodeAction: (line, bounds) => this.callbacks.onCodeAction(line, bounds),
        commandLine: state.commandLine,
        placeholder: state.placeholder,
        onSubmit: (document) => this.callbacks.onSubmit(document),
        onHistory: (direction) => this.callbacks.onHistory(direction),
        onChange: (document) => {
          this.#state = { ...this.#state, document };
          this.callbacks.onChange(document, userEdit);
          userEdit = false;
        },
        onUserEdit: () => {
          userEdit = true;
        },
        onSelectionChange: () => this.callbacks.onSelectionChange(selection(this.#handle)),
        onFocus: () => this.callbacks.onFocus(),
      });
      this.#handle = handle;
      if (state.collaboration) {
        handle.setCollab([...codeEditorCollaborationExtensions(state.collaboration)]);
      }
      // State may have changed while the dynamic import was in flight.
      const latest = this.#state;
      this.#state = state;
      this.update(latest);
      this.#observer.disconnect();
      if (this.#disposed) return;
      if (this.#selectionWhenReady) {
        const { line, col } = this.#selectionWhenReady;
        this.#selectionWhenReady = null;
        handle.setSelection(line, col);
      }
      // Focus first. Search opens the find field and focuses it; running
      // that after a queued focus() would put the caret back in the document.
      // Immediate commands already keep caller order (focus, then Find).
      if (this.#focusWhenReady) {
        this.#focusWhenReady = false;
        handle.focus();
      }
      const queued = this.#searchWhenReady.splice(0);
      for (const type of queued) runSearch(handle, type);
    } finally {
      this.#mounting = false;
    }
  }
}
