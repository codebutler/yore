// view.ts — Scribe's UI: toolbar, editor/REPL vertical split, Dictionary
// sidebar (a SplitView, per the toolkit-app-porting rule), statusbar. Widget
// construction + signal wiring only — VM/REPL state lives in store.ts,
// document/save lifecycle in index.ts, and the Dictionary model in js/scripting/dictionary-model.ts. The editor is the
// toolkit's own `CodeEditor` widget (CodeMirror wrapped, DOM-free from this
// file's point of view) — no app-local DOM driver needed.

import {
  SectionHeader,
  Box,
  Span,
  Toolbar,
  ToolButton,
  Icon,
  Button,
  Console,
  type ConsoleEntryKind,
  StatusBar,
  Spacer,
  SplitView,
  EmptyState,
  CodeEditor,
  accentColor as accent,
  foregroundColor as fg,
  warningColor as warn,
  windowColor as bgWindow,
  inputColor as bgInput,
  transparentColor as transparent,
  percent,
  type CodeEditorCompletionScope,
  type CodeEditorDiagnostic,
  type Widget,
} from "../../../sdk/gui/toolkit.ts";
import { signal, computed, type Signal } from "../../../sdk/gui/reactive.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { ThemeColor } from "../../../sdk/platform/renderer/types.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { DICT_MIN_PX, DICT_DEFAULT_PX, SPLIT_MIN, SPLIT_MAX, SPLIT_DEFAULT } from "./store.ts";
import {
  buildDictionaryTree,
  type DictGroup,
  type DictItem,
  type Snippet,
  type AppsRegistry,
} from "../../scripting/dictionary-model.ts";
import { APPS } from "../../app-registry.ts";

export interface ScribeViewOpts {
  onRun(): void;
  onStop(): void;
  onResetVm(): void;
  onClearOutput(): void;
  onReplSubmit(line: string): void;
  onEditorChange(value: string): void;
  onEditorUserEdit(): void;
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
    .bg(transparent())
    .color(fg(1))
    .noBorder()
    .rounded(0)
    .minW(0)
    .padT(4)
    .padR(10)
    .padB(4)
    .padL(28)
    .cursor("pointer")
    .hover((s) => s.bg(accent(0.12)))
    .active((s) => s.bg(accent(0.12)))
    .focusStyle((s) => s.bg(accent(0.12)).outline(accent(0.7), 1, -1, "dotted"))
    .onClick(() => onInsert(item.snippet))
    .child(new Span(item.sig).codeFont().size(12).color(accent(1)).ellipsis());
  if (item.desc) {
    btn.child(new Span(item.desc).size(11).color(fg(0.6)).ellipsis()).tooltip(item.desc);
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
      .color(fg(0.6))
      .size(12)
      .italic()
      .text(item.text);
  }
  if (item.kind === "grouphead") {
    return new SectionHeader(item.text)
      .padT(4)
      .padR(10)
      .padB(2)
      .padL(18)
      .size(11)
      .letterSpacing(0.04)
      .color(fg(0.45));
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
    .hover((s) => s.bg(fg(0.04)))
    .onClick(() => open.set(!open.get()))
    .child(new Icon(group.icon))
    .child(new Span(group.label).weight(700));
  if (group.idLabel) {
    head.child(new Spacer()).child(new Span(group.idLabel).color(fg(0.45)).size(12).codeFont());
  }
  const body = new Box().padB(6).bindVisible(open);
  for (const item of group.items) body.child(dictItemView(item, onInsert));
  return new Box().borderBottom(fg(0.08)).child(head).child(body);
}

function dictionaryPaneView(onInsert: (s: Snippet) => void): Box {
  const tree = buildDictionaryTree(APPS as AppsRegistry);
  const list = new Box().grow().minH(0).scrollY().thinScrollbar();
  for (const group of tree) list.child(dictGroupView(group, onInsert));
  if (tree.length <= 1) {
    list.child(new EmptyState("No app has declared a scriptable surface yet."));
  }
  const header = new SectionHeader("Dictionary").padX(10).padY(6).divider();
  return new Box()
    .flexCol()
    .flexNone()
    .w(DICT_DEFAULT_PX)
    .minW(DICT_MIN_PX)
    .maxW(percent(60))
    .bg(bgWindow())
    .borderLeft(fg(0.15))
    .clip()
    .child(header)
    .child(list);
}

// ── Toolbar ──────────────────────────────────────────────────────────────

function toolButton(icon: string, label: string, tip: string, onClick: () => void): ToolButton {
  return new ToolButton()
    .child(new Icon(icon))
    .child(new Span(label))
    .tooltip(tip)
    .onClick(() => onClick());
}

function dictToggleButton(open: Signal<boolean>, onClick: () => void): ToolButton {
  return new ToolButton()
    .child(new Icon("book"))
    .child(new Span("Dictionary"))
    .bg(transparent())
    .tooltip("Toggle the Dictionary panel")
    .selected(open, (s) => s.bg(accent(0.15)).color(accent(1)))
    .onClick(() => onClick());
}

// ── Assembly ─────────────────────────────────────────────────────────────

function scribeView(cx: ViewCx, opts: ScribeViewOpts) {
  const dictOpen = signal(false);
  const busy = signal(false);
  const vmLabel = signal("VM idle");
  const vmState = signal<"running" | "error" | null>(null);
  const statusLineText = signal("Line 1, Col 1");

  const editor = new CodeEditor()
    .grow()
    .minH(0)
    .language("wren")
    .lineNumbers()
    .onChange((v) => opts.onEditorChange(v))
    .onUserEdit(() => opts.onEditorUserEdit())
    .onSelectionChange(({ line, col }) => statusLineText.set(`Line ${line}, Col ${col}`));

  cx.action("run", () => opts.onRun());
  cx.action("stop", () => opts.onStop());
  cx.action("reset-vm", () => opts.onResetVm());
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

  const toolbar = new Toolbar()
    .child(
      toolButton("play", "Run", "Run editor source (Ctrl-R)", () =>
        cx.dispatch("run"),
      ).bindDisabled(busy),
    )
    .child(
      toolButton("stop", "Stop", "Stop the script and reset its VM", () =>
        cx.dispatch("stop"),
      ).bindDisabled(computed(() => !busy.get())),
    )
    .child(
      toolButton("reload", "Reset VM", "Reset the VM (clears all defined vars and classes)", () =>
        cx.dispatch("reset-vm"),
      ).bindDisabled(busy),
    )
    .child(toolButton("trash", "Clear", "Clear the REPL output", () => cx.dispatch("clear-output")))
    .child(dictToggleButton(dictOpen, () => cx.dispatch("toggle-dictionary")));

  // CodeMirror's own baseTheme already sizes `.cm-editor` to fill its host
  // (checked against the classic before reaching for a toolkit-internal CSS escape
  // hatch — see `.claude/rules/gui-apps.md`'s note on spin's dead copy of
  // the same rule); the CodeEditor widget's flex/min-height above is enough,
  // no extra wrapper needed.
  const editorPane = new Box().flexCol().grow().minH(60).clip().child(editor);

  const replPane = new Console({ prompt: { placeholder: "Type a Wren expression…" } })
    .minH(60)
    .borderTop(fg(0.15))
    .onSubmit(({ line }) => opts.onReplSubmit(line));

  const verticalSplit = new SplitView(editorPane, replPane, {
    axis: "y",
    mode: "ratio",
    min: SPLIT_MIN,
    max: SPLIT_MAX,
    defaultRatio: SPLIT_DEFAULT,
    persistKey: "scribe.editorSplit",
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  })
    .grow()
    .minW(0)
    .minH(0)
    .bg(bgInput());

  const dictPane = dictionaryPaneView((snippet) => {
    editor.insertAtEnd(snippet.text, snippet.cursorOffset);
  });

  const mainSplit = new SplitView(verticalSplit, dictPane, {
    axis: "x",
    mode: "px",
    fixedPane: "b",
    min: DICT_MIN_PX,
    persistKey: "scribe.dictionaryWidth",
    dividerPx: 5,
    dividerColor: fg(0.15),
    dividerHoverColor: accent(0.4),
  })
    .grow()
    .minH(0)
    .bindShowB(dictOpen);

  const statusBar = new StatusBar()
    .child(new Span().bindText(vmLabel).bindForeground(computed(() => statusColor(vmState.get()))))
    .child(new Span("·").mL(8).mR(8).opacity(0.4))
    .child(new Span().bindText(statusLineText));

  const root = cx.window;
  root.fill().child(toolbar).child(mainSplit).child(statusBar);

  return {
    root,
    mountEditor(doc: string, readOnly: boolean) {
      editor.setValue(doc);
      editor.readOnly(readOnly);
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
    setCompletions(scope: CodeEditorCompletionScope) {
      editor.completions(scope);
    },
    setDiagnostics(list: readonly CodeEditorDiagnostic[]) {
      editor.diagnostics(list);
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

function statusColor(state: "running" | "error" | null): ThemeColor {
  if (state === "running") return accent(1);
  if (state === "error") return warn(1);
  return fg(0.5);
}

export type ScribeView = ReturnType<typeof scribeView>;

export function buildScribeView(window: Window, opts: ScribeViewOpts): ScribeView {
  return mountView(window, (cx) => scribeView(cx, opts));
}
