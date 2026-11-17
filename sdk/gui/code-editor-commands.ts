// The editing commands every code editor offers, named once: what Collapse
// All or Next Bookmark is called, its glyph, and what it does to a
// `CodeEditor`. Wrench's Code tab and Scribe put them on a toolbar and in a
// right-click menu, each in its own button face; the definitions live here so
// the two cannot drift. Find…, Find Next and Find Previous are window
// commands (`registerFindCommands`). Pure data over the toolkit widget — no
// DOM.

import { computed, root, signal, untrack, type Signal } from "../std/signal.ts";
import { Command } from "./commands.ts";
import type { CodeEditor, Window } from "./toolkit.ts";
import type { Menu } from "./internal/menu-tree.ts";
import { trackFocusOrder, windowCommandSet } from "./internal/window-targets.ts";

export interface CodeEditorCommand {
  readonly icon: string;
  readonly label: string;
  run(this: void): void;
}

/** Collapse All / Expand All over the editor's fold ranges. */
export function foldCommands(editor: CodeEditor): CodeEditorCommand[] {
  return [
    { icon: "minus-box", label: "Collapse All", run: () => void editor.foldAll() },
    { icon: "plus-box", label: "Expand All", run: () => void editor.unfoldAll() },
  ];
}

/** Toggle / Next / Previous / Clear All bookmarks. */
export function bookmarkCommands(editor: CodeEditor): CodeEditorCommand[] {
  return [
    { icon: "bookmark", label: "Toggle Bookmark", run: () => void editor.toggleBookmark() },
    { icon: "chevron-down", label: "Next Bookmark", run: () => void editor.nextBookmark() },
    { icon: "chevron-up", label: "Previous Bookmark", run: () => void editor.previousBookmark() },
    { icon: "close", label: "Clear All Bookmarks", run: () => void editor.clearBookmarks() },
  ];
}

/** A window's find commands and the editors they act on. */
interface WindowFind {
  /** The registered editors, the one that last had the focus first. */
  readonly editors: Signal<readonly CodeEditor[]>;
  readonly commands: readonly Command[];
}

const windowFinds = new WeakMap<Window, WindowFind>();

/**
 * Gives `window` the find commands — Find… (⌘/Ctrl+F), Find Next (F3) and
 * Find Previous (Shift+F3), in group "Edit" — acting on `editor`. A window
 * with several editors gets one set, acting on the editor that last had the
 * focus. Call it while the view is built; a hot rebuild calls it again.
 */
export function registerFindCommands(window: Window, editor: CodeEditor): void {
  const find = windowCommandSet(windowFinds, window, () => {
    const editors = signal<readonly CodeEditor[]>([]);
    const current = (): CodeEditor | undefined => untrack(() => editors.get())[0];
    // They outlive a view's generation (the next one adds them back), so the
    // window owns their bindings.
    const commands = root((dispose) => {
      window.own(dispose);
      const any = computed(() => editors.get().length > 0);
      const command = (id: string, label: string, chord: string, run: (e: CodeEditor) => void) =>
        new Command(id, label)
          .group("Edit")
          .shortcut(chord)
          .bindEnabled(any)
          .onRun(() => {
            const target = current();
            if (target) run(target);
          });
      return [
        command("find.find", "Find…", "mod+f", (e) => void e.openSearch()).icon("search"),
        command("find.next", "Find Next", "F3", (e) => void e.findNext()),
        command("find.previous", "Find Previous", "shift+F3", (e) => void e.findPrevious()),
      ];
    });
    return { editors, commands };
  });
  trackFocusOrder(find.editors, editor, editor);
}

/** The find commands' menu rows (Find…, Find Next, Find Previous), made
 *  fresh; empty when the window has no find commands (`registerFindCommands`). */
export function findMenuItems(window: Window): Menu[] {
  return ["find.find", "find.next", "find.previous"].flatMap((id) => {
    const command = window.command(id);
    return command ? [command.menuItem()] : [];
  });
}
