// FolderList — the folders from the root down to the open one, then the
// folders inside it, indented, for the user to open. It reads folders
// through the FileSource seam; double-clicking a row opens that folder.

import { signal } from "../../../std/signal.ts";
import { dirRows, normalizePath, type DirRow } from "../file-rows.ts";
import { listFolder } from "../file-source.ts";
import { Icon } from "./icon.ts";
import { SelectList, type SelectListItem } from "./select-list.ts";
import { Widget, foregroundColor } from "./widget.ts";

/**
 * The folders from the root down to the open folder, then the folders inside
 * it, indented, for the user to open: double-clicking a row opens that
 * folder, and `onChange` reports it. Pair it with a FileList by setting the
 * list's `folder` from `onChange`.
 *
 * @example
 * ```wren
 * import "gui/toolkit" for FolderList, FileList
 * var files = FileList.new("/Home")
 * var folders = FolderList.new("/Home").onChange {|e| files.folder = e.folder }
 * System.print(folders.folder) //> /Home
 * ```
 *
 * @wren-control icon=wrench-dirlist size=160x120 min=30x30 event=Change
 * @wren-category Lists
 */
export class FolderList extends Widget {
  #list = new SelectList<number>()
    .empty("")
    .grow()
    .minH(0)
    .scrollY()
    .size("inherit")
    .boxBorder()
    .border(foregroundColor(0.35));
  #rows = signal<readonly SelectListItem<number>[]>([]);
  #folder: string;
  #listed: readonly DirRow[] = [];
  #generation = 0;
  #change: ((folder: string) => void)[] = [];

  /** Makes a list that opens that folder. */
  constructor(folder = "/Home") {
    super("box");
    this.#folder = normalizePath(folder);
    this.flexCol().size(16).append(this.#list);
    this.#list
      .bindRows(this.#rows)
      .onChange((index) => this.#list.value(index))
      .onItemDoubleClick((index) => {
        const row = this.#listed[index];
        if (!row || row.path === this.#folder) return;
        this.folder(row.path);
        for (const fn of this.#change) fn(this.#folder);
      });
    this.#read();
  }

  /**
   * Opens that folder: its ancestors and the folders inside it are listed.
   *
   * @wren-design row=path
   */
  folder(path: string): this {
    const next = normalizePath(path);
    if (next === this.#folder) return this;
    this.#folder = next;
    this.#read();
    return this;
  }

  /** The open folder. */
  getFolder(): string {
    return this.#folder;
  }

  /** Gives the list the keyboard focus. */
  override focus(preventScroll = false): this {
    this.#list.focus(preventScroll);
    return this;
  }

  /** Reads the open folder again (folders added or removed since show up). */
  reload(): this {
    this.#read();
    return this;
  }

  /**
   * The user opened a folder (double-clicked its row): the open folder now.
   *
   * @wren-design
   */
  onChange(handler: (folder: string) => void): this {
    this.#change.push(handler);
    return this;
  }

  #read(): void {
    const at = ++this.#generation;
    const folder = this.#folder;
    void listFolder(folder).then((entries) => {
      if (at !== this.#generation || this.lifecycle === "disposed") return;
      this.#listed = dirRows(folder, entries);
      this.#rows.set(
        this.#listed.map((row, index) => ({
          id: index,
          label: row.label,
          leading: new Icon("folder").mL(row.depth * 10),
        })),
      );
      const open = this.#listed.findIndex((row) => row.current);
      this.#list.value(open >= 0 ? open : null);
    });
  }
}
