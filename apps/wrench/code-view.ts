// Wrench Code tab — UI only. A `Form1 [Code]` or `Module1 [Code]` pane: VB6's
// Object and Procedure dropdowns above a `CodeEditor` over the file's one
// Wren text (a module has only (General)), with a rule above every procedure
// and every class and member foldable. Every text edit goes to its source (a
// CodeSource's setCode); the outline (code-model.ts) decides what the
// dropdowns, separators and folds show. The code stays editable while the
// program runs: index.ts applies each edit to the running program (Edit and
// Continue).
// Hovering a name shows what it is (code-nav.ts: the user's own members, or
// the object model's descriptions with an Open in Help link); F12 or the
// right-click menu goes to its definition.
// The debugger (F18): a breakpoint gutter over the file's lines (marks
// follow the text as it is edited), the line a stopped program resumes at,
// and data tips while it is stopped.

import { liveMenu } from "../../sdk/gui/menu.ts";
import { standardShortcut } from "../../sdk/gui/shortcuts.ts";
import {
  Box,
  CodeEditor,
  FormRow,
  Input,
  Segmented,
  Select,
  Spacer,
  Menu,
  Toolbar,
  ToolbarSeparator,
  computed,
  effect,
  signal,
  untrack,
  inputColor as bgInput,
  foregroundColor as fg,
  type CodeEditorDiagnostic,
  type ReadSignal,
  type Window,
  Text,
  Button,
} from "../../sdk/gui/toolkit.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import {
  DECLARATIONS,
  GENERAL,
  dropdownsAt,
  generalMemberBySignature,
  objectOptions,
  outline,
  procedureOptions,
  separatorLines,
  type Caret,
  type EventObject,
  type ProcedureKind,
} from "../../sdk/wren/runtime/code-model.ts";
import { foldRegions } from "./code-nav.ts";
import { wireCodeLanguage } from "../../sdk/wren/language/editor.ts";
import type { WrenLanguageService } from "../../sdk/wren/language/service.ts";
import type { TypingLevel } from "../../sdk/wren/language/types.ts";
import type {
  Definition,
  HelpRef,
  CodeActionCommand,
  ReferencesResult,
  RenamePlan,
} from "../../sdk/wren/language/types.ts";
import type {
  CodeEditorBounds,
  CodeEditorTestMark,
  CodeEditorTextEdit,
} from "../../sdk/gui/toolkit.ts";
import { bookmarkCommands, foldCommands } from "../../sdk/gui/code-editor-commands.ts";
import { editorHistory, type HistoryLabel, type HistoryTimeline } from "../../sdk/lib/history.ts";
import type { CodeEditorCollaborationId } from "../../sdk/platform/renderer/types.ts";

/** A labeled undo history (the History panel's shape — WindowHistory). */
export interface CodeHistory {
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): unknown;
  redo(): unknown;
  timeline(): HistoryTimeline;
  jumpTo(position: number): unknown;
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
  /** Add Procedure's first choice: Method on a form, Static on a module. */
  readonly procedureKind: ProcedureKind;
  setCode(code: string): void;
  /** Find or insert a handler; the caret for its body, or null. */
  ensureHandler(object: string, event: string): Caret | null;
  addProcedure(kind: ProcedureKind, name: string, params?: readonly string[]): Caret | null;
  /** The debugger's side of this file. */
  readonly debug?: CodeDebug;
  /** A test file's ▶ marks: one per suite, section and test line, coloured
   *  by its last result (absent: no run gutter). */
  readonly testMarks?: ReadSignal<readonly CodeEditorTestMark[]>;
  /** A ▶ was clicked: its line and where it is drawn. */
  onTestMark?(line: number, bounds: CodeEditorBounds): void;
}

/** The debugger's view of one file, in the file's own lines. */
export interface CodeDebug {
  readonly breakpoints: ReadSignal<readonly number[]>;
  toggle(line: number): unknown;
  /** Replace the set (an edit moved the marks). */
  set(lines: readonly number[]): void;
  /** Where the stopped program resumes, when that is in this file. */
  readonly executionLine: ReadSignal<number | null>;
  /** Break mode: data tips are on. */
  readonly paused: ReadSignal<boolean>;
  /** A data tip's text for an expression, or null for none. */
  tip(expression: string): Promise<string | null>;
}

export interface CodeView {
  readonly pane: Box;
  readonly editor: CodeEditor;
  /** Show the Code tab's editor at a caret (a handler body, an error line);
   *  `focus: false` moves the caret without taking the keyboard (the
   *  Outline's arrow keys stay in the Outline). */
  reveal(caret: Caret, focus?: boolean): void;
  /** Find or create a handler and put the caret in it. */
  showHandler(object: string, event: string): void;
  setDiagnostics(list: readonly CodeEditorDiagnostic[]): void;
  canUndo(): boolean;
  canRedo(): boolean;
  undo(): unknown;
  redo(): unknown;
  /** The editor's named undo steps: CodeMirror's own, or — while bound to a
   *  shared text — the session's per-peer undo. Changes when that swaps. */
  readonly history: ReadSignal<CodeHistory>;
  /** Bind to a shared text (null unbinds). */
  bindCollaboration(collaboration: CodeCollaboration | null): void;
  /** The caret's line in the file. */
  caretLine(): number;
  /** The caret's line and column in the file. */
  caret(): Caret;
  /** The selection, or the expression at the caret (Quick Watch). */
  expression(): string;
  /** Go to Definition of the expression at the caret; false when it has
   *  none. */
  goToDefinition(): boolean;
  /** Find All References of what the caret is on. */
  findReferences(): boolean;
  /** Open the Rename prompt for what the caret is on. */
  renameSymbol(): void;
  /** Every mark in this file (the compiler's, a Run's, the language
   *  service's), line order. */
  readonly problems: ReadSignal<readonly CodeEditorDiagnostic[]>;
  /** The caret to the next / previous problem in this file; false when it
   *  has none. */
  goToProblem(forward: boolean): boolean;
  /** Another file changed: ask the language service again. */
  refreshDiagnostics(): void;
  /** Apply a rename's edits to this file as one step named `label` (the
   *  caret, bookmarks and breakpoints follow the text). */
  applyEdits(edits: readonly CodeEditorTextEdit[], label: string): void;
  /** Whether its code takes no edits now (a Run, a peer with no host). */
  readOnly(): boolean;
  /** Add Procedure…: the sheet that writes a new procedure. */
  addProcedure(): Promise<void>;
  /** Insert File…: a text file's contents at the caret. */
  insertFile(): Promise<void>;
  /** The Bookmarks rows (Toggle, Next, Previous, Clear All), made fresh. */
  bookmarkItems(): Menu[];
  /** Quick fixes and refactorings at the caret (Ctrl+.). */
  showCodeActions(): void;
  /** Format this file, or the selected lines; one step each. */
  formatDocument(): boolean;
  formatSelection(): boolean;
  /** Go to Symbol in this file's palette (Ctrl+Shift+O), or the
   *  project's (Ctrl+T). */
  goToSymbol(scope: "project" | "file"): void;
  /** Format first when Format on Save is on (Ctrl+S; the app saves). */
  formatForSave(): void;
}

export interface CodeViewOpts {
  /** The project's Wren language service: hover, completion, definitions. */
  readonly language: WrenLanguageService;
  /** The IDE window (Add Procedure's sheet parent). */
  readonly window: Window;
  /** The Code tab should become the active tab. */
  readonly onShow: () => void;
  /** Insert File: pick a file and read its text; null when cancelled. */
  readonly pickText: () => Promise<string | null>;
  /** This file's unit id in the language service. */
  readonly unit: string;
  /** Show a definition (Go to Definition). */
  readonly goTo: (definition: Definition) => void;
  /** Open Help at the page for a class (a hover's Open in Help). */
  readonly openHelp: (help: HelpRef) => void;
  /** Run one of the IDE's commands (View Object, the debugger's) — the same
   *  actions its keys and menus run. */
  readonly command: (name: string) => unknown;
  /** A command's key, as the toolbar's tooltip shows it ("F9"), or null. */
  readonly shortcut: (name: string) => string | null;
  /** Show Find All References' result (the References panel). */
  readonly showReferences: (result: ReferencesResult) => void;
  /** Apply a rename plan through the project's engine (refactor.ts). */
  readonly rename: {
    apply(plan: Extract<RenamePlan, { ok: true }>): string | null;
    unitLabel(this: void, unit: string): string;
  };
  /** A code action's app command (Add Control): a refusal, or null. */
  readonly runCommand: (command: CodeActionCommand) => string | null;
  /** Wrench's Format on Save option. */
  readonly formatOnSave: ReadSignal<boolean>;
  /** The project's type checking level (Code ▸ Type Checking). */
  readonly typing: { get(): TypingLevel; set(level: TypingLevel): void };
  /** Whether Last Position has a previous place to jump back to. */
  readonly canGoBack: ReadSignal<boolean>;
  /** Called right before an in-file jump (Object/Procedure dropdown) so the
   *  IDE can record the caret's current position for Last Position. */
  readonly onNavigate?: (targetLine?: number) => void;
  /** Whether this editor takes the window's Code commands now (its tab is
   *  in front). */
  readonly active?: { get(): boolean };
}

export function buildCodeView(store: CodeSource, opts: CodeViewOpts): CodeView {
  // The last text this view put in the store, so an echo is not re-applied.
  let lastSet: string | null = null;
  const diagnostics = signal<readonly CodeEditorDiagnostic[]>([]);
  const caret = signal<Caret>({ line: 1, col: 1 });
  const caretLine = computed(() => caret.get().line);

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
    .bindEntries(computed(() => objectOptions(store.eventObjects.get()).map((o) => ({ ...o }))))
    .bindValue(objectValue)
    .onChange((object) => {
      objectValue.set(object);
      // VB6: choosing an object jumps to (or stubs) its default event.
      if (object === GENERAL) {
        procedureValue.set(DECLARATIONS);
        opts.onNavigate?.(1);
        reveal({ line: 1, col: 1 });
        return;
      }
      const target = store.eventObjects.get().find((o) => o.name === object);
      const event = target?.events[0];
      if (event) {
        opts.onNavigate?.();
        showHandler(object, event);
      }
    })
    // Shrinks before the buttons do: a narrow Code pane keeps every button.
    .w(200)
    .minW(90)
    .shrink(1);
  const procedureSelect = new Select()
    .bindEntries(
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
        opts.onNavigate?.();
        showHandler(object, procedure);
        return;
      }
      if (procedure === DECLARATIONS) {
        opts.onNavigate?.(1);
        reveal({ line: 1, col: 1 });
        return;
      }
      const member = generalMemberBySignature(tree.get(), formName.get(), procedure);
      if (member) {
        opts.onNavigate?.(member.startLine);
        reveal({ line: member.startLine, col: 1 });
      }
    })
    // Shrinks before the buttons do: a narrow Code pane keeps every button.
    .w(200)
    .minW(90)
    .shrink(1);

  // The dropdowns follow the caret.
  effect(() => {
    const line = caretLine.get();
    const at = dropdownsAt(tree.get(), formName.get(), store.eventObjects.get(), line);
    untrack(() => {
      objectValue.set(at.object);
      procedureValue.set(at.procedure);
    });
  });

  // ── Fold buttons + Add Procedure ────────────────────────────────────────
  const readOnly = computed(() => store.running.get() || store.readOnly.get());
  const editorButton = (icon: string, tip: string, run: () => void) =>
    new Button()
      .look("tool")
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .onClick(() => {
        run();
        editor.focus();
      });
  const insertFile = new Button()
    .look("tool")
    .icon("file-text")
    .tooltip("Insert File…")
    .ariaLabel("Insert File")
    .bindEnabled(computed(() => !readOnly.get()))
    .onClick(() => insertFromFile());
  async function insertFromFile(): Promise<void> {
    const text = await opts.pickText();
    if (text === null || readOnly.get()) return;
    opts.onShow();
    editor.focus();
    editor.insertAtCursor(text);
  }
  const addProcedure = new Button()
    .look("tool")
    .icon("plus")
    .tooltip("Add Procedure…")
    .ariaLabel("Add Procedure")
    .onClick(() => openAddProcedure());
  // The IDE's commands that act on this file: View Object and the
  // debugger's, run through the IDE's own actions.
  const ideButton = (icon: string, tip: string, command: string) =>
    new Button()
      .look("tool")
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .shortcut(opts.shortcut(command))
      .onClick(() => opts.command(command));
  const paused = store.debug?.paused;
  /** Toggle, then Next / Previous / Clear All — which need a bookmark. */
  const bookmarkRows = (): Menu[] => {
    const none = editor.bookmarkCount() === 0;
    return bookmarkCommands(editor).map((c, i) =>
      new Menu(c.label)
        .icon(c.icon)
        .enabled(!(i > 0 && none))
        .onClick(() => {
          c.run();
          editor.focus();
        }),
    );
  };

  const header = new Toolbar()
    .flexNone()
    .ariaLabel("Code")
    .children([
      objectSelect,
      procedureSelect,
      new Spacer(),
      ideButton("window-frame", "View Object", "view-object"),
      new ToolbarSeparator(),
      ideButton("circle", "Toggle Breakpoint", "debug-toggle-breakpoint"),
      ideButton("search", "Quick Watch", "debug-quick-watch").bindEnabled(
        computed(() => paused?.get() === true),
      ),
      ideButton("arrow-left", "Last Position", "last-position").bindEnabled(opts.canGoBack),
      ideButton("arrow-right", "Go to Definition", "go-to-definition"),
      new ToolbarSeparator(),
      ...foldCommands(editor).map((c) => editorButton(c.icon, c.label, c.run)),
      new ToolbarSeparator(),
      addProcedure,
      insertFile,
      new Button()
        .look("tool")
        .icon("bookmark")
        .tooltip("Bookmarks")
        .ariaLabel("Bookmarks")
        .menu(liveMenu("", bookmarkRows)),
    ]);
  // ── Text ⇄ store ────────────────────────────────────────────────────────
  function show(text: string): void {
    // A shared text drives the editor itself: a whole-document setValue
    // would reach the other peers as delete-everything-and-retype.
    if (untrack(() => collab.get())) return;
    if (editor.getValue() !== text) editor.setValue(text);
  }

  editor.onChange((text) => {
    solo.changed();
    if (text === store.code.get()) return;
    lastSet = text;
    store.setCode(text);
  });
  editor.onSelectionChange(({ line, col }) => {
    caret.set({ line, col });
  });

  // An edit from elsewhere (a handler stub, a rename, an undo of one, a
  // revert) reaches the editor. This view's own last edit is not echoed.
  effect(() => {
    const code = store.code.get();
    untrack(() => {
      if (code === lastSet) return;
      lastSet = null;
      show(code);
    });
  });

  // Separators above procedures; every class and member folds.
  effect(() => {
    editor.separators(separatorLines(tree.get(), store.code.get()));
    editor.foldRanges(foldRegions(tree.get()));
  });

  // ── Debugger ────────────────────────────────────────────────────────────
  // The gutter is always there in Wrench (a breakpoint can be set before a
  // Run).
  const debug = store.debug;
  if (debug) {
    effect(() => void editor.breakpoints(debug.breakpoints.get()));
    effect(() => void editor.executionLine(debug.executionLine.get()));
    editor.onToggleBreakpoint((line) => {
      debug.toggle(line);
    });
    // The editor moved its marks with an edit.
    editor.onBreakpointsMoved((lines) => {
      debug.set(lines);
    });
  } else {
    editor.breakpoints(null);
  }

  // ── Tests: a ▶ per test line in a test file ──────────────────────────────
  const testMarks = store.testMarks;
  if (testMarks) {
    effect(() => void editor.testMarks(testMarks.get()));
    editor.onTestMarkClick((line, bounds) => store.onTestMark?.(line, bounds));
  }

  // ── Hover, completion, Go to Definition (wren/language/editor.ts) ──────
  // Always on: at design time a hover answers from the language service; in
  // break mode the debugger's value wins and the docs are the fallback.
  const language = wireCodeLanguage(editor, {
    typing: opts.typing,
    ...(opts.active ? { active: opts.active } : {}),
    service: opts.language,
    unit: opts.unit,
    window: opts.window,
    goTo: opts.goTo,
    openHelp: opts.openHelp,
    showReferences: opts.showReferences,
    rename: opts.rename,
    // The compiler's and a Run's marks, with the language service's own.
    externalDiagnostics: diagnostics,
    // A fix or a format is one step — in a session, this peer's named step
    // in the shared text's history (applyEdits below).
    applyEdits: (edits, label) => {
      applyEdits(edits, label);
    },
    runCommand: opts.runCommand,
    formatOnSave: opts.formatOnSave,
    unitLabel: opts.rename.unitLabel,
    ...(debug ? { values: { paused: debug.paused, tip: (e: string) => debug.tip(e) } } : {}),
    moreMenuItems: () => [
      new Menu("Last Position")
        .icon("arrow-left")
        .shortcutHint(opts.shortcut("last-position"))
        .enabled(opts.canGoBack.get())
        .onClick(() => opts.command("last-position")),
      new Menu().separator(),
      ...(debug
        ? [
            new Menu("Toggle Breakpoint")
              .icon("circle")
              .shortcutHint(opts.shortcut("debug-toggle-breakpoint"))
              .onClick(() => debug.toggle(caretLine.get())),
          ]
        : []),
      new Menu("Toggle Bookmark").icon("bookmark").onClick(() => void editor.toggleBookmark()),
      new Menu().separator(),
      new Menu("Find…")
        .icon("search")
        .shortcutHint(standardShortcut("find"))
        .onClick(() => void editor.openSearch()),
    ],
  });

  function applyEdits(edits: readonly CodeEditorTextEdit[], label: string): void {
    // In a session the shared text's per-peer undo names the step; solo,
    // CodeMirror's history takes the label with the edit.
    collab.get()?.history.record(label);
    editor.applyEdits(edits, label);
  }

  // ── Navigation ──────────────────────────────────────────────────────────
  function reveal(next: Caret, focus = true): void {
    opts.onShow();
    show(store.code.get());
    editor.setSelection(next);
    caret.set(next);
    if (focus) editor.focus();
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
          new Segmented<ProcedureKind>([
            { value: "method", label: "Method" },
            { value: "getter", label: "Getter" },
            { value: "setter", label: "Setter" },
            { value: "static", label: "Static" },
          ])
            .bindValue(kind)
            .onChange((value) => {
              kind.set(value);
            }),
          { labelWidth: 60 },
        ),
        new Text("Wren method names start with a lowercase letter.").size(12).foreground(fg(0.6)),
      ]);
    const ok = await customDialog({
      title: "Add Procedure",
      body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: opts.window,
    }).result();
    if (ok !== true) return;
    const text = name.getValue().trim();
    // A control's name is a getter of the form's run class: a member named
    // like it would be hidden by it.
    const control = store.eventObjects.get().some((o) => o.name === text);
    if (!/^[a-z_][A-Za-z0-9_]*$/.test(text) || control) {
      await customDialog({
        title: "Add Procedure",
        body: new Text(
          control
            ? `"${text}" is a control on this form; name the procedure something else.`
            : `"${text}" is not a procedure name: start it with a lowercase letter.`,
        ),
        okLabel: "OK",
        cancel: false,
        parent: opts.window,
      }).result();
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
    .background(bgInput())
    .ariaLabel("Code")
    .children([header, new Box().flexCol().grow().minH(0).clip().child(editor)]);
  show(store.code.get());

  return {
    pane,
    editor,
    reveal,
    showHandler,
    setDiagnostics: (list) => {
      diagnostics.set(list);
    },
    canUndo: () => history.get().canUndo(),
    canRedo: () => history.get().canRedo(),
    undo: () => history.get().undo(),
    redo: () => history.get().redo(),
    history,
    bindCollaboration(next) {
      if (next) {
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
    caretLine: () => caretLine.get(),
    caret: () => caret.get(),
    expression: () => editor.expressionAtCaret(),
    goToDefinition: () => language.goToDefinition(),
    findReferences: () => language.findReferences(),
    renameSymbol: () => {
      language.renameSymbol();
    },
    problems: language.problems,
    goToProblem: (forward) => language.goToProblem(forward),
    refreshDiagnostics: () => {
      language.refreshDiagnostics();
    },
    applyEdits,
    readOnly: () => readOnly.get(),
    addProcedure: () => openAddProcedure(),
    insertFile: () => insertFromFile(),
    bookmarkItems: bookmarkRows,
    showCodeActions: () => {
      language.showCodeActions();
    },
    formatDocument: () => language.formatDocument(),
    formatSelection: () => language.formatSelection(),
    goToSymbol: (scope) => {
      language.goToSymbol(scope);
    },
    formatForSave() {
      if (opts.formatOnSave.get()) language.formatDocument();
    },
  };
}
