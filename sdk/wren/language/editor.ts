// A Wren code editor's code intelligence — UI wiring only, for any app's
// CodeEditor (Wrench's Code and declaration tabs, Scribe, Slide's button scripts).
// Hover docs, Go to Definition (F12 and the right-click menu), completion,
// signature help (a typed `(` or `,`), document highlight (the caret's
// symbol, everywhere in the file), Find All References (Shift+F12), Rename
// Symbol (F2), diagnostics (squiggles, Alt+F8 / Shift+Alt+F8 to the next /
// previous), code actions (lightbulbs, Ctrl+.), formatting (Shift+Alt+F,
// Format on Save) and Go to Symbol (Ctrl+T in the project, Ctrl+Shift+O in
// the file) all ask the one language service (./service.ts) about the
// same unit, so they cannot disagree. The app says where a definition
// goes, how Help opens, where a references list is shown and how a rename's
// plan is applied; everything else is here (the prompt and the list are
// ./refactor-view.ts).
//
// `localStorage["yore.wren.langDebug"]="1"` traces what the editor asked and
// what the service answered (`[wren-lang]`).

import {
  Command,
  PaletteSearch,
  computed,
  effect,
  openQuickOpen,
  signal,
  untrack,
  type CodeEditor,
  type CodeEditorDiagnostic,
  type CodeEditorTextEdit,
  type Popover,
  type QuickOpenItem,
  type Window,
} from "../../gui/toolkit.ts";
import { root, type Signal } from "../../std/signal.ts";
import type { UiEnvironment } from "../../platform/ui-environment.ts";
import { formatEdits, type LineRange } from "../format.ts";
import { editorEdits } from "./edits.ts";
import {
  CODE_ACTIONS_CHORD,
  FORMAT_DOCUMENT_CHORD,
  GO_TO_FILE_SYMBOL_CHORD,
  GO_TO_SYMBOL_CHORD,
  codeKeyCommand,
  type CodeKey,
} from "./keys.ts";
import { openContextMenu } from "../../gui/menu.ts";
import { Menu } from "../../gui/toolkit.ts";
import { formatShortcut } from "../../gui/shortcuts.ts";
import { langDebug, type WrenLanguageService } from "./service.ts";
import { wrenEditorPrefs } from "./editor-prefs.ts";
import { notePopover, renamePrompt } from "./refactor-view.ts";
import { pushHandler } from "../../system/keyboard.ts";
import type {
  CodeAction,
  CodeActionCommand,
  Definition,
  HelpRef,
  LangDiagnostic,
  Position,
  ReferencesResult,
  RenamePlan,
  WorkspaceSymbol,
  WorkspaceSymbolKind,
  TypingLevel,
} from "./types.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";

/** Find All References' key in every Wren editor. */
export const FIND_REFERENCES_CHORD = "shift+f12";
/** Rename Symbol's key in every Wren editor. */
export const RENAME_SYMBOL_CHORD = "f2";
/** Next / previous problem in every Wren editor (VS Code's F8 pair is the
 *  debugger's here: Step Into / Step Over). */
export const NEXT_PROBLEM_CHORD = "alt+f8";
export const PREVIOUS_PROBLEM_CHORD = "alt+shift+f8";

/** A stopped program's side of hovering (break mode's data tips). */
export interface HoverValues {
  readonly paused: { get(): boolean };
  tip(expression: string): Promise<string | null>;
}

export interface CodeLanguageOpts {
  readonly service: WrenLanguageService;
  readonly unit: string;
  readonly window: Window;
  /** Show a definition: a place in a unit, a declaration, or a designer. */
  readonly goTo: (definition: Definition) => void;
  /** Open Help at a class's page. */
  readonly openHelp: (help: HelpRef) => void;
  /** Break-mode values win over docs while the program is stopped. */
  readonly values?: HoverValues;
  /** Items after Go to Definition / Open in Help in the right-click menu,
   *  made fresh as it opens. */
  readonly moreMenuItems?: () => Menu[];
  /** The type checking level the Code menu's Type Checking rows show and
   *  set: a Wrench project's own; else the desktop's (./editor-prefs.ts),
   *  which Scribe's and Slide's services read. */
  readonly typing?: { get(): TypingLevel; set(level: TypingLevel): void };
  /** Find All References: show the result (a References panel). Absent: the
   *  command is not offered. */
  readonly showReferences?: (result: ReferencesResult) => void;
  /** Rename Symbol: apply the plan the prompt settled on (a refusal, or
   *  null). Absent: the command is not offered. */
  readonly rename?: {
    apply(plan: Extract<RenamePlan, { ok: true }>): string | null;
    /** A unit's name in the preview. */
    unitLabel(unit: string): string;
  };
  /** Marks the app owns for this unit — the compiler's, a run's error —
   *  shown with the service's own. */
  readonly externalDiagnostics?: { get(): readonly CodeEditorDiagnostic[] };
  /** Apply this unit's edits (a code action's, a format's) as one step
   *  named `label`. Absent: the editor's own `applyEdits` — which already
   *  reaches a shared session through the editor. */
  readonly applyEdits?: (edits: readonly CodeEditorTextEdit[], label: string) => void;
  /** Carry out a command a code action names (Wrench: add a control): a
   *  refusal, or null. Absent: such actions are not offered. */
  readonly runCommand?: (command: CodeActionCommand) => string | null;
  /** Format on Save: whether it is on (the app's setting). */
  readonly formatOnSave?: { get(): boolean };
  /** Save now (Ctrl+S): the app flushes its save. Absent: the key is left
   *  alone. */
  readonly save?: () => void;
  /** A unit's name in a symbol list (Wrench: its form's). */
  readonly unitLabel?: (unit: string) => string;
  /** The editor is a command line (a REPL prompt on a scratch unit): quick
   *  fixes only — no lightbulb gutter beside a one-line prompt, no
   *  refactorings, no formatting and no Go to Symbol in File (a prompt is
   *  one command, not a file); Go to Symbol in Project stays. */
  readonly commandLine?: boolean;
  /** A code sample (Help's examples): hover, Go to Definition, Open in Help
   *  and colours only. No problems, fixes, hints, completion or editing
   *  commands: the reader cannot change it, and an example that shows a
   *  mistake on purpose must not be marked. */
  readonly readOnly?: boolean;
  /** Whether the editor's Code commands are its window's `code.*` commands
   *  (the default): one set per window, run on the editor that last had the
   *  focus. False for an editor in a dialog over another window (Slide's
   *  button script), whose commands stay in its own menus and keys. */
  readonly windowCommands?: boolean;
  /** Whether the editor may take its window's `code.*` commands now (Wrench:
   *  its Code tab is in front). Absent: always, or a command line while it
   *  has the focus. */
  readonly active?: { get(): boolean };
}

export interface CodeLanguage {
  /** Go to Definition of what the caret is on; false when it has none. */
  goToDefinition(): boolean;
  /** Find All References of what the caret is on; false when it is no
   *  symbol. */
  findReferences(): boolean;
  /** Open the Rename prompt for what the caret is on (at `at`, client
   *  coordinates, or under the caret). */
  renameSymbol(at?: { x: number; y: number }): void;
  /** Every mark in the editor — the app's and the service's — in line
   *  order: a status bar's count. */
  readonly problems: { get(): readonly CodeEditorDiagnostic[] };
  /** The service's own, as it gave them (with their rule codes). */
  readonly serviceDiagnostics: { get(): readonly LangDiagnostic[] };
  /** Move the caret to the next (or previous) problem, wrapping, and say
   *  what it is; false when there is none. */
  goToProblem(forward: boolean): boolean;
  /** The program changed outside this unit (another file's declarations,
   *  a control renamed): ask again once typing rests. */
  refreshDiagnostics(): void;
  /** The quick fixes and refactorings at the caret (or selection), in a
   *  menu at `at` (client coordinates) or under the caret. */
  showCodeActions(at?: { x: number; y: number }): void;
  /** Format the whole unit, or the selected lines (the caret's line with
   *  nothing selected), as one step; false when it was already formatted. */
  formatDocument(): boolean;
  formatSelection(): boolean;
  /** Go to Symbol: the palette over the project's symbols or this file's. */
  goToSymbol(scope: "project" | "file"): void;
  /** Ctrl+S: format first when Format on Save is on, then the app saves. */
  save(): void;
  /** Run the command a key stroke means in a Wren editor (./keys.ts);
   *  true when it was one — an app's key handler consumes it then. */
  handleKey(key: CodeKey): boolean;
  /** The Code submenu's (and right-click menu's) rows: the editor's Code
   *  commands' `menuItem()`s, made fresh. */
  commandMenuItems(): Menu[];
  /** The program replaced this unit's text (a load, a REPL prompt cleared or
   *  recalled — no edit event): drop what described the old text (signature
   *  help, highlights) and ask diagnostics again. */
  documentReplaced(): void;
}

/** A symbol kind's glyph in a symbol list. */
export const SYMBOL_ICONS: Readonly<Record<WorkspaceSymbolKind, string>> = {
  class: "script",
  form: "window-frame",
  module: "blocks",
  usercontrol: "package",
  method: "zap",
  constructor: "zap",
  property: "settings-cog",
  field: "hash",
  variable: "text-box",
  parameter: "text-box",
  object: "square",
  control: "square",
  type: "script",
};

/** Go to Symbol's rows over a list of symbols: a row's id is
 *  `symbol:<index>` into the list. */
export function symbolItems(opts: {
  readonly symbols: readonly WorkspaceSymbol[];
  readonly scope: "project" | "file";
  readonly unitLabel?: (unit: string) => string;
}): QuickOpenItem[] {
  return opts.symbols.map((s, index) => ({
    id: `symbol:${index}`,
    label: s.name,
    icon: SYMBOL_ICONS[s.kind],
    detail: [
      s.kind === "control" ? "control" : null,
      s.container,
      opts.scope === "project" && s.unit ? (opts.unitLabel?.(s.unit) ?? s.unit) : null,
    ]
      // A form's code is its unit: "Form1 · Form1" says it once.
      .filter((part, i, all) => part !== all[i - 1])
      .filter(Boolean)
      .join(" · "),
  }));
}

/** The symbol a `symbolItems` row's id names, or undefined. */
function symbolPicked(
  symbols: readonly WorkspaceSymbol[],
  id: string,
): WorkspaceSymbol | undefined {
  return id.startsWith("symbol:") ? symbols[Number(id.slice(7))] : undefined;
}

/** The hint a symbol search's field shows. */
export const SYMBOL_SEARCH_PLACEHOLDER = "Go to a symbol, or type > for commands";

/**
 * The project's symbols as its window's Command Palette search: a plain
 * query finds a symbol (the commands are typed after `>`), and a pick goes to
 * its definition. It is added to `window`, and the window's Go to Symbol in
 * Project (Ctrl+T, `code.go-to-symbol`) opens the palette on it. Wrench calls
 * it once for its window; the symbols are asked for each time the search
 * comes into use.
 */
export function symbolSearch(opts: {
  readonly window: Window;
  readonly symbols: () => readonly WorkspaceSymbol[];
  readonly unitLabel?: (unit: string) => string;
  readonly goTo: (definition: Definition) => void;
}): PaletteSearch {
  let shown: readonly WorkspaceSymbol[] = [];
  const search = new PaletteSearch("", SYMBOL_SEARCH_PLACEHOLDER);
  search.onItemsNeeded(() => {
    shown = opts.symbols();
    langDebug("editor goToSymbol", { scope: "project", count: shown.length });
    search.empty(shown.length ? "No symbol matches" : "No symbols").items(
      symbolItems({
        symbols: shown,
        scope: "project",
        ...(opts.unitLabel ? { unitLabel: opts.unitLabel } : {}),
      }),
    );
  });
  search.onPick(({ id }) => {
    const symbol = symbolPicked(shown, id);
    if (symbol) opts.goTo(symbol.definition);
  });
  opts.window.addPaletteSearch(search);
  windowCode(opts.window).projectSymbols.set(
    () => void opts.window.openCommandPalette({ query: "" }),
  );
  return search;
}

/** Go to Symbol's list over the editor (a window with no symbol search, and
 *  every file's own symbols); a pick goes to the definition. */
function symbolList(opts: {
  readonly symbols: readonly WorkspaceSymbol[];
  readonly scope: "project" | "file";
  readonly anchor: { left: number; top: number; right: number; bottom: number };
  readonly environment: UiEnvironment;
  readonly unitLabel?: (unit: string) => string;
  readonly goTo: (definition: Definition) => void;
  readonly onClose: () => void;
}): Popover {
  const { symbols } = opts;
  langDebug("editor goToSymbol", { scope: opts.scope, count: symbols.length });
  return openQuickOpen(
    {
      anchor: opts.anchor,
      placeholder: opts.scope === "file" ? "Go to symbol in this file" : "Go to symbol in project",
      empty: symbols.length ? "No symbol matches" : "No symbols",
      items: symbolItems(opts),
    },
    opts.environment,
  )
    .onPick(({ id }) => {
      const symbol = symbolPicked(symbols, id);
      if (symbol) opts.goTo(symbol.definition);
    })
    .onDismiss(opts.onClose);
}

// ── The Code commands ─────────────────────────────────────────────────────
// Quick Fix, formatting, Go to Symbol and the display settings, as Commands
// (group "Code"). Each wired editor has its own set for its menus and keys;
// a window has one more, its `code.*` commands, which run on the editor that
// last had the focus (and may take them now: `active`).

/** The group the Code commands are filed under. */
export const CODE_COMMAND_GROUP = "Code";

/** What a set of Code commands acts on: one wired editor. */
interface CodeTarget {
  /** A command line: quick fixes and the project's symbols only. */
  readonly prompt: boolean;
  readonly active: { get(): boolean };
  readonly typing: { get(): TypingLevel; set(level: TypingLevel): void };
  showCodeActions(): void;
  format(): boolean;
  formatSelection(): boolean;
  goToSymbol(scope: "project" | "file"): void;
}

/** One set of Code commands, as a menu lists them. */
interface CodeCommandSet {
  readonly quickFix: Command;
  readonly formatDocument: Command;
  readonly formatSelection: Command;
  readonly fileSymbol: Command;
  readonly projectSymbol: Command;
  readonly semanticColors: Command;
  readonly parameterHints: Command;
  readonly typeHints: Command;
  readonly typeChecking: Command;
}

function codeCommandList(set: CodeCommandSet): Command[] {
  return [
    set.quickFix,
    set.formatDocument,
    set.formatSelection,
    set.fileSymbol,
    set.projectSymbol,
    set.semanticColors,
    set.parameterHints,
    set.typeHints,
    set.typeChecking,
  ];
}

/** The Code commands over whatever `target` names now (null: none, and the
 *  commands that need an editor are greyed out). `projectSymbols`, when it
 *  answers, is how Go to Symbol in Project opens (the window's palette). */
function codeCommands(
  target: () => CodeTarget | null,
  projectSymbols: () => (() => void) | null,
): CodeCommandSet {
  const prefs = wrenEditorPrefs();
  const command = (id: string, label: string, icon: string | null) =>
    new Command(`code.${id}`, label).icon(icon).group(CODE_COMMAND_GROUP);
  const any = computed(() => target() !== null);
  const editing = computed(() => target()?.prompt === false);
  const quickFix = command("code-actions", "Quick Fix / Refactor…", "lightbulb")
    .shortcut(CODE_ACTIONS_CHORD)
    .bindEnabled(any)
    .onRun(() => untrack(target)?.showCodeActions());
  effect(() => void quickFix.label(target()?.prompt ? "Quick Fix…" : "Quick Fix / Refactor…"));
  const toggle = (
    id: string,
    label: string,
    icon: string,
    flag: { get(): boolean; set(on: boolean): void },
  ) =>
    command(id, label, icon)
      .bindChecked(computed(() => flag.get()))
      .onRun(() => flag.set(!untrack(() => flag.get())));
  const typing = () => target()?.typing ?? prefs.typing;
  return {
    quickFix,
    formatDocument: command("format-document", "Format Document", "text-align-left")
      .shortcut(FORMAT_DOCUMENT_CHORD)
      .bindEnabled(editing)
      .onRun(() => void untrack(target)?.format()),
    formatSelection: command("format-selection", "Format Selection", "text-align-left")
      .bindEnabled(editing)
      .onRun(() => void untrack(target)?.formatSelection()),
    fileSymbol: command("go-to-file-symbol", "Go to Symbol in File…", "search")
      .shortcut(GO_TO_FILE_SYMBOL_CHORD)
      .bindEnabled(editing)
      .onRun(() => untrack(target)?.goToSymbol("file")),
    projectSymbol: command("go-to-symbol", "Go to Symbol in Project…", "search")
      .shortcut(GO_TO_SYMBOL_CHORD)
      .bindEnabled(computed(() => projectSymbols() !== null || target() !== null))
      .onRun(() => {
        const open = untrack(projectSymbols);
        if (open) open();
        else untrack(target)?.goToSymbol("project");
      }),
    // What every Wren editor draws beyond the text: one setting each, for
    // all of them (./editor-prefs.ts).
    semanticColors: toggle(
      "semantic-colors",
      "Semantic Colors",
      "colors-swatch",
      prefs.semanticColors,
    ),
    parameterHints: toggle(
      "parameter-hints",
      "Parameter Name Hints",
      "wrench-label",
      prefs.parameterHints,
    ),
    typeHints: toggle("type-hints", "Type Hints", "info-box", prefs.typeHints),
    // How much the types are checked (§ 5.3): no level blocks a Run.
    typeChecking: command("type-checking", "Type Checking", "shield").submenu(
      (
        [
          ["standard", "Standard"],
          ["strict", "Strict"],
          ["off", "Off"],
        ] as const
      ).map(([value, label]) =>
        new Command(`code.type-checking.${value}`, label)
          .indicator("radio")
          .bindChecked(computed(() => typing().get() === value))
          .onRun(() => untrack(typing).set(value)),
      ),
    ),
  };
}

/** A window's `code.*` commands and the editors they may run on. */
interface WindowCode {
  /** The wired editors, the one that last had the focus first. */
  readonly targets: Signal<readonly CodeTarget[]>;
  /** How Go to Symbol in Project opens the window's symbol search, if it has one. */
  readonly projectSymbols: Signal<(() => void) | null>;
  readonly commands: readonly Command[];
}

const windowCodes = new WeakMap<Window, WindowCode>();

/** The window's `code.*` commands, made and added on first use — and added
 *  again when a view's hot rebuild took them off with its generation. */
function windowCode(win: Window): WindowCode {
  let code = windowCodes.get(win);
  if (!code) {
    const targets = signal<readonly CodeTarget[]>([]);
    const projectSymbols = signal<(() => void) | null>(null);
    // Owned by the window's lifetime, not a view's: they read desktop-wide
    // settings, so they end with the window.
    const commands = root((dispose) => {
      win.own(dispose);
      const current = computed(() => targets.get().find((t) => t.active.get()) ?? null);
      return codeCommandList(
        codeCommands(
          () => current.get(),
          () => projectSymbols.get(),
        ),
      );
    });
    code = { targets, projectSymbols, commands };
    windowCodes.set(win, code);
  }
  for (const command of code.commands)
    if (!untrack(() => win.command(command.id))) win.addCommand(command);
  return code;
}

/** How long the caret rests before its symbol's occurrences are marked. */
const HIGHLIGHT_DELAY_MS = 60;
/** How soon after an edit completion's names are gathered again: short
 *  enough that a name just declared is offered by the time it is typed. */
const COMPLETION_DELAY_MS = 80;
/** How long typing rests before the service's diagnostics are asked again:
 *  long enough that a half-typed name (`button1.te`) is not flagged
 *  mid-word. */
const DIAGNOSTICS_DELAY_MS = 300;

export function wireCodeLanguage(editor: CodeEditor, opts: CodeLanguageOpts): CodeLanguage {
  const { service, unit } = opts;
  const prompt = opts.commandLine === true;
  const readOnly = opts.readOnly === true;
  let caret: Position = { line: 1, col: 1 };
  editor.onSelectionChange((selection) => {
    caret = selection;
    scheduleSignature(false);
    scheduleArguments(false);
    scheduleHighlights();
  });

  // ── Signature help: a typed `(` or `,` opens it; while it is open every
  // edit and caret move asks again, and the service's null (the caret left
  // the call, a `)` closed it) hides it. Escape hides it too — pushed on the
  // keyboard broker, which runs before the enclosing window or dialog, so
  // Escape closes the help and nothing else. Asked on a microtask: the
  // editor reports the edit before the caret move, and the app's own change
  // handler (which hands the service the new text) may run after this one.
  let signatureShown = false;
  let signatureQueued = false;
  let typed = false;
  let offEscape: (() => void) | null = null;
  function hideSignature(): void {
    if (!signatureShown) return;
    signatureShown = false;
    offEscape?.();
    offEscape = null;
    editor.signatureHelp(null);
  }
  function scheduleSignature(edit: boolean): void {
    if (edit) typed = true;
    if (signatureQueued) return;
    signatureQueued = true;
    queueMicrotask(() => {
      signatureQueued = false;
      const trigger = typed && /[(,]/.test(charBeforeCaret());
      typed = false;
      if (!signatureShown && !trigger) return;
      const help = service.signatureHelp(unit, caret);
      if (!help) {
        hideSignature();
        return;
      }
      editor.signatureHelp(help);
      if (!signatureShown) {
        signatureShown = true;
        // Escape always hides the help, but only takes the key while typing
        // is where it went: after a click into the designer the key is the
        // designer's again.
        offEscape = pushHandler("wren-signature-help", (e) => {
          if (e.key !== "Escape") return false;
          hideSignature();
          return e.inText;
        });
      }
    });
  }
  function lineBeforeCaret(): string {
    const line = editor.getValue().split("\n")[caret.line - 1] ?? "";
    return line.slice(0, caret.col - 1);
  }
  function charBeforeCaret(): string {
    const line = editor.getValue().split("\n")[caret.line - 1] ?? "";
    return line
      .slice(0, caret.col - 1)
      .trimEnd()
      .slice(-1);
  }
  editor.onUserEdit(() => {
    scheduleSignature(true);
    scheduleArguments(true);
  });

  // ── Argument completions: the values a binding's parameter takes (an
  // enum's literals, a record's keys), offered where they go — inside the
  // string too. Typing what can start an argument, a key or a value asks;
  // while a place is offered every edit and caret move asks again, and the
  // service's null withdraws it. On a microtask, like signature help.
  let argumentsPlaced = false;
  let argumentsQueued = false;
  let argumentsTyped = false;
  function scheduleArguments(edit: boolean): void {
    if (edit) argumentsTyped = true;
    if (argumentsQueued) return;
    argumentsQueued = true;
    queueMicrotask(() => {
      argumentsQueued = false;
      // A type starts after `as`, `(of` or a type's `or` too.
      const trigger =
        argumentsTyped &&
        (/[(,"{:[]/.test(charBeforeCaret()) || /\b(as|of|or) $/.test(lineBeforeCaret()));
      argumentsTyped = false;
      if (!argumentsPlaced && !trigger) return;
      const found = service.argumentCompletions(unit, caret);
      argumentsPlaced = found !== null;
      editor.contextCompletions(found);
    });
  }

  // ── Document highlight: once the caret rests, every occurrence of its
  // symbol in this file is marked, the declaration differently.
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let highlighted = false;
  function scheduleHighlights(): void {
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      highlightTimer = null;
      const marks = service.documentHighlights(unit, caret);
      // A lone occurrence says nothing.
      const shown = marks.length > 1 ? marks : [];
      if (!shown.length && !highlighted) return;
      highlighted = shown.length > 0;
      editor.highlights(shown.map(({ line, col, endCol, kind }) => ({ line, col, endCol, kind })));
    }, HIGHLIGHT_DELAY_MS);
  }
  // ── The completion list's Escape: CodeMirror closes the list on Escape,
  // but the keyboard broker runs first, so a dialog around the editor
  // (Slide's button script) would close instead. While the list is open,
  // Escape closes the list and nothing else.
  let offCompletionEscape: (() => void) | null = null;
  editor.onCompletionChange((open) => {
    if (open && !offCompletionEscape)
      offCompletionEscape = pushHandler("wren-completion", (e) => {
        if (e.key !== "Escape") return false;
        editor.closeCompletion();
        return true;
      });
    else if (!open && offCompletionEscape) {
      offCompletionEscape();
      offCompletionEscape = null;
    }
  });

  // ── Diagnostics: the service's for this unit, asked once typing rests
  // (one unit's index — cheap), shown with the app's own marks.
  const own = signal<readonly LangDiagnostic[]>([]);
  let diagnosticsTimer: ReturnType<typeof setTimeout> | null = null;
  let decorateTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleDiagnostics(delay = DIAGNOSTICS_DELAY_MS): void {
    if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
    diagnosticsTimer = setTimeout(() => {
      diagnosticsTimer = null;
      if (!readOnly) own.set(service.diagnostics(unit));
      // Its own task: the unit's index is warm, and neither task alone holds
      // the thread long on a long module.
      if (decorateTimer) clearTimeout(decorateTimer);
      decorateTimer = setTimeout(() => {
        decorateTimer = null;
        decorate();
      }, 0);
    }, delay);
  }

  // ── Semantic colouring and inlay hints: asked with the diagnostics, once
  // typing rests (the unit's index is up to date by then, so they read it
  // for a few milliseconds more). Between asks the marks follow the edits.
  // A prompt gets colours but no hints: a one-line command has no room.
  const prefs = wrenEditorPrefs();
  let coloured = false;
  let hinted = false;
  function decorate(): void {
    const colours = prefs.semanticColors.get();
    if (colours || coloured) {
      editor.semanticTokens(
        colours
          ? service.semanticTokens(unit).map(({ line, col, endCol, type, modifiers }) => ({
              line,
              col,
              endCol,
              type,
              modifiers,
            }))
          : [],
      );
      coloured = colours;
    }
    const hints = {
      parameters: !prompt && !readOnly && prefs.parameterHints.get(),
      types: !prompt && !readOnly && prefs.typeHints.get(),
    };
    if (hints.parameters || hints.types || hinted) {
      editor.inlayHints(
        service.inlayHints(unit, hints).map(({ line, col, kind, label, insert }) => ({
          line,
          col,
          kind,
          label,
          ...(insert ? { insert } : {}),
        })),
      );
      hinted = hints.parameters || hints.types;
    }
  }
  // A toggle (in this editor or another) takes effect at once.
  const typing = opts.typing ?? prefs.typing;
  effect(() => {
    prefs.semanticColors.get();
    prefs.parameterHints.get();
    prefs.typeHints.get();
    typing.get();
    scheduleDiagnostics(0);
  });
  editor.onChange(() => scheduleDiagnostics());
  scheduleDiagnostics(0);
  // The library loads late, and until it has, no receiver's class is known:
  // ask again when it lands. (Asking for a core class subscribes this effect
  // to the load; once it is in, the effect reads nothing and never reruns.)
  let libraryIn = false;
  effect(() => {
    if (libraryIn) return;
    libraryIn = service.classNamed("Object") !== null;
    if (libraryIn) scheduleDiagnostics(0);
  });
  const problems = computed((): readonly CodeEditorDiagnostic[] =>
    [
      ...(opts.externalDiagnostics?.get() ?? []),
      ...own.get().map(({ line, col, endCol, message, severity }) => ({
        line,
        col,
        endCol,
        message,
        severity,
      })),
    ].sort((a, b) => a.line - b.line || (a.col ?? 0) - (b.col ?? 0)),
  );
  effect(() => void editor.diagnostics(problems.get()));
  let note: Popover | null = null;
  function goToProblem(forward: boolean): boolean {
    const list = problems.get();
    if (list.length === 0) return false;
    const at = (d: CodeEditorDiagnostic) => ({ line: d.line, col: d.col ?? 1 });
    const after = (d: CodeEditorDiagnostic) =>
      at(d).line > caret.line || (at(d).line === caret.line && at(d).col > caret.col);
    const before = (d: CodeEditorDiagnostic) =>
      at(d).line < caret.line || (at(d).line === caret.line && at(d).col < caret.col);
    const target = forward
      ? (list.find(after) ?? list[0]!)
      : ([...list].reverse().find(before) ?? list[list.length - 1]!);
    editor.setSelection(at(target));
    editor.focus();
    langDebug("editor goToProblem", { unit, forward, target });
    // Say what it is, under the caret, once the editor has moved it (one
    // note at a time: the next Alt+F8 replaces it).
    note?.close();
    note = null;
    setTimeout(() => {
      const box = editor.caretBounds();
      if (!box) return;
      note = notePopover({
        anchor: box,
        environment: widgetKernel(opts.window).requireEnvironment(),
        text: target.message,
        onClose: () => {
          note = null;
          editor.focus();
        },
      });
    }, 0);
    return true;
  }

  // ── Code actions: lightbulbs on the lines with a fix, Ctrl+. at the caret
  // (the selection's lines, for Extract Method), a menu of what applies.
  if (!prompt && !readOnly) {
    editor.codeActions([]);
    // Lightbulbs follow the diagnostics, not every keystroke: the service
    // reads the program, which would make this effect re-run per edit.
    effect(() => {
      const list = own.get();
      untrack(() => editor.codeActions(service.fixableLines(unit, list)));
    });
  }
  editor.onCodeActionClick((line, bounds) =>
    showActionsMenu({ from: { line, col: 1 }, to: { line, col: 1 } }, bounds.left, bounds.bottom),
  );
  function applyHere(edits: readonly CodeEditorTextEdit[], label: string): void {
    if (opts.applyEdits) opts.applyEdits(edits, label);
    else editor.applyEdits(edits, label);
  }
  function tell(text: string): void {
    const box = editor.caretBounds();
    if (!box) return;
    notePopover({
      anchor: box,
      environment: widgetKernel(opts.window).requireEnvironment(),
      text,
      onClose: () => editor.focus(),
    });
  }
  function runAction(action: CodeAction): void {
    langDebug("editor codeAction", { unit, title: action.title });
    const mine = action.edit?.units.find((u) => u.unit === unit);
    if (action.edit && mine) applyHere(editorEdits(mine.edits), action.edit.label);
    if (action.command) {
      const refusal = opts.runCommand?.(action.command) ?? null;
      if (refusal) tell(refusal);
    }
    const reveal = action.reveal;
    if (reveal?.unit === unit)
      setTimeout(() => {
        editor.setSelection(reveal.at);
        editor.focus();
      }, 0);
    const rename = action.rename;
    if (!rename) return;
    if (rename.name !== undefined) {
      const plan = service.rename(rename.unit, rename.at, rename.name);
      const refusal = plan.ok ? (opts.rename?.apply(plan) ?? null) : plan.error;
      if (refusal) tell(refusal);
      return;
    }
    // After the edit is in (and the app has handed the service the new
    // text), the Rename prompt at the new name: Extract Method's flow.
    setTimeout(() => {
      editor.setSelection(rename.at);
      caret = rename.at;
      renameSymbol();
    }, 0);
  }
  function actionItems(list: readonly CodeAction[]): Menu[] {
    const row = (a: CodeAction): Menu =>
      new Menu(a.disabled ? `${a.title} (${a.disabled})` : a.title)
        .icon(a.kind === "quickfix" ? "lightbulb" : "sparkles")
        .enabled(a.disabled === undefined)
        .onClick(() => void runAction(a));
    const usable = list.filter(
      (a) => (!a.command || opts.runCommand) && (!prompt || a.kind === "quickfix"),
    );
    const fixes = usable.filter((a) => a.kind === "quickfix").map(row);
    const refactors: Menu[] = [];
    const groups = new Map<string, CodeAction[]>();
    for (const a of usable.filter((x) => x.kind === "refactor")) {
      if (!a.group) {
        refactors.push(row(a));
        continue;
      }
      let g = groups.get(a.group);
      if (!g) {
        groups.set(a.group, (g = []));
        const group = new Menu(a.group).icon("sparkles");
        const members = g;
        group.onOpen(() => group.replaceItems(members.map(row)));
        refactors.push(group);
      }
      g.push(a);
    }
    return fixes.length && refactors.length
      ? [...fixes, new Menu().separator(), ...refactors]
      : [...fixes, ...refactors];
  }
  function showActionsMenu(range: { from: Position; to: Position }, x?: number, y?: number): void {
    const list = service.codeActions(unit, range);
    const items = actionItems(list);
    if (!items.length) {
      tell("No quick fixes or refactorings here.");
      return;
    }
    const box = x === undefined ? editor.caretBounds() : null;
    const left = x ?? box?.left ?? 0;
    const top = y ?? box?.bottom ?? 0;
    openContextMenu(
      left,
      top,
      new Menu().replaceItems(items),
      widgetKernel(opts.window).requireEnvironment(),
    );
  }
  function showCodeActions(at?: { x: number; y: number }): void {
    const range = editor.selectionRange();
    showActionsMenu(range, at?.x, at?.y);
  }

  // ── Formatting (../format.ts): the smallest edits, one named step. ──────
  function format(range?: LineRange): boolean {
    if (prompt) return false;
    const edits = formatEdits(editor.getValue(), range);
    langDebug("editor format", { unit, range: range ?? "document", edits: edits.length });
    if (!edits.length) return false;
    applyHere(edits, range ? "Format Selection" : "Format Document");
    return true;
  }
  function formatSelection(): boolean {
    const { from, to } = editor.selectionRange();
    // A selection ending at a line's start does not take that line.
    const last = to.line > from.line && to.col === 1 ? to.line - 1 : to.line;
    return format({ from: from.line, to: last });
  }
  function save(): void {
    if (opts.formatOnSave?.get()) format();
    opts.save?.();
  }

  // ── Go to Symbol ────────────────────────────────────────────────────────
  // The project's symbols are the window's palette search when it has one
  // (symbolSearch); else, and for this file's, a list over the editor.
  function goToSymbol(scope: "project" | "file"): void {
    if (prompt && scope === "file") return;
    const search = scope === "project" ? windowCodes.get(opts.window)?.projectSymbols.get() : null;
    if (search) {
      search();
      return;
    }
    const symbols = scope === "file" ? service.documentSymbols(unit) : service.workspaceSymbols();
    const unitLabel = opts.unitLabel ?? opts.rename?.unitLabel;
    symbolList({
      symbols,
      scope,
      anchor: editor.measure(),
      environment: widgetKernel(opts.window).requireEnvironment(),
      ...(unitLabel ? { unitLabel } : {}),
      goTo: opts.goTo,
      onClose: () => editor.focus(),
    });
  }

  function handleKey(key: CodeKey): boolean {
    const command = codeKeyCommand(key);
    switch (command) {
      case "code-actions":
        showCodeActions();
        return true;
      case "format-document":
        format();
        return true;
      case "go-to-symbol":
        goToSymbol("project");
        return true;
      case "go-to-file-symbol":
        goToSymbol("file");
        return true;
      case "save":
        if (!opts.save && !opts.formatOnSave) return false;
        save();
        return true;
      default:
        return false;
    }
  }
  // ── The Code commands: this editor's own set (its menus), and its
  // window's `code.*` commands, which run on it while it is the editor in
  // front.
  // A command line takes them only while it has the focus.
  const focused = signal(false);
  editor.onFocusChange((on) => focused.set(on));
  const target: CodeTarget = {
    prompt,
    active: opts.active ?? (prompt ? focused : { get: () => true }),
    typing,
    showCodeActions: () => showCodeActions(),
    format: () => format(),
    formatSelection: () => formatSelection(),
    goToSymbol: (scope) => goToSymbol(scope),
  };
  // A code sample (readOnly) has no Code commands at all.
  const commands = readOnly
    ? null
    : codeCommands(
        () => target,
        () => windowCodes.get(opts.window)?.projectSymbols.get() ?? null,
      );
  if (!readOnly && opts.windowCommands !== false) {
    const code = windowCode(opts.window);
    // Wired editors queue behind those that have had the focus.
    code.targets.set([...untrack(() => code.targets.get()), target]);
    editor.onFocusChange((focused) => {
      if (!focused) return;
      const rest = untrack(() => code.targets.get()).filter((t) => t !== target);
      code.targets.set([target, ...rest]);
    });
    editor.own(() =>
      code.targets.set(untrack(() => code.targets.get()).filter((t) => t !== target)),
    );
  }
  function commandMenuItems(): Menu[] {
    if (!commands) return [];
    const rule = () => new Menu().separator();
    // A prompt keeps its quick fixes (no refactorings) and the project's
    // symbols; it shows colours, never hints.
    if (prompt)
      return [
        commands.quickFix.menuItem(),
        commands.projectSymbol.menuItem(),
        rule(),
        commands.semanticColors.menuItem(),
      ];
    return [
      commands.quickFix.menuItem(),
      commands.formatDocument.menuItem(),
      commands.formatSelection.menuItem(),
      commands.fileSymbol.menuItem(),
      commands.projectSymbol.menuItem(),
      rule(),
      commands.semanticColors.menuItem(),
      commands.parameterHints.menuItem(),
      commands.typeHints.menuItem(),
      commands.typeChecking.menuItem(),
    ];
  }

  editor.own(() => {
    if (highlightTimer) clearTimeout(highlightTimer);
    if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
    if (decorateTimer) clearTimeout(decorateTimer);
    if (completionTimer) clearTimeout(completionTimer);
    offEscape?.();
    offCompletionEscape?.();
    note?.close();
  });

  // Completion: the service's scope for this unit, asked again shortly after
  // each edit and when the library lands. Asked per keystroke, a long
  // module's scope (thousands of names) was the biggest cost of typing.
  let completionTimer: ReturnType<typeof setTimeout> | null = null;
  function scheduleCompletions(): void {
    if (completionTimer) clearTimeout(completionTimer);
    completionTimer = setTimeout(() => {
      completionTimer = null;
      editor.completions(service.completionScope(unit));
    }, COMPLETION_DELAY_MS);
  }
  editor.onChange(() => scheduleCompletions());
  // Now, and again when the library lands (as diagnostics do: once it is
  // in, the effect reads nothing and never runs again).
  let completionLibrary = readOnly;
  effect(() => {
    if (completionLibrary) return;
    completionLibrary = service.classNamed("Object") !== null;
    untrack(() => editor.completions(service.completionScope(unit)));
  });

  // ── Hover: a stopped program's value, else what the name is ────────────
  editor.dataTips(true);
  let hoverSerial = 0;
  let shownHelp: HelpRef | null = null;
  editor.onHoverExpression((hover) => {
    const serial = ++hoverSerial;
    shownHelp = null;
    if (!hover) {
      editor.dataTip(null);
      return;
    }
    const docTip = () => {
      const doc = service.hover(unit, hover.expression, hover);
      langDebug("editor hover", { unit, expression: hover.expression, at: hover, doc });
      if (!doc) return;
      shownHelp = doc.help ?? null;
      editor.dataTip({
        line: hover.line,
        col: hover.col,
        text: doc.text,
        ...(doc.detail ? { detail: doc.detail } : {}),
        ...(doc.help ? { link: "Open in Help" } : {}),
      });
    };
    const values = opts.values;
    if (!values?.paused.get()) {
      docTip();
      return;
    }
    void values.tip(hover.expression).then((text) => {
      if (serial !== hoverSerial) return;
      if (text === null) docTip();
      else editor.dataTip({ line: hover.line, col: hover.col, text });
    });
  });
  editor.onDataTipLink(() => {
    if (shownHelp) opts.openHelp(shownHelp);
  });

  // ── Go to Definition (F12, or the right-click menu) ─────────────────────
  const definitionAtCaret = (): Definition | null => {
    const expression = editor.expressionAtCaret();
    const definition = expression ? service.definition(unit, expression, caret) : null;
    langDebug("editor definition", { unit, expression, at: caret, definition });
    return definition;
  };
  function goToDefinition(): boolean {
    const definition = definitionAtCaret();
    if (definition) opts.goTo(definition);
    return definition !== null;
  }
  // ── Find All References (Shift+F12) and Rename Symbol (F2) ─────────────
  function findReferences(): boolean {
    const show = opts.showReferences;
    const result = show ? service.references(unit, caret) : null;
    langDebug("editor references", { unit, at: caret, count: result?.references.length ?? null });
    if (!show || !result) return false;
    show(result);
    return true;
  }
  function renameSymbol(at?: { x: number; y: number }): void {
    const rename = opts.rename;
    if (!rename) return;
    const box = editor.caretBounds();
    const anchor = at
      ? { left: at.x, top: at.y, right: at.x, bottom: at.y }
      : (box ?? { left: 0, top: 0, right: 0, bottom: 0 });
    const environment = widgetKernel(opts.window).requireEnvironment();
    const where = caret;
    const prepared = service.prepareRename(unit, where);
    if ("error" in prepared) {
      notePopover({ anchor, environment, text: prepared.error, onClose: () => editor.focus() });
      return;
    }
    renamePrompt({
      anchor,
      environment,
      symbol: prepared.symbol,
      unitLabel: rename.unitLabel,
      plan: (name) => service.rename(unit, where, name),
      apply: (plan) => rename.apply(plan),
      onClose: () => editor.focus(),
    });
  }

  // The editor has already moved the caret to the pressed place.
  editor.onRightClick((sample) => {
    const definition = definitionAtCaret();
    const expression = editor.expressionAtCaret();
    const help = expression ? (service.hover(unit, expression, caret)?.help ?? null) : null;
    const symbol = opts.showReferences || opts.rename ? service.symbolAt(unit, caret) : null;
    const items: Menu[] = [
      new Menu("Go to Definition")
        .icon("arrow-right")
        // Every Wren editor binds F12 to it (Wrench, Scribe, Slide).
        .shortcutHint("F12")
        .enabled(definition !== null)
        .onClick(() => {
          if (definition) opts.goTo(definition);
        }),
      ...(opts.showReferences
        ? [
            new Menu("Find All References")
              .icon("bulletlist")
              .shortcutHint(formatShortcut(FIND_REFERENCES_CHORD))
              .enabled(symbol !== null)
              .onClick(() => void findReferences()),
          ]
        : []),
      ...(opts.rename
        ? [
            new Menu("Rename Symbol…")
              .icon("pencil")
              .shortcutHint(formatShortcut(RENAME_SYMBOL_CHORD))
              .enabled(symbol !== null)
              .onClick(() => void renameSymbol({ x: sample.x, y: sample.y })),
          ]
        : []),
      new Menu("Open in Help")
        .icon("book")
        .enabled(help !== null)
        .onClick(() => {
          if (help) opts.openHelp(help);
        }),
      ...(readOnly ? [] : [new Menu().separator(), ...commandMenuItems()]),
      ...(opts.moreMenuItems?.() ?? []),
    ];
    openContextMenu(
      sample.x,
      sample.y,
      new Menu().replaceItems(items),
      widgetKernel(opts.window).requireEnvironment(),
    );
  });

  return {
    goToDefinition,
    findReferences,
    renameSymbol,
    problems,
    serviceDiagnostics: own,
    goToProblem,
    refreshDiagnostics: () => scheduleDiagnostics(),
    showCodeActions,
    formatDocument: () => format(),
    formatSelection,
    goToSymbol,
    save,
    handleKey,
    commandMenuItems,
    documentReplaced() {
      hideSignature();
      if (highlightTimer) clearTimeout(highlightTimer);
      if (highlighted) editor.highlights([]);
      highlighted = false;
      scheduleDiagnostics(0);
    },
  };
}
