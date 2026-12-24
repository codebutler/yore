// The shared folders that the user lets the machines on the Yore LAN change, for the
// servers that machines come in by (machine-changes.ts).
import { keepFiles } from "../../emulated/keep.ts";
import * as files from "../../files.ts";
import type { FileRecord } from "../../files.ts";
import { changeablePathsProp, sharedPathsProp, silentPathsProp } from "../identity.ts";
import { isWithin, mayChangeIn, type ChangeableFolders } from "./machine-changes.ts";

/** `path` from the home folder, as the lists have it; null outside it. */
function fromHome(path: string): string | null {
  const home = files.folder("home");
  return isWithin(path, home) ? path.slice(home.length) || "/" : null;
}

/** (One that can't be reached now is a shared folder all the same.) */
const shared = () => [...sharedPathsProp.get(), ...silentPathsProp.get()];

export const changeableFolders: ChangeableFolders = {
  mayChange(path) {
    const at = fromHome(path);
    return at !== null && mayChangeIn(at, shared(), changeablePathsProp.get());
  },
  holdsShare(path) {
    const at = fromHome(path);
    return at === null || shared().some((folder) => isWithin(folder, at));
  },
  files: {
    stat: files.stat,
    list: files.list,
    readBlob: files.readBlob,
    write: (path, record) => files.write(path, record as FileRecord),
    mkdir: (path) => files.mkdir(path),
    remove: (path) => files.remove(path),
    move: (from, to, opts) => files.move(from, to, opts),
    patch: (path, fields) => files.patch(path, fields as FileRecord),
  },
  keep: keepFiles,
};
