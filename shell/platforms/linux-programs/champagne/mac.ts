// One program of Mac OS X as a program of the computer's: Champagne in a
// sandbox, with a Mac disk of its own and no network.
//
// The programs are the few of Apple's system that Yore offers, so none is asked
// whether it may see the user's files. It finds a home folder on a disk of the
// Mac's: its own, with the user's folders for documents in it (shelf/home.ts),
// but none that neighbors see, and saves where its own panels say. A document from elsewhere is there alone,
// to read. What it could be made to do with one is held to that. Its Mac disk is
// the program's: nothing here writes into it once it is made (system.ts).
import { basename, join } from "node:path";
import type { SandboxFolder } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import { entryId } from "../../../../sdk/platform/native/linux/programs/program-entries.ts";
import { startApart } from "../shelf/apart.ts";
import { holdAlone } from "../shelf/held.ts";
import { homeInSandbox, inGiven, type GivenFolder } from "../shelf/home.ts";
import type { ShelfItem } from "../shelf/items.ts";
import type { ShelfStart } from "../shelf/shelf.ts";
import { makeMac, type SystemFiles } from "./system.ts";

const APP = "champagne";
const ENGINE = "/usr/lib/yore/champagne/champagne";

/** What the sandbox calls things. */
const SYSTEM = "/system.img";
const DISK = "/disk";
const HOME = "/home-folder";
const ALONE = "/document";

/** The Mac disk of a program. */
export const macFolder = (data: string, id: string) => join(data, "Macs", id);

/** The home folder of a program. */
export const homeFolder = (data: string, id: string) => join(data, "Homes", id);

/** Where a document is on the Mac. `isAlone`: on a disk of its own, which can
 *  only be read; its folder is not given, for what else is in there. */
export function documentOnMac(
  path: string,
  home: string,
  documents: readonly GivenFolder[],
): { readonly at: string; readonly isAlone: boolean } {
  const known = inGiven(path, home, documents);
  return known === null
    ? { at: `/Volumes/Document/${basename(path)}`, isAlone: true }
    : { at: `/Volumes/Home/${known}`, isAlone: false };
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
  /** `documentFolders`. */
  readonly documents: readonly GivenFolder[];
  /** To open, by a path no part of which is a link. */
  readonly document: string | null;
}

export async function macStart(options: MacOptions): Promise<ShelfStart> {
  const { item, names, data, system, home, documents, document } = options;
  const disk = macFolder(data, item.id);
  await makeMac(disk, system.seed);
  const shown = document === null ? null : documentOnMac(document, home, documents);
  const given = await homeInSandbox(homeFolder(data, item.id), HOME, home, documents);
  const folders: SandboxFolder[] = [
    { from: system.image, to: SYSTEM },
    { from: disk, to: DISK, writable: true },
    ...given.folders,
  ];
  if (document !== null && shown?.isAlone)
    folders.push({ from: holdAlone(document), to: `${ALONE}/${basename(document)}` });
  return startApart({
    app: APP,
    item,
    names,
    silent: true,
    sandbox: { folder: "/", folders, covers: given.covers, environment: {} },
    command: [
      ENGINE,
      "--root",
      SYSTEM,
      "--overlay",
      DISK,
      "--volume",
      `Home=${HOME}`,
      ...(shown?.isAlone ? ["--volume", `Document=${ALONE}:ro`] : []),
      "--window",
      "--clipboard",
      "--name",
      item.name,
      "--app-id",
      entryId(APP, item.id),
      item.place,
      ...(shown ? [shown.at] : []),
    ],
  });
}
