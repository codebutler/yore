// The programs and libraries in a folder, by what is in them: what the user is
// asked about before a program starts.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readdir, readlink, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

/** A program or library file. */
export interface WindowsCode {
  /** Where it is beside the program; "" is the program itself. */
  readonly path: string;
  /** The SHA-256 of what is in it. */
  readonly digest: string;
}

async function isCode(path: string): Promise<boolean> {
  const file = await open(path).catch(() => null);
  if (!file) return false;
  try {
    const start = new Uint8Array(2);
    await file.read(start, 0, 2, 0);
    return start[0] === 0x4d && start[1] === 0x5a; // "MZ"
  } finally {
    await file.close();
  }
}

/** Read piece by piece: an installer may be larger than the memory. */
async function digestOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const piece of createReadStream(path)) hash.update(piece as Uint8Array);
  return hash.digest("hex");
}

/** The file at `path` first, whatever it is, then all code beside it; with
 *  `deep`, in the folders there too. */
export async function codeFiles(path: string, deep: boolean): Promise<WindowsCode[]> {
  const top = dirname(path);
  const found: WindowsCode[] = [{ path: "", digest: await digestOf(path) }];
  const walk = async (within: string): Promise<void> => {
    const entries = await readdir(join(top, within), { withFileTypes: true });
    for (const entry of entries) {
      const place = within ? `${within}/${entry.name}` : entry.name;
      const full = join(top, place);
      if (!within && entry.name === basename(path)) continue;
      let isFolder = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        const there = await stat(full).catch(() => null);
        if (!there) continue;
        if (there.isDirectory() && deep) {
          // Not followed, it may lead anywhere; but that it does is part of it.
          const to = createHash("sha256")
            .update(await readlink(full))
            .digest("hex");
          found.push({ path: `${place}/`, digest: to });
        }
        if (!there.isFile()) continue;
        isFolder = false;
      }
      if (isFolder) {
        if (deep) await walk(place);
      } else if ((entry.isFile() || entry.isSymbolicLink()) && (await isCode(full)))
        found.push({ path: place, digest: await digestOf(full) });
    }
  };
  await walk("");
  return found;
}
