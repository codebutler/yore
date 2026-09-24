// A Wren code editor's code intelligence — UI wiring only, for any app's
// CodeEditor (Wrench's Code and declaration tabs, Scribe, Slide's button scripts).
// Hover docs, Go to Definition (F12 and the right-click menu), completion,
// signature help (a typed `(` or `,`), document highlight (the caret's
// symbol, everywhere in the file), Find All References (Shift+F12), Rename
// Symbol (F2) and diagnostics (squiggles, Alt+F8 / Shift+Alt+F8 to the next /
// previous) all ask the one language service (./service.ts) about the
// same unit, so they cannot disagree. The app says where a definition
// goes, how Help opens, where a references list is shown and how a rename's
// plan is applied; everything else is here (the prompt and the list are
// ./refactor-view.ts).
//
// `localStorage["yore.wren.langDebug"]="1"` traces what the editor asked and
// what the service answered (`[wren-lang]`).

import {
  computed,
  effect,
  signal,
  type CodeEditor,
  type CodeEditorDiagnostic,
  type PopoverHandle,
  type Window,
} from "../../../sdk/gui/toolkit.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { formatShortcut } from "../../../sdk/gui/shortcuts.ts";
import { langDebug, type WrenLanguageService } from "./service.ts";
import { notePopover, renamePrompt } from "./refactor-view.ts";
import { pushHandler } from "../../keyboard.ts";
import type {
  Definition,
  HelpRef,
  LangDiagnostic,
  Position,
  ReferencesResult,
  RenamePlan,
} from "./types.ts";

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
  /** Rows after Go to Definition / Open in Help in the right-click menu. */
  readonly moreMenuItems?: () => MenuItem[];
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
  /** The program replaced this unit's text (a load, a REPL prompt cleared or
   *  recalled — no edit event): drop what described the old text (signature
   *  help, highlights) and ask diagnostics again. */
  documentReplaced(): void;
}

/** How long the caret rests before its symbol's occurrences are marked. */
const HIGHLIGHT_DELAY_MS = 60;
/** How long typing rests before the service's diagnostics are asked again:
 *  long enough that a half-typed name (`button1.te`) is not flagged
 *  mid-word. */
const DIAGNOSTICS_DELAY_MS = 300;

export function wireCodeLanguage(editor: CodeEditor, opts: CodeLanguageOpts): CodeLanguage {
  const { service, unit } = opts;
  let caret: Position = { line: 1, col: 1 };
  editor.onSelectionChange((selection) => {
    caret = selection;
    scheduleSignature(false);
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
  function charBeforeCaret(): string {
    const line = editor.getValue().split("\n")[caret.line - 1] ?? "";
    return line
      .slice(0, caret.col - 1)
      .trimEnd()
      .slice(-1);
  }
  editor.onUserEdit(() => scheduleSignature(true));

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
  function scheduleDiagnostics(delay = DIAGNOSTICS_DELAY_MS): void {
    if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
    diagnosticsTimer = setTimeout(() => {
      diagnosticsTimer = null;
      own.set(service.diagnostics(unit));
    }, delay);
  }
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
  let note: PopoverHandle | null = null;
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
        environment: opts.window.requireEnvironment(),
        text: target.message,
        onClose: () => {
          note = null;
          editor.focus();
        },
      });
    }, 0);
    return true;
  }

  editor.own(() => {
    if (highlightTimer) clearTimeout(highlightTimer);
    if (diagnosticsTimer) clearTimeout(diagnosticsTimer);
    offEscape?.();
    offCompletionEscape?.();
    note?.close();
  });

  // Completion: the service's scope for this unit (it re-reads the project,
  // so this effect follows every edit and the library's late load).
  effect(() => void editor.completions(service.completionScope(unit)));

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
    const environment = opts.window.requireEnvironment();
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
    const items: MenuItem[] = [
      {
        label: "Go to Definition",
        iconName: "arrow-right",
        // Every Wren editor binds F12 to it (Wrench, Scribe, Slide).
        shortcut: "F12",
        disabled: definition === null,
        action: () => {
          if (definition) opts.goTo(definition);
        },
      },
      ...(opts.showReferences
        ? [
            {
              label: "Find All References",
              iconName: "bulletlist",
              shortcut: formatShortcut(FIND_REFERENCES_CHORD),
              disabled: symbol === null,
              action: () => void findReferences(),
            },
          ]
        : []),
      ...(opts.rename
        ? [
            {
              label: "Rename Symbol…",
              iconName: "pencil",
              shortcut: formatShortcut(RENAME_SYMBOL_CHORD),
              disabled: symbol === null,
              action: () => renameSymbol({ x: sample.x, y: sample.y }),
            },
          ]
        : []),
      {
        label: "Open in Help",
        iconName: "book",
        disabled: help === null,
        action: () => {
          if (help) opts.openHelp(help);
        },
      },
      ...(opts.moreMenuItems?.() ?? []),
    ];
    openContextMenu(sample.x, sample.y, items, opts.window.requireEnvironment());
  });

  return {
    goToDefinition,
    findReferences,
    renameSymbol,
    problems,
    serviceDiagnostics: own,
    goToProblem,
    refreshDiagnostics: () => scheduleDiagnostics(),
    documentReplaced() {
      hideSignature();
      if (highlightTimer) clearTimeout(highlightTimer);
      if (highlighted) editor.highlights([]);
      highlighted = false;
      scheduleDiagnostics(0);
    },
  };
}
