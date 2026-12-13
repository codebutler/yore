// A declaration: a class with no user source (a core, desktop, app or
// object-model class) shown as read-only Wren — "metadata as source". Hover,
// F12 and Open in Help work in it as in any code editor (./editor.ts). Wrench
// shows one in a tab; Scribe and Slide in a window of its own
// (./declaration-window.ts). UI wiring only.

import {
  Box,
  CodeEditor,
  Notice,
  Spacer,
  signal,
  accentColor as accent,
  foregroundColor as fg,
  inputColor as bgInput,
  type Window,
  Text,
  Button,
} from "../../gui/toolkit.ts";
import { foldRegions, outline, separatorLines } from "../outline.ts";
import { wireCodeLanguage, type CodeLanguageOpts } from "./editor.ts";
import type { WrenLanguageService } from "./service.ts";
import type { Declaration, Definition, HelpRef, Position } from "./types.ts";

type Caret = Position;

export interface DeclarationView {
  readonly pane: Box;
  readonly editor: CodeEditor;
  /** Put the caret at `caret`; `focus: false` leaves the keyboard where it
   *  is (the code Outline's arrow keys). */
  reveal(caret: Caret, focus?: boolean): void;
  /** The caret's line (the code Outline follows it). */
  caretLine(): number;
  /** The caret's line and column. */
  caret(): Caret;
  goToDefinition(): boolean;
  /** Find All References of the member (or class) on the caret's line. */
  findReferences(): boolean;
  /** Rename it — refused, with why, unless it stands for the program's own
   *  declaration (Wrench's `Windows.Book`). */
  renameSymbol(): void;
}

export interface DeclarationViewOpts {
  readonly language: WrenLanguageService;
  readonly window: Window;
  readonly goTo: (definition: Definition) => void;
  readonly openHelp: (help: HelpRef) => unknown;
  /** Where Find All References lists (as in a Code tab); absent: not offered. */
  readonly showReferences?: CodeLanguageOpts["showReferences"];
  readonly rename?: CodeLanguageOpts["rename"];
  /** Whether it takes its window's Code commands now (its tab is in front). */
  readonly active?: CodeLanguageOpts["active"];
}

/** A class with no user source (a core, desktop, app or object-model class)
 *  as read-only Wren: its members' declarations with their documentation as
 *  comments ("metadata as source"). Hover, F12 and Open in Help work in it
 *  as in any Code tab. */
export function buildDeclarationView(
  decl: Declaration,
  opts: DeclarationViewOpts,
): DeclarationView {
  const editor = new CodeEditor().grow().minH(0).language("wren").lineNumbers().readOnly(true);
  editor.setValue(decl.source);
  // Like a Code tab: members fold, rules separate them, the Outline follows
  // the caret.
  const tree = outline(decl.source);
  editor.foldRanges(foldRegions(tree)).separators(separatorLines(tree, decl.source));
  const caret = signal<Caret>({ line: 1, col: 1 });
  editor.onSelectionChange(({ line, col }) => {
    caret.set({ line, col });
  });
  const language = wireCodeLanguage(editor, {
    service: opts.language,
    unit: decl.unit,
    window: opts.window,
    goTo: opts.goTo,
    openHelp: opts.openHelp,
    ...(opts.showReferences ? { showReferences: opts.showReferences } : {}),
    ...(opts.rename ? { rename: opts.rename } : {}),
    ...(opts.active ? { active: opts.active } : {}),
  });
  const help = decl.help;
  const band = new Notice()
    .flexNone()
    .flexRow()
    .gap(8)
    .padX(10)
    .padY(4)
    .children([
      new Text(`${decl.className} — read-only declaration, generated from its reference.`)
        .size(13)
        .foreground(fg(0.7)),
      new Spacer(),
      ...(help
        ? [
            new Button("Open in Help")
              .look("ghost")
              .foreground(accent())
              .ariaLabel(`Open ${decl.className} in Help`)
              .onClick(() => opts.openHelp(help)),
          ]
        : []),
    ]);
  const pane = new Box()
    .flexCol()
    .grow()
    .minH(0)
    .background(bgInput())
    .ariaLabel(`${decl.className} declaration`)
    .children([band, new Box().flexCol().grow().minH(0).clip().child(editor)]);
  return {
    pane,
    editor,
    reveal(next, focus = true) {
      editor.setSelection(next);
      caret.set(next);
      if (focus) editor.focus();
    },
    caretLine: () => caret.get().line,
    caret: () => caret.get(),
    goToDefinition: () => language.goToDefinition(),
    findReferences: () => language.findReferences(),
    renameSymbol: () => {
      language.renameSymbol();
    },
  };
}

/** Where Go to Definition lands in a declaration: the member's name on its
 *  line, else the class line. */
export function declarationCaret(
  decl: Declaration,
  definition: { readonly member?: string; readonly isStatic?: boolean },
): Position {
  const lines = decl.source.split("\n");
  const line = definition.member ? decl.lineOf(definition.member, definition.isStatic) : null;
  const classLine = Math.max(1, lines.findIndex((l) => l.startsWith("class ")) + 1);
  const text = lines[(line ?? classLine) - 1] ?? "";
  const col = definition.member && line ? Math.max(1, text.indexOf(definition.member) + 1) : 1;
  return { line: line ?? classLine, col };
}
