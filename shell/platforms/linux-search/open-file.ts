// Opens a file of the user's to be read, or says no: this is where it is decided
// what is never read. What parses it (reader.ts) can open none itself.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { keepsSecrets } from "../../../sdk/system/files/internal/kept-paths.ts";
import { fileKind, MOST_DOCUMENT, MOST_PLAIN } from "./words-of.ts";

/** Whether the open `file` is the one at `path`, in the user's folder `home`: a
 *  folder above it may be a link by now, to where nothing is to be read. */
function isAt(file: number, path: string, home: string): boolean {
  let is: string;
  try {
    is = readlinkSync(`/proc/self/fd/${String(file)}`);
  } catch {
    // (No Linux.)
    is = realpathSync(path);
  }
  return path.startsWith(`${home}/`) && is === realpathSync(home) + path.slice(home.length);
}

export interface OpenFile {
  /** Its descriptor, for the caller to close. */
  readonly file: number;
  /** How much of it is read, in bytes. */
  readonly most: number;
}

/** The file at `path`; null for one that is not to be read. It is not waited for
 *  (a pipe), and not another one than was seen (a link). */
export function openToRead(path: string, home: string): OpenFile | null {
  const kind = fileKind(path);
  if (kind === "none" || keepsSecrets(path, home)) return null;
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    // Gone, or not ours to read.
    return null;
  }
  try {
    const about = fstatSync(file);
    if (
      isAt(file, path, home) &&
      about.dev === statSync(home).dev &&
      about.isFile() &&
      (kind === "plain" || about.size <= MOST_DOCUMENT)
    )
      return { file, most: Math.min(about.size, kind === "plain" ? MOST_PLAIN : MOST_DOCUMENT) };
  } catch {
    // (Gone meanwhile.)
  }
  closeSync(file);
  return null;
}
