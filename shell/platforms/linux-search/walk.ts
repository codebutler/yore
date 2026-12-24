// The files whose words are kept: those of the user's own folder that a person
// would look for. Never what programs keep there (hidden folders, the Library),
// what is deleted, where keys and passwords are kept, or another disk or
// computer that is shown in it.
import { lstatSync } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { keepsSecrets } from "../../../sdk/system/files/internal/kept-paths.ts";
import { fileKind } from "./words-of.ts";

/** Folders that tools fill, whatever they are in. */
const FILLED = new Set(["node_modules", "__pycache__", "bower_components", "venv"]);
/** In a folder that can be made again (https://bford.info/cachedir/). */
const CACHE = "CACHEDIR.TAG";

export interface SeenFile {
  readonly path: string;
  /** In milliseconds. */
  readonly modified: number;
  /** When anything about it was another, also who may read it. */
  readonly changed: number;
  readonly size: number;
}

const seenAt = (path: string) => {
  try {
    return lstatSync(path);
  } catch {
    // Gone by now.
    return null;
  }
};

/** `without`: folders that are not looked into. */
export async function* walkFiles(
  home: string,
  without: readonly string[],
): AsyncGenerator<SeenFile> {
  // (The folder itself may be a link: `/home` is one on some systems.)
  const { dev } = await stat(home);
  const folders = [home];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
    if (folder !== home && entries.some(({ name }) => name === CACHE)) continue;
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const path = join(folder, entry.name);
      // (A link is neither.)
      const isFolder = entry.isDirectory();
      if (isFolder ? FILLED.has(entry.name) || without.includes(path) : !entry.isFile()) continue;
      if (!isFolder && fileKind(entry.name) === "none") continue;
      if (keepsSecrets(path, home)) continue;
      // A path with half a character in it cannot be written down.
      if (path.includes("\ufffd")) continue;
      // (A folder may be somebody's mount who does not answer: that holds up
      // only this walk. A thread for each file would take most of its time.)
      const about = isFolder ? await lstat(path).catch(() => null) : seenAt(path);
      if (about?.dev !== dev) continue;
      if (isFolder) folders.push(path);
      else if (about.isFile() && about.size > 0)
        yield {
          path,
          modified: Math.trunc(about.mtimeMs),
          changed: Math.trunc(about.ctimeMs),
          size: about.size,
        };
    }
  }
}
