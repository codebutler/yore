// FileList — the files in a folder that match a pattern, as a list the user
// picks from. It reads the folder through the files of the host it is shown
// in (its environment's host services), once it is on one and again on
// `reload()`; the selection is the list's own and follows the user.

import { signal } from "../../../std/signal.ts";
import { fileRows, folderSpec, resolveFolder } from "../file-rows.ts";
import type { FileHost } from "../host-services.ts";
import { keepOrigin, type WorkOrigin } from "../../../platform/work-origin.ts";
import { type ListViewItem, ListView } from "./list-view.ts";
import { Widget, foregroundColor } from "./widget.ts";
import { itemAt } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";

/**
 * The files in a folder that match a pattern (`*.txt;*.md`; empty or `*.*`
 * lists them all), sorted by name, for the user to pick from. `value` is the
 * picked file's name.
 *
 * @example
 * ```wren
 * import "gui/lists" for FileList
 * import "system/files" for Files
 * var files = FileList.new(Files.folder("documents"), "*.txt")
 * files.onChange {|e| System.print("picked %(e.value)") }
 * System.print(files.pattern) //> *.txt
 * ```
 *
 * @wren-control icon=wrench-filelist size=160x120 min=30x30 event=Change order=150
 * @wren-category Lists
 */
export class FileList extends Widget {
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
  #pattern: string;
  #files: readonly string[] = [];
  #value: string | null = null;
  #generation = 0;
  /** Who has the folder read: for them, whoever shows the list. */
  #asked: WorkOrigin = keepOrigin();
  #loaded = false;
  #hooked = false;
  readonly #change = new Listeners<(value: string | null) => void>();
  readonly #doubleClick = new Listeners<(value: string) => void>();
  readonly #load = new Listeners<(files: string[]) => void>();

  /** Makes a list of the files in a folder (a path, or a named folder such as "documents", the default) that match a pattern. */
  constructor(folder = "documents", pattern = "*.*") {
    super("box");
    this.#folder = folderSpec(folder);
    this.#pattern = pattern;
    this.flexCol().size(16).append(this.#list);
    this.#list
      .bindRows(this.#rows)
      .onChange((index) => {
        if (typeof index !== "number") return;
        this.#show(this.#files[index] ?? null);
        for (const fn of this.#change.values()) fn(this.#value);
      })
      .onItemDoubleClick((index) => {
        if (typeof index !== "number") return;
        const name = itemAt(this.#files, index);
        if (name !== undefined) for (const fn of this.#doubleClick.values()) fn(name);
      });
    this.reload();
  }

  /**
   * Lists the files in that folder.
   *
   * @wren-design row=path
   */
  folder(path: string): this {
    const next = folderSpec(path);
    if (next === this.#folder) return this;
    this.#folder = next;
    return this.reload();
  }

  /** The folder whose files are listed: its path, or a named folder's name while the list is on no host that knows where it is. */
  getFolder(): string {
    return resolveFolder(this.hostServices?.files, this.#folder) ?? this.#folder;
  }

  /**
   * Lists only the files that match (`*.txt;*.md`; `*.*` lists all).
   *
   * @wren-design
   */
  pattern(value: string): this {
    if (value === this.#pattern) return this;
    this.#pattern = value;
    return this.reload();
  }

  /** Which files are listed. */
  getPattern(): string {
    return this.#pattern;
  }

  /** The names of the files listed, in order. */
  getFiles(): string[] {
    return [...this.#files];
  }

  /** Selects the file with that name (null: none; a name not listed selects none). */
  value(name: string | null): this {
    return this.#show(name);
  }

  /** The selected file's name, or null. */
  getValue(): string | null {
    return this.#value;
  }

  /** Gives the list the keyboard focus. */
  override focus(preventScroll = false): this {
    this.#list.focus(preventScroll);
    return this;
  }

  /** Reads the folder again (files added or removed since show up). A list
   *  not on a host yet reads it when it joins one; a host with no files
   *  lists nothing. */
  reload(): this {
    const at = ++this.#generation;
    this.#asked = keepOrigin();
    const services = this.hostServices;
    if (services) this.#read(services.files, at);
    else if (!this.#hooked) {
      this.#hooked = true;
      this.whenHostServices((joined) => {
        this.#hooked = false;
        this.#read(joined.files, this.#generation);
      });
    }
    return this;
  }

  #read(files: FileHost | undefined, at: number): void {
    const folder = resolveFolder(files, this.#folder);
    const pattern = this.#pattern;
    const listed =
      files && folder !== null
        ? this.#asked(() => files.listFolder(folder)).catch(() => [])
        : Promise.resolve([]);
    void listed.then((entries) => {
      if (at !== this.#generation || this.lifecycle === "disposed") return;
      this.#files = fileRows(entries, pattern);
      this.#loaded = true;
      this.#rows.set(this.#files.map((name, index) => ({ id: index, label: name })));
      this.#show(this.#value);
      for (const fn of this.#load.values()) fn([...this.#files]);
    });
  }

  /**
   * The user picked a file: its name (null when the pick cleared it).
   *
   * @wren-design
   */
  onChange(handler: (value: string | null) => void): this {
    this.#change.add(handler);
    return this;
  }

  /**
   * The user double-clicked a file: its name.
   *
   * @wren-design
   */
  onItemDoubleClick(handler: (value: string) => void): this {
    this.#doubleClick.add(handler);
    return this;
  }

  /** The folder was read: the names of the files now listed. */
  onLoad(handler: (files: string[]) => void): this {
    this.#load.add(handler);
    return this;
  }

  #show(name: string | null): this {
    // A name asked for before the folder is first read waits for it; after
    // that, a name that is not listed selects none.
    const index = name === null ? -1 : this.#files.indexOf(name);
    this.#value = !this.#loaded || index >= 0 ? name : null;
    this.#list.value(index >= 0 ? index : null);
    return this;
  }
}
