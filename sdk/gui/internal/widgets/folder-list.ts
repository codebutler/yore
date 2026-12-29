// FolderList — the folders from the root down to the open one, then the
// folders inside it, indented, for the user to open. It reads folders
// through the files of the host it is shown in (its environment's host
// services); double-clicking a row opens that folder.

import { signal } from "../../../std/signal.ts";
import { dirRows, folderSpec, resolveFolder, type DirRow } from "../file-rows.ts";
import type { FileHost } from "../host-services.ts";
import { keepOrigin, type WorkOrigin } from "../../../platform/work-origin.ts";
import { Icon } from "./icon.ts";
import { type ListViewItem, ListView } from "./list-view.ts";
import { Widget, foregroundColor } from "./widget.ts";
import { itemAt } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";

/**
 * The folders from the root down to the open folder, then the folders inside
 * it, indented, for the user to open: double-clicking a row opens that
 * folder, and `onChange` reports it. Pair it with a FileList by setting the
 * list's `folder` from `onChange`.
 *
 * @example
 * ```wren
 * import "gui/lists" for FolderList, FileList
 * import "system/files" for Files
 * var files = FileList.new(Files.folder("home"))
 * var folders = FolderList.new(Files.folder("home")).onChange {|e| files.folder = e.folder }
 * System.print(folders.folder) //> /Home
 * ```
 *
 * @wren-control icon=wrench-dirlist size=160x120 min=30x30 event=Change order=140
 * @wren-category Lists
 */
export class FolderList extends Widget {
  #list = new ListView<number>()
    .empty("")
    .grow()
    .minH(0)
    .scrollY()
    .size("inherit")
    .boxBorder()
    .border(foregroundColor(0.35));
  #rows = signal<readonly ListViewItem<number>[]>([]);
  #folder: string;
  #listed: readonly DirRow[] = [];
  #generation = 0;
  /** Who has the folder read: for them, whoever shows the list. */
  #asked: WorkOrigin = keepOrigin();
  #hooked = false;
  readonly #change = new Listeners<(folder: string) => void>();

  /** Makes a list that opens that folder (a path, or a named folder such as "home", the default). */
  constructor(folder = "home") {
    super("box");
    this.#folder = folderSpec(folder);
    this.flexCol().size(16).append(this.#list);
    this.#list
      .bindRows(this.#rows)
      .onChange((index) => this.#list.value(index))
      .onItemDoubleClick((index) => {
        if (typeof index !== "number") return;
        const row = itemAt(this.#listed, index);
        if (!row || row.path === this.getFolder()) return;
        this.folder(row.path);
        for (const fn of this.#change.values()) fn(this.#folder);
      });
    this.#read();
  }

  /**
   * Opens that folder: its ancestors and the folders inside it are listed.
   *
   * @wren-design row=path
   */
  folder(path: string): this {
    const next = folderSpec(path);
    if (next === this.#folder) return this;
    this.#folder = next;
    this.#read();
    return this;
  }

  /** The open folder: its path, or a named folder's name while the list is on no host that knows where it is. */
  getFolder(): string {
    return resolveFolder(this.hostServices?.files, this.#folder) ?? this.#folder;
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
    this.#change.add(handler);
    return this;
  }

  /** Reads the open folder: now when it is on a host, else when it joins
   *  one. A host with no files lists nothing. */
  #read(): void {
    const at = ++this.#generation;
    this.#asked = keepOrigin();
    const services = this.hostServices;
    if (services) this.#readWith(services.files, at);
    else if (!this.#hooked) {
      this.#hooked = true;
      this.whenHostServices((joined) => {
        this.#hooked = false;
        this.#readWith(joined.files, this.#generation);
      });
    }
  }

  #readWith(files: FileHost | undefined, at: number): void {
    const folder = resolveFolder(files, this.#folder);
    const listed =
      files && folder !== null
        ? this.#asked(() => files.listFolder(folder)).catch(() => [])
        : Promise.resolve([]);
    void listed.then((entries) => {
      if (at !== this.#generation || this.lifecycle === "disposed") return;
      this.#listed = folder === null ? [] : dirRows(folder, entries);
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
