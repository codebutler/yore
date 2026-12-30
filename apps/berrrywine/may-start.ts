// Which Windows programs may start, and what they may have
// (sdk/system/emulated.ts). Everything Berrrywine starts but the help viewer
// comes through `mayStart`; what it gives is all the program gets.

import {
  contentDigest,
  digestOfCode,
  emulatedAccess,
  isPrivate,
  keptFolder,
  programPlace,
  programView,
  takeFolder,
  type DigestedCode,
  type DriveFiles,
  type EmulatedAccess,
  type ProgramPlace,
} from "../../sdk/system/emulated.ts";
import { appDataFolder } from "../../sdk/system/files.ts";
import { demosDir, isCatalogFolder, isCatalogProgram } from "./demos-store.ts";
import { isCode } from "./pe.ts";
import type { WineBootInput } from "./wine-common.ts";

// This launch intent requires the concrete VFS path supplied by stat/list.
// Imported legacy basename metadata remains opaque until native coercion.
export interface WineEntry {
  id?: string | number;
  path: string;
  type?: string;
  origName?: unknown;
  name?: unknown;
}

export function entryName(entry: WineEntry | null | undefined): string {
  // Legacy imported metadata deliberately uses native String coercion, including custom toString.
  // oxlint-disable-next-line typescript/no-base-to-string
  return String(entry?.origName || entry?.name || "app.exe");
}

/** What the program finds a file called: as the user knows it, unless that is no
 *  name of one and could lead out of the folder. */
function calledBeside(path: string, record: WineEntry): string {
  const name = entryName(record);
  return /^\.{0,2}$|[/\\]/.test(name) ? baseName(path) : name;
}

/** What lies beside the program, and in a folder of its own (`deep`) all that is
 *  in there: read once, which is what the question is about
 *  and what becomes its C:\. */
async function gatherSiblings(
  files: DriveFiles,
  entry: WineEntry,
  deep: boolean,
): Promise<WineBootInput["siblings"]> {
  const dir = entry.path.slice(0, entry.path.lastIndexOf("/"));
  if (!dir) return [];
  return [...(await takeFolder(programView(files, dir), dir, { deep }))].flatMap(
    ([path, { record, bytes }]) =>
      bytes && path !== entry.path && record.type === "file"
        ? [
            {
              relPath:
                path.slice(dir.length + 1, path.lastIndexOf("/") + 1) +
                calledBeside(path, record as WineEntry),
              bytes,
            },
          ]
        : [],
  );
}

/** A program that may start: what it may have, and what becomes its C:. */
export interface ProgramStart {
  access: EmulatedAccess;
  /** The folder it is in, or the one kept for it. */
  dir: string;
  siblings: WineBootInput["siblings"];
  /** Whose registry it keeps, by content. None: that of the catalog. */
  registry?: string;
}

/** Whether a file of code may be a program's library, by what loads one: a name
 *  the program gives. Programs are asked about by themselves. */
const isLibraryName = (relPath: string) => !relPath.includes("/") && !/\.(exe|scr)$/i.test(relPath);

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Where programs from other computers are kept, each in a folder. */
export const broughtDir = () => `${appDataFolder("berrrywine")}/Brought`;

/** Where the program at `path` lies. Asked once for a start: what is read, asked
 *  about and given goes by the one answer. */
export const placeOfProgram = (path: string) => programPlace(path, demosDir(), broughtDir());

/** A program that may start. */
export interface Allowed {
  readonly access: EmulatedAccess;
  /** The folder that is its own; null when it lies among other files. */
  readonly folder: string | null;
  /** The code beside it that belongs to it. */
  readonly code: readonly DigestedCode[];
  /** What the answer was given to. None: it is the catalog's. */
  readonly digest?: string;
}

/**
 * Asks about a program that is not one of the catalog's, in the folder it was
 * installed to and unchanged. Null: it does not start.
 *
 * `beside` is the code next to it, in its own folder (`placeOfProgram`) all that
 * is in there: that counts as part of it. One that lies among other files gets
 * of the code there only the libraries next to it. A catalog program's folder
 * is nobody else's: what is in it steers a program that has everything.
 */
export async function allowed(
  path: string,
  name: string,
  digest: string,
  beside: readonly DigestedCode[],
  place: ProgramPlace,
  { native = false } = {},
): Promise<Allowed | null> {
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (await isCatalogProgram(dir, [digest, ...beside.map((code) => code.digest)]))
    return { access: "files", folder: dir, code: beside };
  const own = isCatalogFolder(dir) ? null : place.folder;
  const folder = place.isShared ? null : own;
  const code = own ? beside : beside.filter((it) => isLibraryName(it.path));
  const all = await digestOfCode([{ path: "", digest }, ...code]);
  const access = await emulatedAccess({
    name,
    path,
    folder,
    digest: all,
    native,
  });
  return access && { access, folder, code, digest: all };
}

/**
 * What a program starts with in Berrrywine's own engine, once it may
 * (`allowed`). One that lies among other files, with only its own folder, is
 * run from a folder kept for it, with copies of its libraries; one from another
 * computer always is, with a copy of all of its folder.
 */
export async function mayStart(
  files: DriveFiles,
  entry: WineEntry,
  name: string,
  bytes: Uint8Array,
): Promise<ProgramStart | null> {
  const dir = entry.path.slice(0, entry.path.lastIndexOf("/"));
  const place = await placeOfProgram(entry.path);
  const siblings = await gatherSiblings(files, entry, place.folder !== null);
  const file = baseName(entry.path);
  const allCode = siblings.filter((sibling) => isCode(sibling.bytes));
  const beside: DigestedCode[] = [];
  for (const { relPath, bytes: content } of allCode)
    beside.push({ path: relPath, digest: await contentDigest([content]) });
  const start = await allowed(entry.path, name, await contentDigest([bytes]), beside, place);
  if (!start) return null;
  const { access, folder, digest } = start;
  if (digest === undefined) return { access, dir, siblings };
  const asked = new Set(start.code.map((it) => it.path));
  const code = allCode.filter((sibling) => asked.has(sibling.relPath));
  if (folder) return { access, dir, siblings, registry: digest };
  if (access === "files" && !place.isShared && !(await isPrivate(dir))) {
    const others = new Set(allCode.filter((sibling) => !code.includes(sibling)));
    return {
      access,
      dir,
      siblings: siblings.filter((sibling) => !others.has(sibling)),
      registry: digest,
    };
  }
  const kept = await keptFolder(files, "berrrywine", name, digest);
  // Its data comes along from a folder that is all its own.
  const copied = place.isShared && place.folder ? siblings : code;
  for (const { relPath, bytes: content } of [{ relPath: file, bytes }, ...copied]) {
    const path = `${kept}/${relPath}`;
    if (await files.stat(path).catch(() => null)) continue;
    for (let at = relPath.indexOf("/"); at > 0; at = relPath.indexOf("/", at + 1))
      await files.mkdir(`${kept}/${relPath.slice(0, at)}`).catch(() => {});
    const blob = new Blob([content as BlobPart]);
    await files.write(path, {
      type: "file",
      blob,
      mime: "application/octet-stream",
      size: blob.size,
    });
  }
  return {
    access,
    dir: kept,
    siblings: await gatherSiblings(files, { type: "file", path: `${kept}/${file}` }, true),
    registry: digest,
  };
}
