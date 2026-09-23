// Wrench Code tab — UI only. A `Form1 [Code]` or `Module1 [Code]` pane: VB6's
// Object and Procedure dropdowns and the two view buttons above a
// `CodeEditor` over the file's one Wren text (a module has only (General)).
// Full Module view (the default) edits the whole text, with a rule above
// every procedure; Procedure View edits one member's lines and splices them
// back. Every text edit goes to its source (a CodeSource's setCode);
// the outline (code-model.ts) decides what the dropdowns and separators show.
// The code stays editable while the program runs: index.ts applies each edit
// to the running program (Edit and Continue).
// The debugger (F18): a breakpoint gutter over the file's own lines (marks
// follow the text as it is edited, Procedure View included), the line a
// stopped program resumes at, and data tips while it is stopped.

import {
  Box,
  CodeEditor,
  FormRow,
  Input,
  Label,
  Segmented,
  Select,
  Spacer,
  Toolbar,
  ToolButton,
  ToolbarSeparator,
  computed,
  effect,
  signal,
  untrack,
  inputColor as bgInput,
  foregroundColor as fg,
  type CodeEditorCompletionSymbol,
  type CodeEditorDiagnostic,
  type ReadSignal,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { customDialog } from "../../dialog.ts";
import {
  DECLARATIONS,
  GENERAL,
  dropdownsAt,
  generalMemberBySignature,
  memberAt,
  objectOptions,
  outline,
  procedureOptions,
  separatorLines,
  sliceProcedure,
  spliceProcedure,
  type Caret,
  type LineRange,
  type EventObject,
  type ProcedureKind,
} from "../../wrench-runtime/code-model.ts";
import { NAME_RE } from "../../wrench-runtime/form-model.ts";
import { editorHistory, type HistoryLabel, type HistoryTimeline } from "../../undo-history.ts";
import type { CodeEditorCollaborationId } from "../../../sdk/platform/renderer/types.ts";

/** A labeled undo history (the History panel's shape — WindowHistory). */
export interface CodeHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
  timeline(): HistoryTimeline;
  jumpTo(position: number): void;
  subscribe(fn: () => void): () => void;
  record(label?: HistoryLabel): void;
}

/** The code editor bound to a shared text (a YoreLink session): the
 *  registration, the text it holds now, and the undo that reverts only this
 *  peer's typing. */
export interface CodeCollaboration {
  readonly id: CodeEditorCollaborationId;
  text(): string;
  readonly history: CodeHistory;
}

/** What a Code pane edits: a form's code (its store) or a module's. */
export interface CodeSource {
  readonly code: ReadSignal<string>;
  /** The class the Procedure dropdown lists: the form's, or the module's. */
  readonly className: ReadSignal<string>;
  /** Objects whose events have handlers here (none for a module). */
  readonly eventObjects: ReadSignal<readonly EventObject[]>;
  readonly running: ReadSignal<boolean>;
  /** Nothing may be typed (a YoreLink peer with no verified host). */
  readonly readOnly: ReadSignal<boolean>;
  /** This file's completion symbols (the library scope is merged in). */
  readonly completion: ReadSignal<readonly CodeEditorCompletionSymbol[]>;
  /** Add Procedure's first choice: Method on a form, Static on a module. */
  readonly procedureKind: ProcedureKind;
  setCode(code: string): void;
  /** Find or insert a handler; the caret for its body, or null. */
  ensureHandler(object: string, event: string): Caret | null;
  addProcedure(kind: ProcedureKind, name: string, params?: readonly string[]): Caret | null;
  /** The debugger's side of this file. */
  readonly debug?: CodeDebug;
}

/** The debugger's view of one file. Lines are the file's own (full-module)
 *  lines; Procedure View shifts them. */
export interface CodeDebug {
  readonly breakpoints: ReadSignal<readonly number[]>;
  toggle(line: number): void;
  /** Replace the set (an edit moved the marks). */
  set(lines: readonly number[]): void;
  /** Lines after `after` move by `delta` (an edit outside the editor's text). */
  shift(after: number, delta: number): void;
  /** Where the stopped program resumes, when that is in this file. */
  readonly executionLine: ReadSignal<number | null>;
  /** Break mode: data tips are on. */
  readonly paused: ReadSignal<boolean>;
  /** A data tip's text for an expression, or null for none. */
  tip(expression: string): Promise<string | null>;
}

export type CodeViewMode = "module" | "procedure";

export interface CodeView {
  readonly pane: Box;
  readonly editor: CodeEditor;
  /** Show the Code tab's editor at a caret (a handler body, an error line). */
  reveal(caret: Caret): void;
  /** Find or create a handler and put the caret in it. */
  showHandler(object: string, event: string): void;
  setDiagnostics(list: readonly CodeEditorDiagnostic[]): void;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): void;
  redo(): void;
  /** The editor's named undo steps: CodeMirror's own, or — while bound to a
   *  shared text — the session's per-peer undo. Changes when that swaps. */
  readonly history: ReadSignal<CodeHistory>;
  /** Bind to a shared text (null unbinds). Procedure View is closed while
   *  bound: the shared text is the whole module. */
  bindCollaboration(collaboration: CodeCollaboration | null): void;
  /** Type text at the caret (the Object Browser's double-click). */
  insert(text: string): void;
  /** The caret's line in the file (full-module numbering). */
  caretLine(): number;
  /** The selection, or the expression at the caret (Quick Watch). */
  expression(): string;
}

export interface CodeViewOpts {
  /** Stdlib/app completion symbols (loaded once, merged with the form's). */
  readonly libraryScope: ReadSignal<readonly CodeEditorCompletionSymbol[]>;
  /** The IDE window (Add Procedure's sheet parent). */
  readonly window: Window;
  /** The Code tab should become the active tab. */
  readonly onShow: () => void;
  /** Insert File: pick a file and read its text; null when cancelled. */
  readonly pickText: () => Promise<string | null>;
}

export function buildCodeView(store: CodeSource, opts: CodeViewOpts): CodeView {
  const mode = signal<CodeViewMode>("module");
  // Procedure View's buffer: the member's lines in the full text.
  let range: LineRange | null = null;
  // The last text this view put in the store, so an echo is not re-applied.
  let lastSet: string | null = null;
  const diagnostics = signal<readonly CodeEditorDiagnostic[]>([]);
  const caretLine = signal(1);

  const tree = computed(() => outline(store.code.get()));
  const formName = store.className;

  const editor = new CodeEditor().grow().minH(0).language("wren").lineNumbers();
  effect(() => void editor.readOnly(store.readOnly.get()));
  // Solo, the History panel reads CodeMirror's own named steps; in a session
  // the shared text's per-peer undo (bindCollaboration).
  const collab = signal<CodeCollaboration | null>(null);
  const solo = editorHistory(editor, () => collab.get() === null);
  const history = computed<CodeHistory>(() => collab.get()?.history ?? solo);

  // ── Dropdowns ───────────────────────────────────────────────────────────
  const objectValue = signal<string>(GENERAL);
  const procedureValue = signal<string>(DECLARATIONS);
  const objectSelect = new Select()
    .bindOptions(computed(() => objectOptions(store.eventObjects.get()).map((o) => ({ ...o }))))
    .bindValue(objectValue)
    .onChange((object) => {
      objectValue.set(object);
      // VB6: choosing an object jumps to (or stubs) its default event.
      if (object === GENERAL) {
        procedureValue.set(DECLARATIONS);
        reveal({ line: 1, col: 1 });
        return;
      }
      const target = store.eventObjects.get().find((o) => o.name === object);
      const event = target?.events[0];
      if (event) showHandler(object, event);
    })
    // Shrinks before the buttons do: a narrow Code pane keeps every button.
    .w(200)
    .minW(90)
    .shrink(1);
  const procedureSelect = new Select()
    .bindOptions(
      computed(() =>
        procedureOptions(
          tree.get(),
          formName.get(),
          store.eventObjects.get(),
          objectValue.get(),
        ).map((o) => ({
          value: o.value,
          label: o.label,
          // A handled event carries a mark (VB6 shows it in bold).
          ...(o.defined ? { trailingIcon: "check" } : {}),
        })),
      ),
    )
    .bindValue(procedureValue)
    .onChange((procedure) => {
      procedureValue.set(procedure);
      const object = objectValue.get();
      if (object !== GENERAL) {
        showHandler(object, procedure);
        return;
      }
      if (procedure === DECLARATIONS) {
        reveal({ line: 1, col: 1 });
        return;
      }
      const member = generalMemberBySignature(tree.get(), formName.get(), procedure);
      if (member) reveal({ line: member.startLine, col: 1 });
    })
    // Shrinks before the buttons do: a narrow Code pane keeps every button.
    .w(200)
    .minW(90)
    .shrink(1);

  // The dropdowns follow the caret (Full Module view; Procedure View shows
  // one procedure, whose entry is already chosen).
  effect(() => {
    const line = caretLine.get();
    const at = dropdownsAt(tree.get(), formName.get(), store.eventObjects.get(), line);
    untrack(() => {
      objectValue.set(at.object);
      procedureValue.set(at.procedure);
    });
  });

  // ── View buttons + Add Procedure ────────────────────────────────────────
  const modeButton = (value: CodeViewMode, icon: string, tip: string) =>
    new ToolButton()
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .bindActive(computed(() => mode.get() === value))
      .bindDisabled(computed(() => value === "procedure" && collab.get() !== null))
      .onClick(() => setMode(value));
  const readOnly = computed(() => store.running.get() || store.readOnly.get());
  const bookmarkButton = (icon: string, tip: string, run: () => void) =>
    new ToolButton()
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .onClick(() => {
        run();
        editor.focus();
      });
  const insertFile = new ToolButton()
    .icon("file-text")
    .tooltip("Insert File…")
    .ariaLabel("Insert File")
    .bindDisabled(readOnly)
    .onClick(() => void insertFromFile());
  async function insertFromFile(): Promise<void> {
    const text = await opts.pickText();
    if (text === null || readOnly.get()) return;
    opts.onShow();
    editor.focus();
    editor.insertAtCursor(text);
  }
  const addProcedure = new ToolButton()
    .icon("plus")
    .tooltip("Add Procedure…")
    .ariaLabel("Add Procedure")
    .onClick(() => void openAddProcedure());
  const header = new Toolbar()
    .flexNone()
    .children([
      objectSelect,
      procedureSelect,
      new Spacer(),
      modeButton("procedure", "note", "Procedure View"),
      modeButton("module", "article", "Full Module View"),
      new ToolbarSeparator(),
      addProcedure,
      insertFile,
      new ToolbarSeparator(),
      bookmarkButton("bookmark", "Toggle Bookmark", () => editor.toggleBookmark()),
      bookmarkButton("chevron-down", "Next Bookmark", () => editor.nextBookmark()),
      bookmarkButton("chevron-up", "Previous Bookmark", () => editor.previousBookmark()),
      bookmarkButton("close", "Clear All Bookmarks", () => editor.clearBookmarks()),
    ]);

  // ── Text ⇄ store ────────────────────────────────────────────────────────
  function sliceRange(): LineRange | null {
    // The procedure the caret is in (or the first one) becomes the buffer.
    const hit = memberAt(tree.get(), caretLine.get());
    if (hit) return { startLine: hit.member.startLine, endLine: hit.member.endLine };
    const first = tree.get().classes.find((c) => c.name === formName.get())?.members[0];
    return first ? { startLine: first.startLine, endLine: first.endLine } : null;
  }

  function show(text: string): void {
    // A shared text drives the editor itself: a whole-document setValue
    // would reach the other peers as delete-everything-and-retype.
    if (untrack(() => collab.get())) return;
    if (editor.getValue() !== text) editor.setValue(text);
  }

  function setMode(next: CodeViewMode, at?: LineRange | null): void {
    const code = store.code.get();
    if (next === "procedure") {
      if (untrack(() => collab.get())) return;
      const r = at ?? sliceRange();
      if (!r) return; // no procedure to show
      range = r;
      mode.set("procedure");
      show(sliceProcedure(code, r));
    } else {
      // Leaving Procedure View keeps the caret on that procedure.
      const from = range;
      range = null;
      mode.set("module");
      show(code);
      if (from) {
        editor.setSelection({ line: from.startLine, col: 1 });
        caretLine.set(from.startLine);
      }
    }
  }

  editor.onChange((text) => {
    solo.changed();
    if (mode.get() === "module") {
      if (text === store.code.get()) return;
      lastSet = text;
      store.setCode(text);
      return;
    }
    if (!range) return;
    const spliced = spliceProcedure(store.code.get(), range, text);
    // Breakpoints below the procedure are not in the editor: they move by
    // however much the procedure grew or shrank.
    store.debug?.shift(range.endLine, spliced.range.endLine - range.endLine);
    range = spliced.range;
    if (spliced.source === store.code.get()) return;
    lastSet = spliced.source;
    store.setCode(spliced.source);
  });
  editor.onSelectionChange(({ line }) => {
    caretLine.set(mode.get() === "procedure" && range ? range.startLine + line - 1 : line);
  });

  // An edit from elsewhere (a handler stub, a rename, an undo of one, a
  // revert) reaches the editor. This view's own last edit is not echoed.
  effect(() => {
    const code = store.code.get();
    untrack(() => {
      if (code === lastSet) return;
      lastSet = null;
      if (mode.get() === "module") show(code);
      else setMode("module");
    });
  });

  // Completion: the file's own scope (Me, every control, Forms, Wrench's
  // library classes, handler names), then the Wren stdlib and scriptable apps.
  effect(() => {
    editor.completions({ symbols: [...store.completion.get(), ...opts.libraryScope.get()] });
  });

  // Separators and marks are full-module lines; Procedure View shifts them.
  effect(() => {
    const inModule = mode.get() === "module";
    editor.separators(inModule ? separatorLines(tree.get(), store.code.get()) : []);
    const list = diagnostics.get();
    if (inModule || !range) {
      editor.diagnostics(list);
      return;
    }
    const r = range;
    editor.diagnostics(
      list
        .filter((d) => d.line >= r.startLine && d.line <= r.endLine)
        .map((d) => ({ ...d, line: d.line - r.startLine + 1 })),
    );
  });

  // ── Debugger ────────────────────────────────────────────────────────────
  // The gutter is always there in Wrench (a breakpoint can be set before a
  // Run). Marks and the execution line are full-module lines; Procedure View
  // shows the ones inside its procedure, shifted.
  const debug = store.debug;
  const toBuffer = (line: number): number | null => {
    if (mode.get() === "module" || !range) return line;
    return line >= range.startLine && line <= range.endLine ? line - range.startLine + 1 : null;
  };
  const toModule = (line: number): number =>
    mode.get() === "procedure" && range ? range.startLine + line - 1 : line;
  if (debug) {
    effect(() => {
      mode.get();
      store.code.get();
      const lines = debug.breakpoints.get();
      editor.breakpoints(lines.flatMap((n) => toBuffer(n) ?? []));
    });
    effect(() => {
      mode.get();
      const line = debug.executionLine.get();
      editor.executionLine(line === null ? null : toBuffer(line));
    });
    effect(() => {
      const on = debug.paused.get();
      editor.dataTips(on);
    });
    editor.onToggleBreakpoint((line) => debug.toggle(toModule(line)));
    // The editor moved its marks with an edit (before the edit reaches
    // onChange, so Procedure View's range is still the old one).
    editor.onBreakpointsMoved((lines) => {
      if (mode.get() === "module" || !range) {
        debug.set(lines);
        return;
      }
      const r = range;
      const outside = debug.breakpoints.get().filter((n) => n < r.startLine || n > r.endLine);
      debug.set([...outside, ...lines.map((n) => r.startLine + n - 1)]);
    });
    let hoverSerial = 0;
    editor.onHoverExpression((hover) => {
      const serial = ++hoverSerial;
      if (!hover) {
        editor.dataTip(null);
        return;
      }
      void debug.tip(hover.expression).then((text) => {
        if (serial !== hoverSerial || text === null) return;
        editor.dataTip({ line: hover.line, col: hover.col, text });
      });
    });
  } else {
    editor.breakpoints(null);
  }

  // ── Navigation ──────────────────────────────────────────────────────────
  function reveal(caret: Caret): void {
    opts.onShow();
    if (mode.get() === "procedure") {
      const hit = memberAt(tree.get(), caret.line);
      if (hit) {
        setMode("procedure", { startLine: hit.member.startLine, endLine: hit.member.endLine });
        editor.setSelection({ line: caret.line - hit.member.startLine + 1, col: caret.col });
      } else {
        setMode("module");
        editor.setSelection(caret);
      }
    } else {
      show(store.code.get());
      editor.setSelection(caret);
    }
    caretLine.set(caret.line);
    editor.focus();
  }

  function showHandler(object: string, event: string): void {
    const caret = store.ensureHandler(object, event);
    if (caret) reveal(caret);
  }

  async function openAddProcedure(): Promise<void> {
    const name = new Input().value("").placeholder("Name").w(220);
    const kind = signal<ProcedureKind>(store.procedureKind);
    const body = new Box()
      .flexCol()
      .gap(10)
      .children([
        new FormRow("Name:", name, { labelWidth: 60 }),
        new FormRow(
          "Type:",
          new Segmented<ProcedureKind>(
            [
              { value: "method", label: "Method" },
              { value: "getter", label: "Getter" },
              { value: "setter", label: "Setter" },
              { value: "static", label: "Static" },
            ],
            kind,
          ),
          { labelWidth: 60 },
        ),
        new Label("Wren method names start with a lowercase letter.").size(12).color(fg(0.6)),
      ]);
    const ok = await customDialog({
      title: "Add Procedure",
      body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: opts.window,
    });
    if (ok !== true) return;
    const text = name.getValue().trim();
    if (!/^[a-z_][A-Za-z0-9_]*$/.test(text) || NAME_RE.test(text)) {
      await customDialog({
        title: "Add Procedure",
        body: new Label(`"${text}" is not a procedure name: start it with a lowercase letter.`),
        okLabel: "OK",
        cancel: false,
        parent: opts.window,
      });
      return;
    }
    const k = kind.get();
    const caret = store.addProcedure(k, text, k === "setter" ? ["value"] : []);
    if (caret) reveal(caret);
  }

  const pane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .bg(bgInput())
    .ariaLabel("Code")
    .children([header, new Box().flexCol().grow().minH(0).clip().child(editor)]);
  show(store.code.get());

  return {
    pane,
    editor,
    reveal,
    showHandler,
    setDiagnostics: (list) => diagnostics.set(list),
    canUndo: () => history.get().canUndo(),
    canRedo: () => history.get().canRedo(),
    undo: () => history.get().undo(),
    redo: () => history.get().redo(),
    history,
    bindCollaboration(next) {
      if (next) {
        if (mode.get() === "procedure") setMode("module");
        // yCollab expects the editor to start from the shared text.
        if (editor.getValue() !== next.text()) editor.setValue(next.text());
        collab.set(next);
        editor.collaboration(next.id);
      } else {
        editor.collaboration(null);
        collab.set(null);
        show(store.code.get());
      }
      solo.changed();
    },
    insert(text) {
      if (readOnly.get()) return;
      opts.onShow();
      editor.focus();
      editor.insertAtCursor(text);
    },
    caretLine: () => caretLine.get(),
    expression: () => editor.expressionAtCaret(),
  };
}
