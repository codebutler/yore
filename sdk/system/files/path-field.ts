// The path field: the toolkit's AddressField over a
// folder tree — a breadcrumb that turns into a type-a-path field with folder
// completion. Filer, the file picker and Archiver share it. The host owns
// history and the folder tree, and its Back/Forward/Up are commands on its
// own toolbar; this module owns path crumbs, validation and completion.
//
// A path is slash-separated from "/". By default the folders are the
// desktop's file system; a host browsing another tree (an archive's
// contents) passes `folders`. This is a public module but not a Wren
// service, like the address field it is built on.

import { stat as vfsStat, list as vfsList } from "../files.ts";
import { AddressField, type AddressCompletion } from "../../gui/address-field.ts";
import { slashCrumbs } from "../../gui/toolkit.ts";

const MAX_COMPLETIONS = 8;

/** A folder the path field may complete to. */
export interface PathFieldFolder {
  /** The folder's whole path, from "/". */
  readonly path: string;
  /** What the completion list shows. */
  readonly label: string;
}

/** The tree a path field browses. */
export interface PathFieldFolders {
  /** Whether `path` names a folder the field may go to. */
  isFolder(path: string): Promise<boolean>;
  /** The folders directly inside `path`. */
  list(path: string): Promise<readonly PathFieldFolder[]>;
}

/** The desktop's file system, the default tree. */
const fileSystemFolders: PathFieldFolders = {
  async isFolder(path) {
    const entry = await vfsStat(path).catch(() => null);
    return !!entry && entry.type === "folder";
  },
  async list(path) {
    const entries = await vfsList(path).catch(() => []);
    return entries
      .filter((entry) => entry.type === "folder")
      .map((entry) => ({
        path: entry.path as string,
        label: (entry.label as string | undefined) || entry.name || "",
      }));
  },
};

export interface PathFieldOptions {
  path?: string;
  /** The tree to browse: the desktop's file system unless given. */
  folders?: PathFieldFolders;
  /** What the root crumb says ("/" unless given — an archive's name). */
  rootLabel?: string;
  onNavigate: (path: string) => void;
}

/** The address field over a folder tree: folder crumbs, folder completions,
 *  and a typed path that is not a folder is refused. */
export class PathField extends AddressField {
  readonly #rootLabel: string;

  constructor({
    path = "/",
    folders = fileSystemFolders,
    rootLabel = "/",
    onNavigate,
  }: PathFieldOptions) {
    super({ label: "Path", typeLabel: "Type a path", browseLabel: "Browse path" });
    this.#rootLabel = rootLabel;
    this.setPath(path);
    let token = 0;
    this.onNavigate(onNavigate);
    this.onInput((text) => {
      const mine = ++token;
      void folderCompletions(folders, text).then((list) => {
        if (mine === token && this.isEditing()) this.completions(list);
      });
    });
    this.onSubmit((text) => {
      const target = text === "/" ? "/" : text.replace(/\/+$/, "") || "/";
      void (async () => {
        const ok = target === "/" || (await folders.isFolder(target).catch(() => false));
        if (!ok) this.edit(text);
        else if (target !== this.getValue()) onNavigate(target);
      })();
    });
  }

  /** Show another folder. */
  setPath(next: string): void {
    const path = next || "/";
    this.value(path).crumbs(slashCrumbs(path, this.#rootLabel));
  }
}

async function folderCompletions(
  folders: PathFieldFolders,
  text: string,
): Promise<AddressCompletion[]> {
  if (!text.startsWith("/")) return [];
  const slash = text.lastIndexOf("/");
  const directory = slash === 0 ? "/" : text.slice(0, slash);
  const prefix = text.slice(slash + 1).toLowerCase();
  const found = await folders.list(directory).catch(() => []);
  const next: AddressCompletion[] = [];
  for (const folder of found) {
    if (prefix && !folder.label.toLowerCase().startsWith(prefix)) continue;
    next.push({ address: folder.path, label: folder.label, icon: "folder" });
    if (next.length >= MAX_COMPLETIONS) break;
  }
  return next.sort((a, b) => a.label.localeCompare(b.label));
}
