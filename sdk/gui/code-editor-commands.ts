// The editing commands every code editor offers, named once: what Collapse
// All or Next Bookmark is called, its glyph, and what it does to a
// `CodeEditor`. Wrench's Code tab and Scribe put them on a toolbar and in a
// right-click menu, each in its own button face; the definitions live here so
// the two cannot drift. Pure data over the toolkit widget — no DOM.

import type { CodeEditor } from "./toolkit.ts";
import { Menu } from "./internal/menu-tree.ts";

export interface CodeEditorCommand {
  readonly icon: string;
  readonly label: string;
  run(): void;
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

/** Find… / Find Next / Find Previous items for a titlebar menu, made
 *  fresh. The editor binds the same keys itself while it has focus. */
export function findMenuItems(editor: () => CodeEditor | undefined): Menu[] {
  return [
    new Menu("Find…")
      .icon("search")
      .shortcutHint("Ctrl+F")
      .onClick(() => void editor()?.openSearch()),
    new Menu("Find Next").shortcutHint("F3").onClick(() => void editor()?.findNext()),
    new Menu("Find Previous").shortcutHint("Shift+F3").onClick(() => void editor()?.findPrevious()),
  ];
}
