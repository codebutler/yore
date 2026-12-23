// Files that users leave the login screen, which can read nobody's home: in
// folders anybody may write to, as /var/tmp is (tmpfiles.d makes them:
// scripts/native/linux/session/yore-login.conf). There a file counts only when
// it is its owner's, and is never followed to another place.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

/** Throws for one that cannot be read, is not `owner`'s or is longer than
 *  `largest` bytes. */
export function readOwnedFile(path: string, owner: number, largest: number): string {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const about = fstatSync(file);
    if (!about.isFile() || about.uid !== owner) throw new Error("not its owner's");
    if (about.size > largest) throw new Error("too long");
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

/** Puts a whole new file at `path`: whoever reads it sees the old one or this. */
export function replaceFile(path: string, text: string, mode: number): void {
  const next = join(dirname(path), `.${randomUUID()}`);
  try {
    writeFileSync(next, text, { mode, flag: "wx" });
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}
