// One program of Mac OS X as a program of the computer's: Champagne in a
// sandbox, with a Mac disk of its own and no network.
//
// The programs are the few of Apple's system that Yore offers, so none is asked
// whether it may see the user's files: it finds the home folder on a disk of
// the Mac's, without what is hidden there or Yore keeps there, and saves where
// its own panels say. What it could be made to do with a document is held to
// that. Its Mac disk is the program's: nothing here writes into it once it is
// made (system.ts).
import { basename, dirname, join } from "node:path";
import type { SandboxFolder } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { entryId } from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { coveredPlaces, inHome } from "../executor/mac.ts";
import { startApart } from "../shelf/apart.ts";
import { holdFolder } from "../shelf/held.ts";
import type { ShelfItem } from "../shelf/items.ts";
import type { ShelfStart } from "../shelf/shelf.ts";
import { makeMac, type SystemFiles } from "./system.ts";

const APP = "champagne";
const ENGINE = "/usr/lib/yore/champagne/champagne";

/** What the sandbox calls things. */
const SYSTEM = "/system.img";
const DISK = "/disk";
const HOME = "/home-folder";
const FOLDER = "/document-folder";

/** The Mac disk of a program. */
export const macFolder = (data: string, id: string) => join(data, "Macs", id);

/** Where a document is on the Mac, and the disk its folder has to be given as. */
export function documentOnMac(
  path: string,
  home: string,
  hidden: readonly string[],
): { readonly at: string; readonly disk: string | null } {
  const known = inHome(path, home, hidden);
  if (known !== null) return { at: `/Volumes/${known}`, disk: null };
  // The engine takes the name up to the first "=".
  const name = basename(dirname(path)).replaceAll(/[=:]/g, "-");
  const disk = !name || name.startsWith(".") || name === "Home" ? "Documents" : name;
  return { at: `/Volumes/${disk}/${basename(path)}`, disk };
}

export interface MacOptions {
  /** Its `place` is the program's in the Mac's system. */
  readonly item: ShelfItem;
  /** What its windows are known by (`ShelfOptions.start`). */
  readonly names: Readonly<Record<string, string>>;
  /** The app's own folder: no link leads to it. */
  readonly data: string;
  readonly system: SystemFiles;
  readonly home: string;
  /** `privatePlaces`. */
  readonly hidden: readonly string[];
  /** To open, by a path no part of which is a link. */
  readonly document: string | null;
}

export async function macStart(options: MacOptions): Promise<ShelfStart> {
  const { item, names, data, system, home, hidden, document } = options;
  const disk = macFolder(data, item.id);
  await makeMac(disk, system.seed);
  const shown = document === null ? null : documentOnMac(document, home, hidden);
  const covers = (await coveredPlaces(hidden)).flatMap(({ path, isFolder }) => {
    const there = inHome(path, home, []);
    return there === null ? [] : [{ at: HOME + there.slice("Home".length), isFolder }];
  });
  const folders: SandboxFolder[] = [
    { from: system.image, to: SYSTEM },
    { from: disk, to: DISK, writable: true },
    { from: home, to: HOME, writable: true },
  ];
  if (document !== null && shown?.disk)
    // Another program may write where this folder is.
    folders.push({ from: holdFolder(dirname(document)), to: FOLDER, writable: true });
  return startApart({
    app: APP,
    item,
    names,
    silent: true,
    sandbox: { folder: "/", folders, covers, environment: {} },
    command: [
      ENGINE,
      "--root",
      SYSTEM,
      "--overlay",
      DISK,
      "--volume",
      `Home=${HOME}`,
      ...(shown?.disk ? ["--volume", `${shown.disk}=${FOLDER}`] : []),
      "--window",
      "--name",
      item.name,
      "--app-id",
      entryId(APP, item.id),
      item.place,
      ...(shown ? [shown.at] : []),
    ],
  });
}
