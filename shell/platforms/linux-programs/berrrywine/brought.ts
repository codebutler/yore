// Programs from other computers: a neighbor's, a file server's. Others write to
// them there, so what the user was asked about could be another program by the
// time it starts. Each is copied here first, with its folder, and from then on
// the copy is the program: what is asked about, given and started.
//
// A copy is never written over and never removed: what the program saved is
// beside it. One that is another program over there now, or is called something
// else, is copied anew. That copy has none of what the earlier one saved, which
// is still in the folder of that one.
//
// A library that is a link to a file elsewhere over there does not come. That it
// is missing is part of what the copy is known by, or it would never be the
// program there is now.
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { isRunning } from "../../../../sdk/platform/native/linux/scopes.ts";
import {
  codeFiles,
  type WindowsCode,
} from "../../../../sdk/platform/native/linux/wine/code-files.ts";
import { digestOfCode, type ProgramPlace } from "../../../../sdk/system/emulated.ts";
import { copyInto, leftOut, type LeftOut } from "../shelf/copy.ts";
import { folderName, isName } from "../shelf/folders.ts";

/** The names of the libraries that lie beside a program. */
const libraries = (code: readonly WindowsCode[]) =>
  code.flatMap(({ path }) => (isName(path) && !/\.(?:exe|scr)$/i.test(path) ? [path] : []));

const isThere = (path: string) =>
  lstat(path).then(
    () => true,
    (error: unknown) => {
      if ((error as { code?: unknown }).code === "ENOENT") return false;
      throw error;
    },
  );

const codeOf = (error: unknown) => String((error as { code?: unknown }).code);

/** A copy that is being made, by the process that makes it. */
const unfinished = () => `new-${String(process.pid)}-${crypto.randomUUID()}`;
const UNFINISHED = /^new-(?:(\d+)-)?[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** Removes the copies in `top` that nobody finishes: who made them is gone. */
async function removeUnfinished(top: string): Promise<void> {
  for (const name of await readdir(top).catch(() => [])) {
    const [is, maker] = UNFINISHED.exec(name) ?? [];
    if (is === undefined || (maker !== undefined && isRunning(Number(maker)))) continue;
    await rm(join(top, name), { recursive: true, force: true }).catch((error: unknown) => {
      console.warn("[berrrywine] an unfinished copy stays:", error);
    });
  }
}

/** The path of the copy of the program at `path` in the folder `top`, made if
 *  there is none of what it is now. `folder`: its own folder, which is copied;
 *  none: it and the libraries beside it are. */
export async function bring(
  path: string,
  { folder }: Pick<ProgramPlace, "folder">,
  top: string,
): Promise<string> {
  const name = basename(path);
  if (!isName(name)) throw new Error(`${path} is not a program.`);
  const called = folderName(folder ? basename(folder) : basename(name, extname(name)), "Program");
  const inside = join(called, name);

  /** What the copy's folder is called: by the program, all of its names, and
   *  the links of its code that the copy goes `without`. */
  const idOf = async (code: readonly WindowsCode[], without: readonly LeftOut[]) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          await digestOfCode(code),
          called,
          name,
          ...without.map(({ path, to }) => `${path}\0${to}`).sort(),
        ]),
      )
      .digest("hex")
      .slice(0, 24);
  /** The copy there is, or a place for one. Beside one the program is gone from:
   *  the rest of it is the user's. */
  const placeOf = async (id: string): Promise<{ at: string; made: boolean }> => {
    for (let n = 1; ; n++) {
      const at = join(top, n === 1 ? id : `${id}-${String(n)}`);
      if (await isThere(join(at, inside))) return { at, made: true };
      if (!(await isThere(at))) return { at, made: false };
    }
  };

  const code = await codeFiles(path, folder !== null);
  const beside = libraries(code);
  const now = folder ? code : code.filter((it) => !it.path || beside.includes(it.path));
  const links = new Map<string, string>();
  for (const it of now) {
    // (A link to a folder ends with a slash.)
    const at = it.path.replace(/\/$/, "");
    const to = at && (await leftOut(dirname(path), at));
    if (to) links.set(at, to);
  }
  const known = await placeOf(
    await idOf(
      now.filter((it) => !links.has(it.path.replace(/\/$/, ""))),
      [...links].map(([at, to]) => ({ path: at, to })),
    ),
  );
  if (known.made) return join(known.at, inside);

  // It may take the room that this one needs.
  await removeUnfinished(top);
  const next = join(top, unfinished());
  const to = join(next, called);
  if (dirname(to) !== next) throw new Error(`${path} cannot be copied.`);
  try {
    await mkdir(to, { recursive: true });
    const left = folder
      ? await copyInto(folder, to)
      : await copyInto(dirname(path), to, [name, ...beside]);
    const without = left.filter((it) => links.has(it.path));
    for (const it of without)
      console.warn(`[berrrywine] the copy of ${path} is without ${it.path}, a link to ${it.to}`);
    // By what came over: it may have changed there meanwhile.
    const id = await idOf(await codeFiles(join(to, name), true), without);
    for (;;) {
      const { at, made } = await placeOf(id);
      if (made) return join(at, inside);
      try {
        await rename(next, at);
        return join(at, inside);
      } catch (error) {
        // Somebody else's came first.
        if (!["EEXIST", "ENOTEMPTY"].includes(codeOf(error))) throw error;
      }
    }
  } finally {
    // Only what was not finished, by its own name.
    await rm(next, { recursive: true, force: true });
  }
}
