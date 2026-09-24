// A Wren code editor's code intelligence — UI wiring only, for any app's
// CodeEditor (Wrench's Code and declaration tabs, Scribe, Slide's button scripts).
// Hover docs, Go to Definition (F12 and the right-click menu) and completion
// all ask the one language service (./service.ts) about the same unit, so
// they cannot disagree. The app says where a definition goes and how Help
// opens; everything else is here.
//
// `localStorage["yore.wren.langDebug"]="1"` traces what the editor asked and
// what the service answered (`[wren-lang]`).

import { effect, type CodeEditor, type Window } from "../../../sdk/gui/toolkit.ts";
import { openContextMenu, type MenuItem } from "../../../sdk/gui/menu.ts";
import { langDebug, type WrenLanguageService } from "./service.ts";
import type { Definition, HelpRef, Position } from "./types.ts";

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
}

export interface CodeLanguage {
  /** Go to Definition of what the caret is on; false when it has none. */
  goToDefinition(): boolean;
}

export function wireCodeLanguage(editor: CodeEditor, opts: CodeLanguageOpts): CodeLanguage {
  const { service, unit } = opts;
  let caret: Position = { line: 1, col: 1 };
  editor.onSelectionChange((selection) => {
    caret = selection;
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
  // The editor has already moved the caret to the pressed place.
  editor.onRightClick((sample) => {
    const definition = definitionAtCaret();
    const expression = editor.expressionAtCaret();
    const help = expression ? (service.hover(unit, expression, caret)?.help ?? null) : null;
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

  return { goToDefinition };
}
