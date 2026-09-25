// A class's declaration in a window of its own — Go to Definition's
// destination for editors without tabs (Scribe, Slide's button scripts).
// Wrench shows the same view (./declaration-view.ts) in a tab. One window
// per (app, class): a second Go to Definition into the same class raises it
// and moves the caret. Go to Definition inside it opens further declarations
// the same way; a source place goes back to the app (`goTo`).

import type { Window } from "../../../sdk/gui/toolkit.ts";
import { mountToolkitWindow, onWindowClose } from "../../../sdk/system/windows/toolkit-app.ts";
import { showWindowGroup } from "../../../sdk/system/windows.ts";
import {
  buildDeclarationView,
  declarationCaret,
  type DeclarationView,
} from "./declaration-view.ts";
import { declarationClass, type WrenLanguageService } from "./service.ts";
import type { Definition, HelpRef, Position } from "./types.ts";

export interface DeclarationWindowOpts {
  /** The app the window belongs to (its taskbar group). */
  readonly app: string;
  readonly service: WrenLanguageService;
  /** A place in the app's own source (a Go to Definition from inside a
   *  declaration that lands in the user's code). */
  readonly goTo: (definition: Extract<Definition, { kind: "source" }>) => void;
  readonly openHelp: (help: HelpRef) => void;
}

// Live declaration windows, by app and class: a cross-app window registry
// (the windows themselves outlive no app — each closes with its entry).
const open = new Map<string, { win: Window; view: DeclarationView }>();

/** Show `className`'s declaration at `at` (default: the class line) in its
 *  window, mounting it the first time. False when the class has none. */
export async function showDeclaration(
  className: string,
  at: Position | null,
  opts: DeclarationWindowOpts,
): Promise<boolean> {
  const decl = opts.service.declaration(className);
  if (!decl) return false;
  const key = `${opts.app}:${className}`;
  let entry = open.get(key);
  if (!entry) {
    const { win, value } = await mountToolkitWindow(
      {
        app: opts.app,
        title: `decl:${className}`,
        label: `${className} (declaration)`,
        instanceKey: `decl:${className}`,
        minimized: true,
        width: 620,
        height: 460,
      },
      (declWindow) => {
        const view = buildDeclarationView(decl, {
          language: opts.service,
          window: declWindow,
          goTo: (definition) => void goToDefinition(definition, opts),
          openHelp: opts.openHelp,
        });
        declWindow.flexCol().fill().child(view.pane);
        return view;
      },
    );
    if (!value) return false;
    entry = { win, view: value };
    open.set(key, entry);
    onWindowClose(win, () => open.delete(key));
  }
  showWindowGroup(entry.win);
  entry.view.reveal(at ?? declarationCaret(decl, {}));
  return true;
}

/** Go to a definition from a Wren editor without tabs: a declaration opens
 *  in its window, a source place goes to `opts.goTo`. A provider-defined
 *  place has no generic home; false says it went nowhere. */
export async function goToDefinition(
  definition: Definition,
  opts: DeclarationWindowOpts,
): Promise<boolean> {
  switch (definition.kind) {
    case "declaration": {
      const decl = opts.service.declaration(definition.className);
      return decl
        ? showDeclaration(definition.className, declarationCaret(decl, definition), opts)
        : false;
    }
    case "source": {
      const declared = declarationClass(definition.unit);
      if (declared) return showDeclaration(declared, definition, opts);
      opts.goTo(definition);
      return true;
    }
    case "provider":
      return false;
  }
}
