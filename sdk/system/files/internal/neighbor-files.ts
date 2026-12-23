// Which files are on a neighbor's computer: reading one sends it over YoreNet,
// so a folder's icons are drawn without.

import { listMounts } from "../../files.ts";
import { realPathOf } from "./files-binding.ts";

/** Whether the file at `path` is a neighbor's, or a link on the way leads to
 *  one. */
export async function onNeighbor(path: string): Promise<boolean> {
  const shared = listMounts().filter((mount) => mount.backend === "neighbors");
  const inShared = (at: string) =>
    shared.some((mount) => at === mount.path || at.startsWith(`${mount.path}/`));
  // By name first: following a neighbor's path would ask the neighbor.
  if (!shared.length || inShared(path)) return shared.length > 0;
  const real = await realPathOf(path);
  return real !== null && inShared(real);
}
