// view.ts — Scribe's UI: toolbar, editor/REPL vertical split, Dictionary
// sidebar (a SplitView, per the toolkit-app-porting rule), statusbar. Widget
// construction + signal wiring only — VM/REPL state lives in store.ts,
// document/save lifecycle in index.ts, and the Dictionary model in sdk/system/scripting/internal/dictionary-model.ts. The editor is the
// toolkit's own `CodeEditor` widget (CodeMirror wrapped, DOM-free from this
// file's point of view) — no app-local DOM driver needed.

import {
  Menu,
  Box,
  Toolbar,
  Icon,
  Button,
  Console,
  type ConsoleEntryKind,
  StatusBar,
  StatusToggle,
  Spacer,
  SplitView,
  TabbedPane,
  EmptyState,
  CodeEditor,
  DataTable,
  ToolbarSeparator,
  accentColor as accent,
  foregroundColor as fg,
  warningColor as warn,
  windowColor as bgWindow,
  inputColor as bgInput,
  transparentColor as transparent,
  percent,
  type CodeEditorDiagnostic,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { Color } from "../../sdk/gui/toolkit.ts";
import { mountView, type ViewCx } from "../../sdk/gui/view.ts";
import {
  DICT_MIN_PX,
  DICT_DEFAULT_PX,
  SPLIT_MIN,
  SPLIT_MAX,
  SPLIT_DEFAULT,
  stackRows,
  variableRows,
  type ScribeDebugState,
} from "./store.ts";
import type { WrenDebugAction, WrenDebugPause } from "../../sdk/wren/index.ts";
import {
  buildDictionaryTree,
  type DictGroup,
  type DictItem,
  type Snippet,
} from "../../sdk/system/scripting.ts";
import { APPS } from "../../sdk/system/apps.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { wrenEditorPrefs } from "../../sdk/wren/language/editor-prefs.ts";
import {
  FIND_REFERENCES_CHORD,
  NEXT_PROBLEM_CHORD,
  PREVIOUS_PROBLEM_CHORD,
  RENAME_SYMBOL_CHORD,
  wireCodeLanguage,
} from "../../sdk/wren/language/editor.ts";
import { createReferencesView } from "../../sdk/wren/language/refactor-view.ts";
import { createProblemsView, problemsSummary } from "../../sdk/wren/language/problems-view.ts";
import { editorEdits } from "../../sdk/wren/language/edits.ts";
import { formatShortcut } from "../../sdk/gui/shortcuts.ts";
import { goToDefinition } from "../../sdk/wren/language/declaration-window.ts";
import { openWrenHelp, wrenLibrary } from "../../sdk/wren/language/desktop.ts";
import type { HelpRef } from "../../sdk/wren/language/types.ts";
import {
  bookmarkCommands,
  findMenuItems,
  foldCommands,
} from "../../sdk/gui/code-editor-commands.ts";
import { foldRegions, outline, separatorLines } from "../../sdk/wren/outline.ts";
import { codeOutlineTree } from "../../sdk/wren/code-outline-view.ts";

export interface ScribeViewOpts {
  onRun(): void;
  onStop(): void;
  onResetVm(): void;
  onClearOutput(): void;
  onReplSubmit(line: string): void;
  onEditorChange(value: string): void;
  onEditorUserEdit(): void;
  onToggleBreakpoint(line: number): void;
  /** An edit moved the breakpoint marks; `lines` is the new set. */
  onBreakpointsMoved(lines: readonly number[]): void;
  onDebugResume(action: WrenDebugAction): void;
  onDebugPause(): void;
  /** While stopped: a data tip's text for an expression in the selected
   *  frame, or null for none. */
  dataTip(expression: string, frame: number): Promise<string | null>;
  /** Ctrl+S: save now (formatted first when Format on Save is on). */
  onSave(): void;
  /** Scribe's Format on Save setting (every Scribe window shares it). */
  readonly formatOnSave: ReadSignal<boolean>;
  setFormatOnSave(on: boolean): void;
}

// ── Dictionary panel ─────────────────────────────────────────────────────

function dictRowView(
  item: Extract<DictItem, { kind: "row" }>,
  onInsert: (s: Snippet) => void,
): Widget {
  const btn = new Button()
    .flexCol()
    .items("stretch")
    .wFull()
    .align("left")
    .background(transparent())
    .foreground(fg(1))
    .noBorder()
    .rounded(0)
    .minW(0)
    .padT(4)
    .padR(10)
    .padB(4)
    .padL(28)
    .cursor("pointer")
    .hover(new Style().background(accent(0.12)))
    .active(new Style().background(accent(0.12)))
    .focusStyle(new Style().background(accent(0.12)).outline(accent(0.7), 1, -1, "dotted"))
    .onClick(() => onInsert(item.snippet))
    .child(new Text(item.sig).style("inline").codeFont().size(12).foreground(accent(1)).ellipsis());
  if (item.desc) {
    btn
      .child(new Text(item.desc).style("inline").size(11).foreground(fg(0.6)).ellipsis())
      .tooltip(item.desc);
  }
  return btn;
}

function dictItemView(item: DictItem, onInsert: (s: Snippet) => void): Widget {
  if (item.kind === "subhead") {
    return new Box()
      .padT(2)
      .padR(10)
      .padB(4)
      .padL(28)
      .foreground(fg(0.6))
      .size(12)
      .italic()
      .text(item.text);
  }
  if (item.kind === "grouphead") {
    return new Text(item.text)
      .style("section")
      .padT(4)
      .padR(10)
      .padB(2)
      .padL(18)
      .size(11)
      .letterSpacing(0.04)
      .foreground(fg(0.45));
  }
  return dictRowView(item, onInsert);
}

function dictGroupView(group: DictGroup, onInsert: (s: Snippet) => void): Box {
  const open = signal(group.defaultOpen);
  const head = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .padX(10)
    .padY(6)
    .cursor("pointer")
    .noSelect()
    .hover(new Style().background(fg(0.04)))
    .onClick(() => open.set(!open.get()))
    .child(new Icon(group.icon))
    .child(new Text(group.label).style("inline").weight(700));
  if (group.idLabel) {
    head
      .child(new Spacer())
      .child(new Text(group.idLabel).style("inline").foreground(fg(0.45)).size(12).codeFont());
  }
  const body = new Box().padB(6).bindVisible(open);
  for (const item of group.items) body.child(dictItemView(item, onInsert));
  return new Box().borderBottom(fg(0.08)).child(head).child(body);
}

function dictionaryPaneView(onInsert: (s: Snippet) => void): Box {
  const tree = buildDictionaryTree(APPS);
  const list = new Box().grow().minH(0).scrollY().thinScrollbar();
  for (const group of tree) list.child(dictGroupView(group, onInsert));
  if (tree.length <= 1) {
    list.child(new EmptyState("No app has declared a scriptable surface yet."));
  }
  const header = new Text("Dictionary").style("section").padX(10).padY(6).divider();
  return new Box()
    .flexCol()
    .flexNone()
    .w(DICT_DEFAULT_PX)
    .minW(DICT_MIN_PX)
    .maxW(percent(60))
    .background(bgWindow())
    .borderLeft(fg(0.15))
    .clip()
    .child(header)
    .child(list);
}

// ── Toolbar ──────────────────────────────────────────────────────────────

function toolButton(icon: string, label: string, tip: string, onClick: () => void): Button {
  return new Button()
    .look("tool")
    .child(new Icon(icon))
    .child(new Text(label).style("inline"))
    .tooltip(tip)
    .onClick(() => onClick());
}

function dictToggleButton(open: Signal<boolean>, onClick: () => void): Button {
  return new Button()
    .look("tool")
    .child(new Icon("book"))
    .child(new Text("Dictionary").style("inline"))
    .background(transparent())
    .tooltip("Toggle the Dictionary panel")
    .bindSelected(open)
    .selectedStyle(new Style().background(accent(0.15)).foreground(accent(1)))
    .onClick(() => onClick());
}

function debugButton(icon: string, tip: string, onClick: () => void): Button {
  return new Button()
    .look("tool")
    .child(new Icon(icon))
    .tooltip(tip)
    .ariaLabel(tip)
    .onClick(() => onClick());
}

// ── Debugger pane: Call Stack over Locals ────────────────────────────────

/** The language service's id for the one script a Scribe window edits. */
const SCRIPT_UNIT = "script";
/** The Console's prompt: a scratch unit that sees the script. */
const REPL_UNIT = "repl";
const OUTLINE_MIN_PX = 120;
const OUTLINE_DEFAULT_PX = 180;
const DEBUG_MIN_PX = 220;
const DEBUG_DEFAULT_PX = 300;

function debugPaneView(
  pause: Signal<WrenDebugPause | null>,
  selectedFrame: Signal<number>,
  running: () => boolean,
): Widget {
  const stack = new DataTable()
    .columns([
      { id: "function", header: "Function", width: 230 },
      { id: "line", header: "Line", width: 56, align: "right" },
    ])
    .bindData(
      computed(() => {
        const current = pause.get();
        const frame = selectedFrame.get();
        return (current ? stackRows(current) : []).map((row, i) => ({
          id: String(i),
          cells: [row.label, row.line ?? ""],
          selected: row.frame === frame,
          // A frame the debugger cannot show (a native one) is dimmed.
          muted: row.frame < 0,
        }));
      }),
    )
    .rowSelection()
    .onRowClick(({ id }) => {
      const current = pause.get();
      const row = current ? stackRows(current)[Number(id)] : undefined;
      if (row && row.frame >= 0) selectedFrame.set(row.frame);
    });
  const locals = new DataTable()
    .columns([
      { id: "name", header: "Name", width: 72 },
      { id: "value", header: "Value", width: 110 },
      { id: "type", header: "Type", width: 60 },
      { id: "scope", header: "Scope", width: 52 },
    ])
    .bindData(
      computed(() => {
        const current = pause.get();
        return (current ? variableRows(current, selectedFrame.get()) : []).map((row, i) => ({
          id: String(i),
          cells: [row.name, row.value, row.type, row.scope],
        }));
      }),
    );
  const section = (title: string, table: Widget) =>
    new Box()
      .flexCol()
      .grow()
      .minH(0)
      .child(new Text(title).style("section").padX(10).padY(6).divider())
      .child(new Box().grow().minH(0).scrollY().thinScrollbar().child(table));
  const split = new SplitView(section("Call Stack", stack), section("Locals", locals), {
    axis: "y",
    mode: "ratio",
    min: 0.15,
    max: 0.85,
    defaultRatio: 0.35,
    persistKey: "scribe.debugSplit",
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  });
  // Values from the last stop stay readable while the program runs on, dimmed.
  return new Box()
    .flexCol()
    .flexNone()
    .w(DEBUG_DEFAULT_PX)
    .minW(DEBUG_MIN_PX)
    .maxW(percent(60))
    .background(bgWindow())
    .borderLeft(fg(0.15))
    .clip()
    .bindOpacity(computed(() => (running() ? 0.55 : 1)))
    .child(split.grow().minH(0));
}

// ── Assembly ─────────────────────────────────────────────────────────────

function scribeView(cx: ViewCx, opts: ScribeViewOpts) {
  const dictOpen = signal(false);
  const busy = signal(false);
  const vmLabel = signal("VM idle");
  const vmState = signal<"running" | "error" | null>(null);
  const statusLineText = signal("Line 1, Col 1");
  const debugState = signal<ScribeDebugState>("idle");
  const pause = signal<WrenDebugPause | null>(null);
  const selectedFrame = signal(0);
  // Opens at the first stop of a Run and stays for its steps.
  const debugOpen = signal(false);
  const outlineOpen = signal(false);
  // The editor's text and caret, for the outline, folds and separators.
  const source = signal("");
  const caretLine = signal(1);
  const structure = computed(() => outline(source.get()));

  const editor = new CodeEditor()
    .grow()
    .minH(0)
    .language("wren")
    .lineNumbers()
    .breakpoints([])
    .onToggleBreakpoint((line) => opts.onToggleBreakpoint(line))
    .onBreakpointsMoved((lines) => opts.onBreakpointsMoved(lines))
    .onChange((v) => {
      source.set(v);
      opts.onEditorChange(v);
    })
    .onUserEdit(() => opts.onEditorUserEdit())
    .onSelectionChange(({ line, col }) => {
      caretLine.set(line);
      statusLineText.set(`Line ${line}, Col ${col}`);
    });

  // Every class and member folds; a rule sits above each later member.
  effect(() => {
    const tree = structure.get();
    editor.foldRanges(foldRegions(tree));
    editor.separators(separatorLines(tree, source.get()));
  });

  // Code intelligence: hover docs with Open in Help, completion, and Go to
  // Definition (F12, right-click) from the shared Wren language service. The
  // program is this one script; `import "random" for Random` names library
  // classes the service already knows. A stopped program's values win over
  // docs while hovering (data tips in the selected frame).
  // What is typed at the Console's prompt, for the service. A plain value,
  // not a signal: typing at the prompt must not re-run the script editor's
  // language effects (the prompt asks the service itself).
  let replSource = "";
  const language = createWrenLanguageService({
    // Code ▸ Type Checking, the desktop's setting for scripts.
    typing: () => wrenEditorPrefs().typing.get(),
    library: () => wrenLibrary().get(),
    provider: {
      units: () => [
        { id: SCRIPT_UNIT, source: source.get(), label: "this script" },
        { id: REPL_UNIT, source: replSource, label: "the Console", scratch: true },
      ],
    },
  });
  const navigation = {
    app: "scribe",
    service: language,
    goTo: (place: { line: number; col: number }) => {
      editor.setSelection({ line: place.line, col: place.col });
      editor.focus();
    },
    openHelp: (help: HelpRef) => void openWrenHelp(help, "scribe"),
  };
  // The editor has already moved the caret to the pressed place.
  const commandItem = (c: { icon: string; label: string; run(): void }): Menu =>
    new Menu(c.label).icon(c.icon).onClick(() => c.run());
  // Find All References lists into the References tab under the editor (the
  // Console's neighbour); a rename is one step in this script's history.
  const bottomTab = signal<"console" | "references" | "problems">("console");
  const referencesUsed = signal(false);
  // The compiler's marks and a Run's error (index.ts), shown with the
  // language service's own.
  const compiled = signal<readonly CodeEditorDiagnostic[]>([]);
  const references = createReferencesView({
    unitLabel: () => "this script",
    reveal(ref, focus) {
      editor.setSelection({ line: ref.line, col: ref.col });
      caretLine.set(ref.line);
      if (focus) editor.focus();
    },
    query: (symbol) => language.referencesOf(symbol),
  });
  // An edit or an undo re-asks a shown list, so its rows keep their lines.
  editor.onChange(() => references.programChanged());
  const code = wireCodeLanguage(editor, {
    service: language,
    unit: SCRIPT_UNIT,
    window: cx.window,
    externalDiagnostics: compiled,
    goTo: (definition) => void goToDefinition(definition, navigation),
    openHelp: navigation.openHelp,
    showReferences(result) {
      // The tab first: a tree filled while hidden measures its rows at zero.
      referencesUsed.set(true);
      bottomTab.set("references");
      references.show(result);
    },
    rename: {
      unitLabel: () => "this script",
      apply(plan) {
        const mine = plan.units.find((u) => u.unit === SCRIPT_UNIT);
        if (mine) editor.applyEdits(editorEdits(mine.edits), plan.label);
        return null;
      },
    },
    values: {
      paused: computed(() => debugState.get() === "paused"),
      tip: (expression) => opts.dataTip(expression, selectedFrame.get()),
    },
    unitLabel: () => "this script",
    formatOnSave: opts.formatOnSave,
    save: () => opts.onSave(),
    moreMenuItems: () => [
      new Menu().separator(),
      new Menu("Toggle Breakpoint")
        .icon("circle")
        .shortcutHint("F9")
        .onClick(() => opts.onToggleBreakpoint(caretLine.get())),
      new Menu().separator(),
      ...bookmarkCommands(editor).map(commandItem),
      new Menu().separator(),
      ...foldCommands(editor).map(commandItem),
      new Menu().separator(),
      ...findMenuItems(() => editor),
    ],
  });

  // The Problems tab: this script's, the compiler's with the service's.
  const problemsView = createProblemsView({
    unitLabel: () => "this script",
    reveal(p, focus) {
      editor.setSelection({ line: p.line, col: p.col });
      caretLine.set(p.line);
      if (focus) editor.focus();
    },
  });
  const problemsText = computed(() => problemsSummary(code.problems.get()));
  effect(() =>
    problemsView.show(
      code.problems.get().map((d) => ({
        unit: SCRIPT_UNIT,
        line: d.line,
        col: d.col ?? 1,
        severity: d.severity,
        message: d.message,
      })),
    ),
  );
  function showProblems(): void {
    referencesUsed.set(true);
    bottomTab.set("problems");
  }

  // F9 toggles the caret line's breakpoint, F12 goes to the definition of
  // what the caret is on, Shift+F12 finds its references and F2 renames it
  // (VB6 and Visual Studio's keys); Alt+F8 / Alt+Shift+F8 go to the next /
  // previous problem.
  // Ctrl+. code actions, Shift+Alt+F Format Document, Ctrl+T / Ctrl+Shift+O
  // Go to Symbol, Ctrl+S save (wren/language/keys.ts).
  editor.onKeyStroke((key) => {
    if (key.kind === "down" && !key.composing && code.handleKey(key)) return { type: "consume" };
    if (key.kind === "down" && key.alt && !key.ctrl && !key.meta && key.key === "F8") {
      code.goToProblem(!key.shift);
      return { type: "consume" };
    }
    if (key.kind !== "down" || key.ctrl || key.alt || key.meta) return;
    if (key.shift) {
      if (key.key !== "F12") return;
      code.findReferences();
      return { type: "consume" };
    }
    if (key.key === "F9") opts.onToggleBreakpoint(caretLine.get());
    else if (key.key === "F12") code.goToDefinition();
    else if (key.key === "F2") code.renameSymbol();
    else return;
    return { type: "consume" };
  });
  /** The titlebar menu's Code submenu. */
  function codeMenuItems(): Menu[] {
    return [
      new Menu("Go to Definition")
        .icon("arrow-right")
        .shortcutHint("F12")
        .onClick(() => void code.goToDefinition()),
      new Menu("Find All References")
        .icon("bulletlist")
        .shortcutHint(formatShortcut(FIND_REFERENCES_CHORD))
        .onClick(() => void code.findReferences()),
      new Menu("Rename Symbol…")
        .icon("pencil")
        .shortcutHint(formatShortcut(RENAME_SYMBOL_CHORD))
        .onClick(() => code.renameSymbol()),
      new Menu().separator(),
      new Menu("Next Problem")
        .icon("arrow-down")
        .shortcutHint(formatShortcut(NEXT_PROBLEM_CHORD))
        .onClick(() => void code.goToProblem(true)),
      new Menu("Previous Problem")
        .icon("arrow-up")
        .shortcutHint(formatShortcut(PREVIOUS_PROBLEM_CHORD))
        .onClick(() => void code.goToProblem(false)),
      new Menu("Problems").icon("warning-diamond").onClick(showProblems),
      new Menu().separator(),
      ...code.commandMenuItems(),
      new Menu("Format on Save")
        .indicator("check")
        .checked(!!opts.formatOnSave.get())
        .onClick(() => opts.setFormatOnSave(!opts.formatOnSave.get())),
    ];
  }

  cx.action("run", () => opts.onRun());
  cx.action("stop", () => opts.onStop());
  cx.action("reset-vm", () => opts.onResetVm());
  cx.action("debug-continue", () => opts.onDebugResume("continue"));
  cx.action("debug-pause", () => opts.onDebugPause());
  cx.action("debug-step-over", () => opts.onDebugResume("stepOver"));
  cx.action("debug-step-into", () => opts.onDebugResume("stepInto"));
  cx.action("debug-step-out", () => opts.onDebugResume("stepOut"));
  cx.action("clear-output", () => opts.onClearOutput());
  cx.action("toggle-dictionary", () => {
    const opening = !dictOpen.get();
    dictOpen.set(opening);
    // Matches the classic: opening the panel hands focus back to the
    // editor (a fixed delay, not a microtask, so it wins the race against
    // the browser's own click→focus-the-button default) so the user can
    // keep typing while browsing snippets.
    if (opening) setTimeout(() => editor.focus(), 50);
  });
  cx.bindKeys({ "mod+r": "run" });

  const notPaused = computed(() => debugState.get() !== "paused");
  const toolbar = new Toolbar()
    .child(
      toolButton("play", "Run", "Run editor source (Ctrl-R)", () => cx.dispatch("run")).bindEnabled(
        computed(() => !busy.get()),
      ),
    )
    .child(
      toolButton("stop", "Stop", "Stop the script and reset its VM", () =>
        cx.dispatch("stop"),
      ).bindEnabled(computed(() => busy.get())),
    )
    .child(
      toolButton("reload", "Reset VM", "Reset the VM (clears all defined vars and classes)", () =>
        cx.dispatch("reset-vm"),
      ).bindEnabled(computed(() => !busy.get())),
    )
    .child(new ToolbarSeparator())
    .child(
      debugButton("next", "Continue", () => cx.dispatch("debug-continue")).bindEnabled(
        computed(() => !notPaused.get()),
      ),
    )
    .child(
      debugButton("pause", "Pause", () => cx.dispatch("debug-pause")).bindEnabled(
        computed(() => debugState.get() === "running"),
      ),
    )
    .child(
      debugButton("redo", "Step Over", () => cx.dispatch("debug-step-over")).bindEnabled(
        computed(() => !notPaused.get()),
      ),
    )
    .child(
      debugButton("arrow-bar-down", "Step Into", () => cx.dispatch("debug-step-into")).bindEnabled(
        computed(() => !notPaused.get()),
      ),
    )
    .child(
      debugButton("arrow-bar-up", "Step Out", () => cx.dispatch("debug-step-out")).bindEnabled(
        computed(() => !notPaused.get()),
      ),
    )
    .child(new ToolbarSeparator())
    .child(toolButton("trash", "Clear", "Clear the REPL output", () => cx.dispatch("clear-output")))
    .child(dictToggleButton(dictOpen, () => cx.dispatch("toggle-dictionary")));

  // CodeMirror's own baseTheme already sizes `.cm-editor` to fill its host
  // (checked against the classic before reaching for a toolkit-internal CSS escape
  // hatch — see `.claude/rules/gui-apps.md`'s note on spin's dead copy of
  // the same rule); the CodeEditor widget's flex/min-height above is enough,
  // no extra wrapper needed.
  const editorPane = new Box().flexCol().grow().minH(60).clip().child(editor);
  // The code Outline: the script's classes and members, left of the text.
  const outlinePane = new Box()
    .flexCol()
    .background(bgWindow())
    .borderRight(fg(0.15))
    .clip()
    .child(
      // Collapse All / Expand All fold the text the outline lists.
      new Box()
        .flexRow()
        .items("center")
        .flexNone()
        .borderBottom(fg(0.15))
        .child(new Text("Outline").style("section").grow().padX(10).padY(6))
        .children(
          foldCommands(editor).map((c) =>
            new Button()
              .look("ghost")
              .child(new Icon(c.icon).w(14).h(14))
              .tooltip(c.label)
              .ariaLabel(c.label)
              .mR(4)
              .onClick(() => {
                c.run();
                editor.focus();
              }),
          ),
        ),
    )
    .child(
      new Box()
        .grow()
        .minH(0)
        .scrollY()
        .thinScrollbar()
        .child(
          codeOutlineTree({
            source,
            caretLine,
            reveal(line, focus) {
              editor.setSelection({ line, col: 1 });
              caretLine.set(line);
              if (focus) editor.focus();
            },
          }),
        ),
    );
  const codePane = new SplitView(outlinePane, editorPane, {
    axis: "x",
    mode: "px",
    fixedPane: "a",
    min: OUTLINE_MIN_PX,
    defaultPx: OUTLINE_DEFAULT_PX,
    persistKey: "scribe.outlineWidth",
    persistShown: true,
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  })
    .grow()
    .minW(0)
    .minH(60);
  outlineOpen.set(codePane.storedShown("a") ?? outlineOpen.get());
  codePane.bindShowA(outlineOpen);
  const editorArea = new SplitView(
    codePane,
    debugPaneView(pause, selectedFrame, () => debugState.get() === "running"),
    {
      axis: "x",
      mode: "px",
      fixedPane: "b",
      min: DEBUG_MIN_PX,
      defaultPx: DEBUG_DEFAULT_PX,
      persistKey: "scribe.debugWidth",
      dividerPx: 5,
      dividerColor: fg(0.15),
      dividerHoverColor: accent(0.4),
    },
  )
    .grow()
    .minW(0)
    .minH(60)
    .bindShowB(debugOpen);

  const replPane = new Console({
    prompt: { placeholder: "Type a Wren expression…", language: "wren" },
  })
    .minH(60)
    .borderTop(fg(0.15))
    .onSubmit(({ line }) => opts.onReplSubmit(line));
  // The prompt is a Wren editor on the same service as the script: hover,
  // completion, signature help and diagnostics; Go to Definition lands in
  // the script.
  const replLanguage = wireCodeLanguage(replPane.promptEditor()!, {
    service: language,
    unit: REPL_UNIT,
    window: cx.window,
    goTo: (definition) => void goToDefinition(definition, navigation),
    openHelp: navigation.openHelp,
    commandLine: true,
  });
  // Ctrl+. (the prompt's quick fixes) and Ctrl+T (the script's symbols).
  replPane
    .promptEditor()!
    .onKeyStroke((key) =>
      key.kind === "down" && !key.composing && replLanguage.handleKey(key)
        ? { type: "consume" }
        : undefined,
    );
  replPane.onPromptChange((text, replaced) => {
    replSource = text;
    if (replaced) replLanguage.documentReplaced();
  });

  // The Console alone until Find All References or the Problems list is
  // first asked for; then a Console | References | Problems strip.
  const bottomTabs = new TabbedPane<"console" | "references" | "problems">(
    [
      { value: "console", label: "Console" },
      { value: "references", label: "References" },
      { value: "problems", label: "Problems" },
    ],
    { variant: "subtle" },
  )
    .bindValue(bottomTab)
    .onChange((value) => bottomTab.set(value))
    .pane("console", replPane.grow().minH(0))
    .pane("references", references.root.background(bgInput()))
    .pane("problems", problemsView.root.background(bgInput()));
  bottomTabs.strip.borderTop(fg(0.15)).bindVisible(referencesUsed);
  const bottomPane = new Box().flexCol().grow().minH(60).child(bottomTabs);

  const verticalSplit = new SplitView(editorArea, bottomPane, {
    axis: "y",
    mode: "ratio",
    min: SPLIT_MIN,
    max: SPLIT_MAX,
    defaultRatio: SPLIT_DEFAULT,
    persistKey: "scribe.editorSplit",
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  }).background(bgInput());

  const dictPane = dictionaryPaneView((snippet) => {
    editor.insertAtEnd(snippet.text, snippet.cursorOffset);
  });

  const mainSplit = new SplitView(verticalSplit, dictPane, {
    axis: "x",
    mode: "px",
    fixedPane: "b",
    min: DICT_MIN_PX,
    persistKey: "scribe.dictionaryWidth",
    persistShown: true,
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  });
  dictOpen.set(mainSplit.storedShown("b") ?? dictOpen.get());
  mainSplit.bindShowB(dictOpen);

  const outlineToggle = new StatusToggle({
    icon: "sidebar",
    tipOn: "Hide the Outline",
    tipOff: "Show the Outline",
  })
    .bindPressed(outlineOpen)
    .onToggle((on) => outlineOpen.set(on))
    .mR(6);
  const statusBar = new StatusBar()
    .child(outlineToggle)
    .child(
      new Text()
        .style("inline")
        .bindText(vmLabel)
        .bindForeground(computed(() => statusColor(vmState.get()))),
    )
    .child(new Text("·").style("inline").mL(8).mR(8).opacity(0.4))
    .child(new Text().style("inline").bindText(statusLineText))
    // The script's problems, counted; a click opens the Problems tab.
    .child(
      new Button()
        .look("ghost")
        .mL(8)
        .padX(4)
        .child(new Text().style("inline").bindText(problemsText))
        .bindVisible(computed(() => code.problems.get().length > 0))
        .tooltip("Problems")
        .onClick(showProblems),
    );

  const root = cx.window;
  root.fill().child(toolbar).child(mainSplit).child(statusBar);

  return {
    root,
    editor,
    codeMenuItems,
    mountEditor(doc: string, readOnly: boolean) {
      editor.setValue(doc);
      source.set(doc);
      editor.readOnly(readOnly);
      // A load is no edit: ask the language service about the new text.
      code.refreshDiagnostics();
    },
    getEditorValue(): string {
      return editor.getValue();
    },
    setEditorReadOnly(ro: boolean) {
      editor.readOnly(ro);
    },
    focusEditor() {
      editor.focus();
    },
    destroyEditor() {
      editor.dispose();
    },
    setDiagnostics(list: readonly CodeEditorDiagnostic[]) {
      compiled.set(list);
    },
    setBreakpoints(lines: readonly number[]) {
      editor.breakpoints(lines);
    },
    setDebugState(state: ScribeDebugState) {
      debugState.set(state);
      if (state === "idle") {
        debugOpen.set(false);
        pause.set(null);
      }
    },
    showPause(next: WrenDebugPause | null) {
      editor.executionLine(next ? next.line : null);
      if (!next) return;
      // The innermost frame is always the caller's own line.
      selectedFrame.set(0);
      pause.set(next);
      debugOpen.set(true);
    },
    setVmBusy(value: boolean) {
      busy.set(value);
      replPane.recordHistory(!value);
    },
    setVmStatus(label: string, state: "running" | "error" | null) {
      vmLabel.set(label);
      vmState.set(state);
    },
    appendOutput(text: string, kind: ConsoleEntryKind) {
      replPane.appendEntries({ text, kind });
    },
    clearOutput() {
      replPane.clear();
    },
    setPromptCont(cont: boolean) {
      replPane.continuation(cont);
    },
  };
}

function statusColor(state: "running" | "error" | null): Color {
  if (state === "running") return accent(1);
  if (state === "error") return warn(1);
  return fg(0.5);
}

export type ScribeView = ReturnType<typeof scribeView>;

export function buildScribeView(window: Window, opts: ScribeViewOpts): ScribeView {
  return mountView(window, (cx) => scribeView(cx, opts));
}
