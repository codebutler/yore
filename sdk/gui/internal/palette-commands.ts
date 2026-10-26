// Quick-open rows that do something when picked: a palette's rows carry
// what a pick runs, and `runQuickOpenPick` runs the one a pick names (Go to
// Symbol in every Wren editor, sdk/wren/language/editor.ts). The Command
// Palette lists a window's `Command`s itself (widgets/command-palette.ts).

import type { QuickOpenItem, QuickOpenMode } from "./widgets/quick-open.ts";

/** A palette row that does something when picked. */
export interface QuickOpenAction extends QuickOpenItem {
  /** What a pick of the row runs. */
  readonly run: () => void;
}

/** A palette mode whose rows do something when picked. */
export interface QuickOpenActionMode extends QuickOpenMode {
  /** The mode's rows. */
  readonly items: readonly QuickOpenAction[];
}

/** Runs the action a palette pick names (by its row's id), if there is one. */
export function runQuickOpenPick(actions: readonly QuickOpenAction[], id: string): void {
  actions.find((action) => action.id === id)?.run();
}
