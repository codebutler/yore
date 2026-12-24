// A test fixture: symbolic links that cannot be followed.
import { chmod, mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";

/** Puts links into `folder` that cannot be followed: to nothing, round to
 *  itself, into a folder that is closed to the user. That one is made in
 *  `beside`; `open` opens it again. */
export async function brokenLinks(folder: string, beside: string) {
  const closed = join(beside, "closed");
  await mkdir(closed);
  await symlink("not there", join(folder, "nowhere"));
  await symlink("round", join(folder, "round"));
  await symlink(join(closed, "key"), join(folder, "shut.txt"));
  await chmod(closed, 0o000);
  return {
    names: ["nowhere", "round", "shut.txt"],
    open: () => chmod(closed, 0o700),
  };
}
