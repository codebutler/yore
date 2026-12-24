// What a DOS game is on the disk: a folder, which becomes its C:, and the
// program in it that is started.
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { contentDigest, programPlace } from "../../../../sdk/system/emulated.ts";
import { copyFolder, copyInto } from "../shelf/copy.ts";
import { filledFolder } from "../shelf/folders.ts";
import { dosName } from "./configuration.ts";

const PROGRAM = /\.(?:exe|com|bat)$/i;
/** Those that set a game up, or draw for another: never what is meant. */
const HELPER =
  /^(?:setup|install|sound|config|uninst\w*|readme|help|dos4gw|cwsdpmi|uvconfig|univbe)\./i;
/** Folders deeper than this hold no program that is looked for. */
const DEPTH = 3;

export const isDosProgram = (path: string) => PROGRAM.test(path);

/** The programs in `folder`, each by its path in it, the likeliest first: the
 *  one that is called as the folder, those that set nothing up, the highest. */
export async function programsIn(folder: string): Promise<string[]> {
  const found: string[] = [];
  const look = async (at: string, depth: number) => {
    for (const item of await readdir(join(folder, at), { withFileTypes: true })) {
      const path = join(at, item.name);
      if (item.isDirectory() && depth < DEPTH) await look(path, depth + 1);
      else if (item.isFile() && PROGRAM.test(item.name)) found.push(path);
    }
  };
  await look("", 0);
  const letters = (name: string) => name.toLowerCase().replace(/\.[^.]*$|[^a-z0-9]/g, "");
  const title = letters(`${basename(folder)}.`);
  const rank = (path: string) => {
    const name = letters(basename(path));
    return [
      HELPER.test(basename(path)) ? 1 : 0,
      name && title.startsWith(name.slice(0, 4)) ? 0 : 1,
      path.split(sep).length,
      /\.bat$/i.test(path) ? 0 : 1,
    ];
  };
  return found.sort((a, b) => {
    const [one, other] = [rank(a), rank(b)];
    const at = one.findIndex((value, index) => value !== other[index]);
    return at < 0
      ? a.toLowerCase() < b.toLowerCase()
        ? -1
        : 1
      : (one[at] ?? 0) - (other[at] ?? 0);
  });
}

/** The way to `program` on the disk `folder`, as DOS spells it. */
export async function dosPath(folder: string, program: string): Promise<string[]> {
  const parts: string[] = [];
  let at = folder;
  for (const name of program.split(sep)) {
    parts.push(dosName(name, await readdir(at)));
    at = join(at, name);
  }
  return parts;
}

export interface FoundProgram {
  /** Where it really is. */
  readonly folder: string;
  /** Its path in the folder. */
  readonly program: string;
  /** Where it was copied from, if it was. */
  readonly from?: string;
  /** What was in it there, of one that was copied without its folder. */
  readonly was?: string;
}

const contentOf = async (file: string) => contentDigest([await readFile(file)]);

/** Whether `from` still has in it what was copied from there. A program alone may
 *  be another by now that is only called the same, as in Downloads. */
export const isAsItWas = async (from: string, was: unknown): Promise<boolean> =>
  typeof was !== "string" || was === (await contentOf(from));

/** The disk of the program `file`: the folder it is in, when that is the
 *  program's own and the user `agrees` to it; else a new one in `parent` with
 *  a copy of it. A program is never given a folder that holds other things of
 *  the user's, nor one on another computer: of its own there it gets a copy.
 *  Null: the user did not agree. */
export async function diskOf(
  file: string,
  parent: string,
  agrees: (folder: string) => Promise<boolean>,
): Promise<FoundProgram | null> {
  const { folder: own, isShared } = await programPlace(file, parent);
  const name = basename(file);
  if (own && isShared) return { folder: await copyFolder(own, parent), program: name, from: file };
  if (own) return (await agrees(own)) ? { folder: own, program: name } : null;
  let was = "";
  const folder = await filledFolder(parent, name.replace(/\.[^.]*$/, ""), async (to) => {
    await copyInto(dirname(file), to, [name]);
    was = await contentOf(join(to, name));
  });
  return { folder, program: name, from: file, was };
}
