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

import { standardShortcut } from "../../../sdk/gui/shortcuts.ts";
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
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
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
} from "../../wrench-runtime/code-model.ts";
import {
  definitionOf,
  foldRegions,
  hoverDoc,
  type CodeTarget,
  type CodeUnit,
  type HoverDoc,
} from "./code-nav.ts";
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

/** The debugger's view of one file, in the file's own lines. */
export interface CodeDebug {
  readonly breakpoints: ReadSignal<readonly number[]>;
  toggle(line: number): void;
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
  undo(): void;
  redo(): void;
  /** The editor's named undo steps: CodeMirror's own, or — while bound to a
   *  shared text — the session's per-peer undo. Changes when that swaps. */
  readonly history: ReadSignal<CodeHistory>;
  /** Bind to a shared text (null unbinds). */
  bindCollaboration(collaboration: CodeCollaboration | null): void;
  /** The caret's line in the file. */
  caretLine(): number;
  /** The selection, or the expression at the caret (Quick Watch). */
  expression(): string;
  /** Go to Definition of the expression at the caret; false when it is not
   *  the project's own code. */
  goToDefinition(): boolean;
  /** The editor's own commands — Find, folding, procedures, bookmarks — as
   *  menu rows (the document menu's Code). */
  menuItems(): MenuItem[];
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
  /** This file's id, and every file of the project (hover docs and Go to
   *  Definition read their outlines). */
  readonly unit: string;
  readonly units: ReadSignal<readonly CodeUnit[]>;
  /** Show a place in some file's Code tab (Go to Definition). */
  readonly goTo: (target: CodeTarget) => void;
  /** Open Help at the page for a class (a hover's Open in Help). */
  readonly openHelp: (className: string) => void;
  /** Run one of the IDE's commands (View Object, the debugger's) — the same
   *  actions its keys and menus run. */
  readonly command: (name: string) => void;
  /** A command's key, as the toolbar's tooltip shows it ("F9"), or null. */
  readonly shortcut: (name: string) => string | null;
}

export function buildCodeView(store: CodeSource, opts: CodeViewOpts): CodeView {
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
  // The IDE's commands that act on this file: View Object and the
  // debugger's, run through the IDE's own actions.
  const ideButton = (icon: string, tip: string, command: string) =>
    new ToolButton()
      .icon(icon)
      .tooltip(tip)
      .ariaLabel(tip)
      .shortcut(opts.shortcut(command))
      .onClick(() => opts.command(command));
  const paused = store.debug?.paused;
  const header = new Toolbar()
    .flexNone()
    .ariaLabel("Code")
    .children([
      objectSelect,
      procedureSelect,
      new Spacer(),
      ideButton("wrench", "View Object", "view-object"),
      new ToolbarSeparator(),
      ideButton("circle", "Toggle Breakpoint", "debug-toggle-breakpoint"),
      ideButton("search", "Quick Watch", "debug-quick-watch").bindDisabled(
        computed(() => !paused?.get()),
      ),
      ideButton("arrow-right", "Go to Definition", "go-to-definition"),
      new ToolbarSeparator(),
      editorButton("minus-box", "Collapse All", () => editor.foldAll()),
      editorButton("plus-box", "Expand All", () => editor.unfoldAll()),
      new ToolbarSeparator(),
      addProcedure,
      insertFile,
      new ToolButton()
        .icon("bookmark")
        .tooltip("Bookmarks")
        .ariaLabel("Bookmarks")
        .menu(() => bookmarkMenuItems()),
    ]);
  function menuItems(): MenuItem[] {
    const edit = (label: string, iconName: string, run: () => void, disabled = false) => ({
      label,
      iconName,
      disabled,
      action: () => {
        run();
        editor.focus();
      },
    });
    return [
      { ...edit("Find…", "search", () => editor.openSearch()), shortcut: standardShortcut("find") },
      edit("Collapse All", "minus-box", () => editor.foldAll()),
      edit("Expand All", "plus-box", () => editor.unfoldAll()),
      { separator: true },
      edit("Add Procedure…", "plus", () => void openAddProcedure(), readOnly.get()),
      edit("Insert File…", "file-text", () => void insertFromFile(), readOnly.get()),
      { separator: true },
      { label: "Bookmarks", iconName: "bookmark", items: bookmarkMenuItems },
    ];
  }
  function bookmarkMenuItems(): MenuItem[] {
    const row = (label: string, iconName: string, run: () => void): MenuItem => ({
      label,
      iconName,
      action: () => {
        run();
        editor.focus();
      },
    });
    const none = editor.bookmarkCount() === 0;
    return [
      row("Toggle Bookmark", "bookmark", () => editor.toggleBookmark()),
      { ...row("Next Bookmark", "chevron-down", () => editor.nextBookmark()), disabled: none },
      {
        ...row("Previous Bookmark", "chevron-up", () => editor.previousBookmark()),
        disabled: none,
      },
      {
        ...row("Clear All Bookmarks", "close", () => editor.clearBookmarks()),
        disabled: none,
      },
    ];
  }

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
  editor.onSelectionChange(({ line }) => caretLine.set(line));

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

  // Completion: the file's own scope (this, every control, Forms, Wrench's
  // library classes, handler names), then the Wren stdlib and scriptable apps.
  effect(() => {
    editor.completions({ symbols: [...store.completion.get(), ...opts.libraryScope.get()] });
  });

  // Separators above procedures; every class and member folds.
  effect(() => {
    editor.separators(separatorLines(tree.get(), store.code.get()));
    editor.foldRanges(foldRegions(tree.get()));
  });
  effect(() => void editor.diagnostics(diagnostics.get()));

  // ── Debugger ────────────────────────────────────────────────────────────
  // The gutter is always there in Wrench (a breakpoint can be set before a
  // Run).
  const debug = store.debug;
  if (debug) {
    effect(() => void editor.breakpoints(debug.breakpoints.get()));
    effect(() => void editor.executionLine(debug.executionLine.get()));
    editor.onToggleBreakpoint((line) => debug.toggle(line));
    // The editor moved its marks with an edit.
    editor.onBreakpointsMoved((lines) => debug.set(lines));
  } else {
    editor.breakpoints(null);
  }

  // ── Hover: a stopped program's value, else what the name is ────────────
  // Always on: at design time a hover answers from code-nav (the user's own
  // code, or the object model's descriptions); in break mode the debugger's
  // value wins and the docs are the fallback.
  editor.dataTips(true);
  const docFor = (expression: string): HoverDoc | null => {
    const library = opts.libraryScope.get();
    return hoverDoc(
      expression,
      opts.unit,
      opts.units.get(),
      [...store.completion.get(), ...library],
      library,
    );
  };
  let hoverSerial = 0;
  let shownHelp: string | null = null;
  editor.onHoverExpression((hover) => {
    const serial = ++hoverSerial;
    shownHelp = null;
    if (!hover) {
      editor.dataTip(null);
      return;
    }
    const docTip = () => {
      const doc = docFor(hover.expression);
      if (!doc) return;
      shownHelp = doc.helpClass ?? null;
      editor.dataTip({
        line: hover.line,
        col: hover.col,
        text: doc.text,
        ...(doc.detail ? { detail: doc.detail } : {}),
        ...(doc.helpClass ? { link: "Open in Help" } : {}),
      });
    };
    if (!debug?.paused.get()) {
      docTip();
      return;
    }
    void debug.tip(hover.expression).then((text) => {
      if (serial !== hoverSerial) return;
      if (text === null) docTip();
      else editor.dataTip({ line: hover.line, col: hover.col, text });
    });
  });
  editor.onDataTipLink(() => {
    if (shownHelp) opts.openHelp(shownHelp);
  });

  // ── Go to Definition (F12, or the right-click menu) ─────────────────────
  const definitionAtCaret = (): CodeTarget | null => {
    const expression = editor.expressionAtCaret();
    return expression ? definitionOf(expression, opts.unit, opts.units.get()) : null;
  };
  function goToDefinition(): boolean {
    const target = definitionAtCaret();
    if (target) opts.goTo(target);
    return target !== null;
  }
  const shortcutOf = (command: string) => {
    const shortcut = opts.shortcut(command);
    return shortcut ? { shortcut } : {};
  };
  // The editor has already moved the caret to the pressed place.
  editor.onRightClick((sample) => {
    const target = definitionAtCaret();
    const expression = editor.expressionAtCaret();
    const doc = expression ? docFor(expression) : null;
    const items: MenuItem[] = [
      {
        label: "Go to Definition",
        iconName: "arrow-right",
        ...shortcutOf("go-to-definition"),
        disabled: target === null,
        action: () => {
          if (target) opts.goTo(target);
        },
      },
      {
        label: "Open in Help",
        iconName: "book",
        disabled: !doc?.helpClass,
        action: () => {
          if (doc?.helpClass) opts.openHelp(doc.helpClass);
        },
      },
      { separator: true },
      ...(debug
        ? [
            {
              label: "Toggle Breakpoint",
              iconName: "circle",
              ...shortcutOf("debug-toggle-breakpoint"),
              action: () => debug.toggle(caretLine.get()),
            },
          ]
        : []),
      {
        label: "Toggle Bookmark",
        iconName: "bookmark",
        action: () => void editor.toggleBookmark(),
      },
      { separator: true },
      {
        label: "Find…",
        iconName: "search",
        shortcut: standardShortcut("find"),
        action: () => void editor.openSearch(),
      },
    ];
    openContextMenu(sample.x, sample.y, items, opts.window.requireEnvironment());
  });

  // ── Navigation ──────────────────────────────────────────────────────────
  function reveal(caret: Caret, focus = true): void {
    opts.onShow();
    show(store.code.get());
    editor.setSelection(caret);
    caretLine.set(caret.line);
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
    // A control's name is a getter of the form's run class: a member named
    // like it would be hidden by it.
    const control = store.eventObjects.get().some((o) => o.name === text);
    if (!/^[a-z_][A-Za-z0-9_]*$/.test(text) || control) {
      await customDialog({
        title: "Add Procedure",
        body: new Label(
          control
            ? `"${text}" is a control on this form; name the procedure something else.`
            : `"${text}" is not a procedure name: start it with a lowercase letter.`,
        ),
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
    expression: () => editor.expressionAtCaret(),
    goToDefinition,
    menuItems,
  };
}
