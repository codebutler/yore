// view.ts — Scribe's UI: toolbar, editor surrounded by dockable panels,
// and statusbar. Widget
// construction + signal wiring only — VM/REPL state lives in store.ts,
// document/save lifecycle in index.ts, and the Dictionary model in sdk/system/scripting/internal/dictionary-model.ts. The editor is the
// toolkit's own `CodeEditor` widget (CodeMirror wrapped, DOM-free from this
// file's point of view) — no app-local DOM driver needed.

import {
  Menu,
  Box,
  Icon,
  Button,
  Console,
  type ConsoleEntryKind,
  StatusBar,
  StatusToggle,
  Spacer,
  DockLayout,
  closePanel,
  dockCenter,
  dockLayout,
  dockSplit,
  dockTabs,
  EmptyState,
  CodeEditor,
  DataTable,
  accentColor as accent,
  foregroundColor as fg,
  warningColor as warn,
  windowColor as bgWindow,
  inputColor as bgInput,
  transparentColor as transparent,
  type CodeEditorDiagnostic,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { signal, computed, effect, type ReadSignal, type Signal } from "../../sdk/std/signal.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import type { Color } from "../../sdk/gui/toolkit.ts";
import { Command } from "../../sdk/gui/commands.ts";
import { mountView, type MountedView, onCleanup, type ViewCx } from "../../sdk/gui/view.ts";
import { stackRows, variableRows, type ScribeDebugState } from "./store.ts";
import type { WrenDebugAction, WrenDebugPause, WrenDebugVariable } from "../../sdk/wren/index.ts";
import {
  buildDictionaryTree,
  type DictGroup,
  type DictItem,
  type Snippet,
} from "../../sdk/system/scripting.ts";
import { APPS } from "../../sdk/system/apps.ts";
import { createWrenLanguageService } from "../../sdk/wren/language/service.ts";
import { wrenEditorPrefs } from "../../sdk/wren/language/editor-prefs.ts";
import { wireCodeLanguage } from "../../sdk/wren/language/editor.ts";
import { createReferencesView } from "../../sdk/wren/language/refactor-view.ts";
import { createProblemsView, problemsSummary } from "../../sdk/wren/language/problems-view.ts";
import { editorEdits } from "../../sdk/wren/language/edits.ts";
import { goToDefinition } from "../../sdk/wren/language/declaration-window.ts";
import { openWrenHelp, wrenLibrary } from "../../sdk/wren/language/desktop.ts";
import type { HelpRef } from "../../sdk/wren/language/types.ts";
import {
  bookmarkCommands,
  findMenuItems,
  registerFindCommands,
  foldCommands,
} from "../../sdk/gui/code-editor-commands.ts";
import { foldRegions, outline, separatorLines } from "../../sdk/wren/outline.ts";
import { codeOutlineTree } from "../../sdk/wren/code-outline-view.ts";

export interface ScribeViewOpts {
  historyPanel(window: Window): Widget;
  onRun(): unknown;
  onStop(): unknown;
  onResetVm(): unknown;
  onClearOutput(): unknown;
  onReplSubmit(line: string): unknown;
  onEditorChange(value: string): void;
  onEditorUserEdit(): unknown;
  onToggleBreakpoint(line: number): unknown;
  /** An edit moved the breakpoint marks; `lines` is the new set. */
  onBreakpointsMoved(lines: readonly number[]): unknown;
  onDebugResume(action: WrenDebugAction): unknown;
  onDebugPause(): unknown;
  /** While stopped: a data tip's text for an expression in the selected
   *  frame, or null for none. */
  dataTip(expression: string, frame: number): Promise<string | null>;
  /** Read the current VM's globals while it is idle. */
  inspectGlobals(): Promise<WrenDebugVariable[] | null>;
  /** Save as Droplet: move the script into the Droplets folder and register it. */
  onSaveAsDroplet(): unknown;
  /** Ctrl+S: save now (formatted first when Format on Save is on). */
  onSave(): unknown;
  /** Scribe's Format on Save setting (every Scribe window shares it). */
  readonly formatOnSave: ReadSignal<boolean>;
  setFormatOnSave(on: boolean): unknown;
}

// ── Dictionary panel ─────────────────────────────────────────────────────

function dictRowView(
  item: Extract<DictItem, { kind: "row" }>,
  onInsert: (s: Snippet) => unknown,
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
    .focusStyle(new Style().background(accent(0.12)).focusRing())
    .onClick(() => onInsert(item.snippet))
    .child(new Text(item.sig).style("inline").codeFont().size(12).foreground(accent(1)).ellipsis());
  if (item.desc) {
    btn
      .child(new Text(item.desc).style("inline").size(11).foreground(fg(0.6)).ellipsis())
      .tooltip(item.desc);
  }
  return btn;
}

function dictItemView(item: DictItem, onInsert: (s: Snippet) => unknown): Widget {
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

function dictGroupView(group: DictGroup, onInsert: (s: Snippet) => unknown): Box {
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
    .onClick(() => {
      open.set(!open.get());
    })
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

function dictionaryPaneView(onInsert: (s: Snippet) => unknown): Box {
  const tree = buildDictionaryTree(APPS);
  const list = new Box().grow().minH(0).scrollY().thinScrollbar();
  for (const group of tree) list.child(dictGroupView(group, onInsert));
  if (tree.length <= 1) {
    list.child(new EmptyState("No app has declared a scriptable surface yet."));
  }
  return new Box().flexCol().grow().minW(0).minH(0).background(bgWindow()).clip().child(list);
}

// ── Debugger pane: Call Stack over Locals ────────────────────────────────

/** The language service's id for the one script a Scribe window edits. */
const SCRIPT_UNIT = "script";
/** The Console's prompt: a scratch unit that sees the script. */
const REPL_UNIT = "repl";
function formatGlobals(globals: readonly WrenDebugVariable[]): string {
  return globals.length
    ? globals
        .map((variable) => `${variable.name}: ${variable.type}\n  ${variable.value}`)
        .join("\n")
    : "No globals yet.";
}
// Only the Console starts open. Closed panels remember their default slot.
const SCRIBE_DEFAULT_LAYOUT = [
  "locals",
  "callstack",
  "history",
  "dictionary",
  "outline",
  "references",
  "problems",
  "globals",
].reduce(
  (layout, panel) => closePanel(layout, panel),
  dockLayout(
    dockSplit(
      "x",
      [
        dockTabs(["outline"]),
        dockSplit(
          "y",
          [dockCenter(), dockTabs(["console", "references", "problems", "globals"])],
          [1, 180],
        ),
        dockSplit(
          "y",
          [dockTabs(["dictionary", "history", "callstack"]), dockTabs(["locals"])],
          [1, 1],
        ),
      ],
      [180, 1, 300],
    ),
  ),
);

function debugPanelsView(
  pause: Signal<WrenDebugPause | null>,
  selectedFrame: Signal<number>,
  running: () => boolean,
) {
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
  const panel = (table: Widget) =>
    new Box()
      .flexCol()
      .grow()
      .minW(0)
      .minH(0)
      // Keep the last stop readable, but dim it while execution continues.
      .bindOpacity(computed(() => (running() ? 0.55 : 1)))
      .child(table);
  return { callstack: panel(stack), locals: panel(locals) };
}

// ── Assembly ─────────────────────────────────────────────────────────────

function scribeView(cx: ViewCx, opts: ScribeViewOpts) {
  const dock = new DockLayout({
    persistKey: "scribe.dock",
    defaultLayout: SCRIBE_DEFAULT_LAYOUT,
  }).floating();
  const busy = signal(false);
  const vmLabel = signal("VM idle");
  const vmState = signal<"running" | "error" | null>(null);
  const statusLineText = signal("Line 1, Col 1");
  const debugState = signal<ScribeDebugState>("idle");
  const pause = signal<WrenDebugPause | null>(null);
  const selectedFrame = signal(0);
  const outlineOpen = computed(() => dock.isPanelVisible("outline"));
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
      statusLineText.set(`Line ${String(line)}, Col ${String(col)}`);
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
  const commandItem = (c: { icon: string; label: string; run(): unknown }): Menu =>
    new Menu(c.label).icon(c.icon).onClick(() => c.run());
  // Find All References lists into the References tab under the editor (the
  // Console's neighbour); a rename is one step in this script's history.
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
  editor.onChange(() => {
    references.programChanged();
  });
  registerFindCommands(cx.window, editor);
  const code = wireCodeLanguage(editor, {
    service: language,
    unit: SCRIPT_UNIT,
    window: cx.window,
    externalDiagnostics: compiled,
    goTo: (definition) => void goToDefinition(definition, navigation),
    openHelp: navigation.openHelp,
    showReferences(result) {
      // The tab first: a tree filled while hidden measures its rows at zero.
      dock.show("references").activatePanel("references");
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
      ...findMenuItems(cx.window),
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
  effect(() => {
    problemsView.show(
      code.problems.get().map((d) => ({
        unit: SCRIPT_UNIT,
        line: d.line,
        col: d.col ?? 1,
        severity: d.severity,
        message: d.message,
      })),
    );
  });
  function showProblems(): void {
    dock.show("problems").activatePanel("problems");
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
  // ── Commands ────────────────────────────────────────────────────────────
  // Run/Stop/Reset VM, the debugger and Clear Output are the former toolbar;
  // Go to Definition … Format on Save are the former Code submenu rows that
  // `code.*` (wireCodeLanguage) does not carry, and Save as Droplet is the
  // titlebar's last row. Their keys that live in the editor (F2, F12, Shift+F12,
  // Alt+F8, F9, Ctrl+S…) stay editor keystrokes, so those commands have no
  // chord of their own. Enabled states are the old buttons'.
  const notBusy = computed(() => !busy.get());
  const paused = computed(() => debugState.get() === "paused");
  const running = computed(() => debugState.get() === "running");
  const runCommand = (id: string, label: string, icon: string, group: string) =>
    new Command(`scribe.${id}`, label).icon(icon).group(group);
  const debugCommand = (
    id: string,
    label: string,
    icon: string,
    enabled: ReadSignal<boolean>,
    run: () => unknown,
  ) => runCommand(`debug-${id}`, label, icon, "Debug").bindEnabled(enabled).onRun(run);
  const codeCommand = (id: string, label: string, icon: string, run: () => unknown) =>
    runCommand(id, label, icon, "Code").onRun(run);
  const formatOnSaveCommand = codeCommand(
    "format-on-save",
    "Format on Save",
    // Not Format Document's glyph: this one is about saving.
    "save",
    () => opts.setFormatOnSave(!opts.formatOnSave.get()),
  )
    .indicator("check")
    .bindChecked(computed(() => opts.formatOnSave.get()));
  for (const command of [
    runCommand("run", "Run", "play", "Run")
      .shortcut("mod+r")
      .tooltip("Run editor source")
      .bindEnabled(notBusy)
      .onRun(() => {
        return opts.onRun();
      }),
    runCommand("stop", "Stop", "stop", "Run")
      .tooltip("Stop the script and reset its VM")
      .bindEnabled(busy)
      .onRun(() => {
        return opts.onStop();
      }),
    runCommand("reset-vm", "Reset VM", "reload", "Run")
      .tooltip("Reset the VM (clears all defined vars and classes)")
      .bindEnabled(notBusy)
      .onRun(() => {
        return opts.onResetVm();
      }),
    debugCommand("continue", "Continue", "next", paused, () => opts.onDebugResume("continue")),
    debugCommand("pause", "Pause", "pause", running, () => opts.onDebugPause()),
    debugCommand("step-over", "Step Over", "redo", paused, () => opts.onDebugResume("stepOver")),
    debugCommand("step-into", "Step Into", "arrow-bar-down", paused, () =>
      opts.onDebugResume("stepInto"),
    ),
    debugCommand("step-out", "Step Out", "arrow-bar-up", paused, () =>
      opts.onDebugResume("stepOut"),
    ),
    runCommand("clear-output", "Clear Output", "trash", "Run")
      .tooltip("Clear the REPL output")
      .onRun(() => {
        return opts.onClearOutput();
      }),
    runCommand("save-as-droplet", "Save as Droplet…", "script", "File").onRun(() => {
      return opts.onSaveAsDroplet();
    }),
    codeCommand("go-to-definition", "Go to Definition", "arrow-right", () => code.goToDefinition()),
    codeCommand("find-references", "Find All References", "bulletlist", () =>
      code.findReferences(),
    ),
    codeCommand("rename-symbol", "Rename Symbol…", "pencil", () => {
      code.renameSymbol();
    }),
    codeCommand("next-problem", "Next Problem", "arrow-down", () => code.goToProblem(true)),
    codeCommand("previous-problem", "Previous Problem", "arrow-up", () => code.goToProblem(false)),
    codeCommand("show-problems", "Problems", "warning-diamond", showProblems),
    formatOnSaveCommand,
  ])
    cx.window.addCommand(command);
  cx.window.titleCommands(["scribe.save-as-droplet"]);
  // The former top toolbar, in its order.
  cx.window.toolbar(
    [
      "scribe.run",
      "scribe.stop",
      "scribe.reset-vm",
      "separator",
      "scribe.debug-continue",
      "scribe.debug-pause",
      "scribe.debug-step-over",
      "scribe.debug-step-into",
      "scribe.debug-step-out",
      "separator",
      "scribe.clear-output",
    ],
    { id: "main" },
  );
  // CodeMirror's own baseTheme already sizes `.cm-editor` to fill its host
  // (checked against the classic before reaching for a toolkit-internal CSS escape
  // hatch — see `.claude/rules/gui-apps.md`'s note on spin's dead copy of
  // the same rule); the CodeEditor widget's flex/min-height above is enough,
  // no extra wrapper needed.
  const editorPane = new Box().flexCol().grow().minH(60).clip().child(editor);
  // The code Outline: the script's classes and members, left of the text.
  const outlinePane = new Box()
    .flexCol()
    .grow()
    .minH(0)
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
    );
  const outlineTools = foldCommands(editor).map((c) =>
    new Button()
      .look("ghost")
      .child(new Icon(c.icon).w(14).h(14))
      .tooltip(c.label)
      .ariaLabel(c.label)
      .onClick(() => {
        c.run();
        editor.focus();
      }),
  );

  const replPane = new Console({
    prompt: { placeholder: "Type a Wren expression…", language: "wren" },
  })
    .minH(60)
    .borderTop(fg(0.15))
    .onSubmit(({ line }) => opts.onReplSubmit(line));
  // The prompt is a Wren editor on the same service as the script: hover,
  // completion, signature help and diagnostics; Go to Definition lands in
  // the script.
  const promptEditor = replPane.promptEditor();
  if (!promptEditor) throw new Error("Scribe's configured REPL prompt has no editor");
  const replLanguage = wireCodeLanguage(promptEditor, {
    service: language,
    unit: REPL_UNIT,
    window: cx.window,
    goTo: (definition) => void goToDefinition(definition, navigation),
    openHelp: navigation.openHelp,
    commandLine: true,
  });
  // Find…, Find Next and Find Previous act on whichever editor was focused
  // last, the script or the Console's prompt.
  registerFindCommands(cx.window, promptEditor);
  // Ctrl+. (the prompt's quick fixes) and Ctrl+T (the script's symbols).
  promptEditor.onKeyStroke((key) =>
    key.kind === "down" && !key.composing && replLanguage.handleKey(key)
      ? { type: "consume" }
      : undefined,
  );
  replPane.onPromptChange((text, replaced) => {
    replSource = text;
    if (replaced) replLanguage.documentReplaced();
  });

  const globalsText = new Text("Run a script to inspect its globals.")
    .style("codeBlock")
    .mono()
    .size(12)
    .preWrap()
    .selectable()
    .scroll()
    .grow()
    .minH(0);
  let inspecting = false;
  let inspectorGeneration = 0;
  async function refreshGlobals() {
    if (!dock.isPanelVisible("globals") || inspecting) return;
    const stopped = pause.get();
    if (stopped) {
      globalsText.text(formatGlobals(stopped.globals));
      return;
    }
    if (busy.get()) return;
    inspecting = true;
    const generation = inspectorGeneration;
    try {
      const globals = await opts.inspectGlobals();
      if (generation === inspectorGeneration && !pause.get()) {
        globalsText.text(globals ? formatGlobals(globals) : "Run a script to inspect its globals.");
      }
    } catch {
      if (generation === inspectorGeneration) globalsText.text("VM unavailable.");
    } finally {
      inspecting = false;
    }
  }
  const inspectorTimer = setInterval(() => void refreshGlobals(), 1000);
  onCleanup(() => {
    inspectorGeneration++;
    clearInterval(inspectorTimer);
  });

  const debug = debugPanelsView(pause, selectedFrame, () => debugState.get() === "running");
  dock
    .panel({
      id: "console",
      title: "Console",
      icon: "terminal",
      minHeight: 60,
      content: replPane.grow().minH(0),
    })
    .panel({
      id: "outline",
      title: "Outline",
      icon: "bulletlist",
      minWidth: 120,
      content: outlinePane,
      headerTools: outlineTools,
    })
    .panel({
      id: "dictionary",
      title: "Dictionary",
      icon: "book",
      minWidth: 200,
      content: dictionaryPaneView((snippet) =>
        editor.insertAtEnd(snippet.text, snippet.cursorOffset),
      ),
    })
    .panel({
      id: "callstack",
      title: "Call Stack",
      icon: "blocks",
      minWidth: 220,
      content: debug.callstack,
    })
    .panel({
      id: "locals",
      title: "Locals",
      icon: "list-box",
      minWidth: 220,
      content: debug.locals,
    })
    .panel({
      id: "globals",
      title: "Globals",
      icon: "list-box",
      minWidth: 220,
      content: new Box().flexCol().grow().minH(0).padX(8).padY(8).child(globalsText),
    })
    .panel({
      id: "references",
      title: "References",
      icon: "bulletlist",
      content: references.root.background(bgInput()),
    })
    .panel({
      id: "problems",
      title: "Problems",
      icon: "warning-diamond",
      content: problemsView.root.background(bgInput()),
    })
    .panel({ id: "history", title: "History", icon: "clock", minWidth: 200 })
    .onPanelNeeded((id) => {
      if (id === "history") dock.panelContent(id, opts.historyPanel(cx.window));
    })
    .center(editorPane)
    .grow()
    .minW(0)
    .minH(0);

  const outlineToggle = new StatusToggle({
    icon: "sidebar",
    tipOn: "Hide the Outline",
    tipOff: "Show the Outline",
  })
    .bindPressed(outlineOpen)
    .onToggle(() => dock.toggle("outline"))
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

  statusBar.child(new Spacer()).child(dock.panelsButton());

  const root = cx.window;
  root.fill().child(dock).child(statusBar);

  return {
    root,
    editor,
    dock,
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
        pause.set(null);
      }
    },
    showPause(next: WrenDebugPause | null) {
      editor.executionLine(next ? next.line : null);
      pause.set(next);
      inspectorGeneration++;
      void refreshGlobals();
      if (!next) return;
      // The innermost frame is always the caller's own line.
      selectedFrame.set(0);
      dock.show("callstack").activatePanel("callstack");
      dock.show("locals").activatePanel("locals");
    },
    setVmBusy(value: boolean) {
      busy.set(value);
      replPane.recordHistory(!value);
      if (!value) void refreshGlobals();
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

export type ScribeView = MountedView<ReturnType<typeof scribeView>>;

export function buildScribeView(window: Window, opts: ScribeViewOpts): ScribeView {
  return mountView(window, (cx) => scribeView(cx, opts));
}
