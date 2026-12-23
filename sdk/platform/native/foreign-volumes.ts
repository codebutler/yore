// The volumes Yore keeps no versions of files of (see
// linux/foreign-volume.ts), on this system.

import { statSync } from "node:fs";
import { homedir } from "node:os";
import { createForeignVolumes } from "./linux/foreign-volume.ts";

export function foreignVolumes(): (path: string) => boolean {
  const home = homedir();
  if (process.platform === "linux") return createForeignVolumes(home);
  // Nothing cheap says of a Mac's volume whether it is encrypted or can be
  // taken away: only the home's own is not foreign.
  return (path) => {
    const found = statSync(path, { throwIfNoEntry: false });
    return found !== undefined && found.dev !== statSync(home).dev;
  };
}
