// view.ts — Scribe's UI: toolbar, editor/REPL vertical split, Dictionary
// sidebar (a SplitView, per the toolkit-app-porting rule), statusbar. Widget
// construction + signal wiring only — the VM/REPL/save lifecycle lives in
// index.ts, the Dictionary model in js/scripting/dictionary-model.ts. The editor is the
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
  Input,
  StatusBar,
  Spacer,
  SplitView,
  EmptyState,
  CodeEditor,
  each,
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
import {
  signal,
  computed,
  effect,
  type Signal,
  type ReadSignal,
} from "../../../sdk/gui/reactive.ts";
import type { Window } from "../../../sdk/gui/toolkit.ts";
import type { ThemeColor } from "../../../sdk/platform/renderer/types.ts";
import { mountView, type ViewCx } from "../../../sdk/gui/view.ts";
import { DICT_MIN_PX, DICT_DEFAULT_PX, SPLIT_MIN, SPLIT_MAX, SPLIT_DEFAULT } from "./store.ts";
import {
  buildDictionaryTree,
  type DictGroup,
  type DictItem,
  type Snippet,
} from "../../scripting/dictionary-model.ts";
import { APPS } from "../../app-registry.ts";

export type OutputKind = "in" | "out" | "err" | "info";
interface OutputLine {
  readonly text: string;
  readonly kind: OutputKind;
}

export interface ScribeViewOpts {
  onRun(): void;
  onResetVm(): void;
  onClearOutput(): void;
  onReplSubmit(line: string): void;
  onHistoryUp(): string | null;
  onHistoryDown(): string | null;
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
  const tree = buildDictionaryTree(APPS);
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

// ── REPL output ──────────────────────────────────────────────────────────

function outputLineView(line: OutputLine): Box {
  // The desktop reset is `* { user-select: none }`. The line element owns
  // the text, so the opt-in has to be on the line, not only its scroller.
  const box = new Box().text(line.text).selectable();
  if (line.kind === "in") box.color(accent(1));
  else if (line.kind === "out") box.color(fg(0.95));
  else if (line.kind === "err") box.color(warn(1));
  else box.color(fg(0.55)).italic();
  return box;
}

// ── Assembly ─────────────────────────────────────────────────────────────

function scribeView(cx: ViewCx, opts: ScribeViewOpts) {
  const dictOpen = signal(false);
  const vmLabel = signal("VM idle");
  const vmState = signal<"running" | "error" | null>(null);
  const promptCont = signal(false);
  const statusLineText = signal("Line 1, Col 1");
  const outputLines = signal<OutputLine[]>([]);

  const editor = new CodeEditor()
    .grow()
    .minH(0)
    .language("wren")
    .lineNumbers()
    .onChange((v) => opts.onEditorChange(v))
    .onUserEdit(() => opts.onEditorUserEdit())
    .onSelectionChange(({ line, col }) => statusLineText.set(`Line ${line}, Col ${col}`));

  cx.action("run", () => opts.onRun());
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
    .child(toolButton("play", "Run", "Run editor source (Ctrl-R)", () => cx.dispatch("run")))
    .child(
      toolButton("reload", "Reset VM", "Reset the VM (clears all defined vars and classes)", () =>
        cx.dispatch("reset-vm"),
      ),
    )
    .child(toolButton("trash", "Clear", "Clear the REPL output", () => cx.dispatch("clear-output")))
    .child(dictToggleButton(dictOpen, () => cx.dispatch("toggle-dictionary")));

  // CodeMirror's own baseTheme already sizes `.cm-editor` to fill its host
  // (checked against the classic before reaching for a toolkit-internal CSS escape
  // hatch — see `.claude/rules/gui-apps.md`'s note on spin's dead copy of
  // the same rule); the CodeEditor widget's flex/min-height above is enough,
  // no extra wrapper needed.
  const editorPane = new Box().flexCol().grow().minH(60).clip().child(editor);

  const output = each(
    outputLines as ReadSignal<OutputLine[]>,
    outputLineView,
    new Box()
      .grow()
      .minH(0)
      .scrollY()
      .padX(10)
      .padY(8)
      .codeFont()
      .size(13)
      .lineHeight(1.5)
      .preWrap()
      .wordBreak("break-word")
      .color(fg(1))
      .selectable()
      .cursor("text"),
  );
  output.own(
    effect(() => {
      const n = outputLines.get().length;
      if (n > 0) output.childNodes.at(-1)?.scrollIntoView();
    }),
  );

  const promptSpan = new Span()
    .codeFont()
    .size(13)
    .bindText(computed(() => (promptCont.get() ? "…" : ">")))
    .bindForeground(computed(() => (promptCont.get() ? fg(0.45) : accent(1))));

  // `.scribe-input`'s OWN authored rules (transparent bg, no border, Geist
  // Mono) never actually painted in the classic — `input[type="text"]`'s
  // global base.css rule (0-1-1 specificity) beat the app's class (0-1-0),
  // so the REPL input rendered as an ordinary form field: the Input widget's
  // default window IS that base.css recipe, so only the few properties base
  // Input sets DIFFERENTLY need overriding (confirmed against the classic's
  // getComputedStyle rather than its dead stylesheet).
  const replInput = new Input()
    .grow()
    .minW(0)
    .h(24)
    .padX(6)
    .padY(4)
    .color(fg(0.9))
    .size(14)
    .letterSpacing(0.03)
    .focusStyle((s) => s.outline(accent(0.6), 1, -1))
    .placeholder("Type a Wren expression…")
    .onEnter((line) => {
      replInput.clear();
      opts.onReplSubmit(line);
    })
    .onKey((event) => {
      if (event.kind !== "down") return;
      if (event.key === "ArrowUp") {
        const prev = opts.onHistoryUp();
        if (prev != null) {
          replInput.value(prev);
          return { type: "consume" };
        }
      } else if (event.key === "ArrowDown") {
        const next = opts.onHistoryDown();
        if (next != null) {
          replInput.value(next);
          return { type: "consume" };
        }
      }
    });

  const promptRow = new Box()
    .flexRow()
    .items("center")
    .gap(6)
    .padT(4)
    .padX(10)
    .padB(6)
    .borderTop(fg(0.12), 1, "dashed")
    .bg(fg(0.03))
    .child(promptSpan)
    .child(replInput);

  const replPane = new Box()
    .flexCol()
    .grow()
    .minH(60)
    .clip()
    .borderTop(fg(0.15))
    .child(output)
    .child(promptRow);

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
  }).bg(bgInput());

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
  }).bindShowB(dictOpen, { persist: true });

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
    setVmStatus(label: string, state: "running" | "error" | null) {
      vmLabel.set(label);
      vmState.set(state);
    },
    appendOutput(text: string, kind: OutputKind) {
      outputLines.set([...outputLines.get(), { text, kind }]);
    },
    clearOutput() {
      outputLines.set([]);
    },
    setPromptCont(cont: boolean) {
      promptCont.set(cont);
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
