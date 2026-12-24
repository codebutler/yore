// Sync's own way to files. The records of the synced folders are closed to
// programs that did not come with Yore, and in a browser, once such a program
// has run, to all work that does not say whose it is (files/internal/
// closed-records.ts). This is the service's.
import type { IsContent } from "../../../platform/real-files.ts";
import * as files from "../../files.ts";
import { sightOf as seenAt } from "../../files/internal/files-binding.ts";
import type { Sight } from "../../files/internal/sight.ts";
import { byDesktop } from "../../program/internal/calling.ts";

export const list = byDesktop(files.list);
export const mkdir = byDesktop(files.mkdir);
export const moveToTrash = byDesktop(files.moveToTrash);
export const openWrite = byDesktop(files.openWrite);
export const readBlob = byDesktop(files.readBlob);
export const remove = byDesktop(files.remove);
export const rename = byDesktop(files.rename);
export const stat = byDesktop(files.stat);
export const write = byDesktop(files.write);

/** What is at `path`, to change it only while it is still that (`isOld`: see
 *  files-binding.ts). */
export const sightOf = byDesktop(async (path: string, isOld?: IsContent) =>
  sightByDesktop(await seenAt(path, isOld)),
);

const sightByDesktop = (sight: Sight): Sight => ({
  item: sight.item,
  hasFolder: sight.hasFolder,
  isAt: byDesktop(sight.isAt),
  write: byDesktop(sight.write),
  mkdir: byDesktop(sight.mkdir),
  moveToTrash: byDesktop(sight.moveToTrash),
  rename: byDesktop(async (name: string) => {
    const { left, there } = await sight.rename(name);
    return { left: sightByDesktop(left), there: sightByDesktop(there) };
  }),
});
