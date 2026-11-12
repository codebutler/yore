// The path field: the address field (`sdk/gui/address-field.ts`) over a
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
import {
  AddressField,
  type AddressCompletion,
  type AddressCrumb,
} from "../../gui/address-field.ts";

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

function splitPath(path: string): string[] {
  if (!path || path === "/") return [];
  return path.replace(/^\/+/, "").split("/").filter(Boolean);
}

/** A path's crumbs: the root, then each folder down to the last. */
export function pathCrumbs(path: string, rootLabel = "/"): AddressCrumb[] {
  const segments = splitPath(path);
  const crumbs: AddressCrumb[] = [{ label: rootLabel, address: "/" }];
  let accumulated = "";
  segments.forEach((segment, index) => {
    accumulated = `${accumulated}/${segment}`;
    // "/" is itself the separator after the root; a named root is not.
    crumbs.push({ label: segment, address: accumulated, joined: index === 0 && rootLabel === "/" });
  });
  return crumbs;
}

export interface PathFieldOptions {
  path?: string;
  /** The tree to browse: the desktop's file system unless given. */
  folders?: PathFieldFolders;
  /** What the root crumb says ("/" unless given — an archive's name). */
  rootLabel?: string;
  onNavigate: (path: string) => void;
}

export class PathField extends AddressField {
  constructor({
    path = "/",
    folders = fileSystemFolders,
    rootLabel = "/",
    onNavigate,
  }: PathFieldOptions) {
    let current = path || "/";
    super({
      value: current,
      label: "Path",
      typeLabel: "Type a path",
      browseLabel: "Browse path",
      crumbs: (value) => pathCrumbs(value, rootLabel),
      onNavigate,
      async accept(text) {
        const target = text === "/" ? "/" : text.replace(/\/+$/, "") || "/";
        if (target !== "/" && !(await folders.isFolder(target).catch(() => false))) return false;
        if (target !== current) onNavigate(target);
        return true;
      },
      complete: (text) => folderCompletions(folders, text),
    });
    this.#track = (next) => (current = next);
  }

  #track: (path: string) => void;

  /** Show another folder. */
  setPath(next: string): void {
    this.#track(next || "/");
    this.setValue(next || "/");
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
