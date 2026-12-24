// Programs from other computers: a neighbor's, a file server's. Others write to
// them there, so what the user was asked about could be another program by the
// time it starts. Each is copied here first, with its folder, and from then on
// the copy is the program: what is asked about, given and started.
import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import {
  codeFiles,
  type WindowsCode,
} from "../../../../sdk/platform/native/linux/wine/code-files.ts";
import { digestOfCode, type ProgramPlace } from "../../../../sdk/system/emulated.ts";
import { copyInto } from "../shelf/folders.ts";

/** The names of the libraries that lie beside a program. */
const libraries = (code: readonly WindowsCode[]) =>
  code.flatMap(({ path }) => (/^[^/]+$/.test(path) && !/\.(?:exe|scr)$/i.test(path) ? [path] : []));

/** The path of the copy of the program at `path` in the folder `top`, made if
 *  there is none of what it is now. `folder`: its own folder, which is copied;
 *  none: it and the libraries beside it are. */
export async function bring(
  path: string,
  { folder }: Pick<ProgramPlace, "folder">,
  top: string,
): Promise<string> {
  const name = basename(path);
  const called = folder ? basename(folder) : basename(name, extname(name)) || name;
  const placeOf = async (at: string, deep: boolean) => {
    const code = await codeFiles(at, deep);
    const kept = deep ? code : code.filter((it) => !it.path || libraries(code).includes(it.path));
    return { code, at: join(top, (await digestOfCode(kept)).slice(0, 24)) };
  };
  const isThere = (at: string) =>
    stat(join(at, called, name)).then(
      () => true,
      () => false,
    );
  const now = await placeOf(path, folder !== null);
  if (await isThere(now.at)) return join(now.at, called, name);

  const next = join(top, `new-${crypto.randomUUID()}`);
  const to = join(next, called);
  try {
    await mkdir(to, { recursive: true });
    if (folder) await copyInto(folder, to);
    else
      for (const each of [name, ...libraries(now.code)])
        await copyFile(join(dirname(path), each), join(to, each));
    // By what came over: it may have changed there meanwhile.
    const { at } = await placeOf(join(to, name), true);
    if (!(await isThere(at))) {
      await rm(at, { recursive: true, force: true });
      await rename(next, at);
    }
    return join(at, called, name);
  } finally {
    await rm(next, { recursive: true, force: true });
  }
}
