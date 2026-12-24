// Where a folder that is to be shared really is, asked of its disk: it may be a
// link, and one that is changed later leads elsewhere.
import { YoreError } from "../../../std/errors.ts";
import { folder } from "../../files.ts";
import { checkMayGive, isFileInside, realPathOf } from "../../files/internal/files-binding.ts";
import { forDesktop } from "../../program/internal/calling.ts";
import { isHiddenBelow } from "./reserved.ts";

/** `given`: it may be shared. `hidden`: it is a hidden folder, or in one,
 *  whatever it is called. `refused`: it is Yore's own. */
export type Lead = "given" | "hidden" | "refused";

/** Where the folder `path`, a full path, leads now; null when nobody can say:
 *  its disk fails, or nothing is there. Never fails. */
export async function whereItLeads(path: string): Promise<Lead | null> {
  try {
    return await forDesktop(async () => {
      try {
        await checkMayGive(path);
      } catch (error) {
        if (error instanceof YoreError && error.code === "EACCES") return "refused";
        throw error;
      }
      const [real, home] = await Promise.all([realPathOf(path), realPathOf(folder("home"))]);
      if (real === null || home === null) return null;
      return isHiddenBelow(real, home) ? "hidden" : "given";
    });
  } catch {
    return null;
  }
}

export type MayServe = (root: string, path?: string) => Promise<boolean>;

/** Whether the shared folder `root`, or what is at `path` in it, may be served
 *  now: only on a clear answer. A link in it that leads out of it shares nothing.
 *  To be asked for each request, for a link may have changed since. */
export const mayServe: MayServe = async (root, path = root) =>
  (await whereItLeads(root)) === "given" && (path === root || (await isFileInside(path, root)));
