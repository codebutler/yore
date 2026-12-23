// Which Windows programs may start, and what they may have
// (sdk/system/emulated.ts). Everything Berrrywine starts but the help viewer
// comes through `mayStart`; what it gives is all the program gets.

import {
  codeDigest,
  emulatedAccess,
  isPrivate,
  keptFolder,
  ownFolder,
  programView,
  takeFolder,
  type DriveFiles,
  type EmulatedAccess,
} from "../../sdk/system/emulated.ts";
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
                entryName(record as WineEntry),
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

/**
 * Asks about a program that is not one of the catalog's, in the folder it was
 * installed to and unchanged. Null: it does not start.
 *
 * All code in a program's own folder counts as part of it. One that lies among
 * other files gets of the code there only the libraries next to it, and with
 * only its own folder it is run from a folder kept for it, with copies of them.
 * A catalog program's folder is nobody else's: what is in it steers a program
 * that has everything.
 */
export async function mayStart(
  files: DriveFiles,
  entry: WineEntry,
  name: string,
  bytes: Uint8Array,
): Promise<ProgramStart | null> {
  const dir = entry.path.slice(0, entry.path.lastIndexOf("/"));
  const own = ownFolder(entry.path, demosDir());
  const siblings = await gatherSiblings(files, entry, own !== null);
  const file = baseName(entry.path);
  const allCode = siblings.filter((sibling) => isCode(sibling.bytes));
  if (await isCatalogProgram(dir, [bytes, ...allCode.map((sibling) => sibling.bytes)]))
    return { access: "files", dir, siblings };
  const folder = isCatalogFolder(dir) ? null : own;
  const code = folder ? allCode : allCode.filter(({ relPath }) => isLibraryName(relPath));
  const digest = await codeDigest([
    { path: "", parts: [bytes] },
    ...code.map((sibling) => ({ path: sibling.relPath, parts: [sibling.bytes] })),
  ]);
  const access = await emulatedAccess({
    system: "Windows",
    name,
    path: entry.path,
    folder,
    digest,
  });
  if (!access) return null;
  if (folder) return { access, dir, siblings, registry: digest };
  if (access === "files" && !isPrivate(dir)) {
    const others = new Set(allCode.filter((sibling) => !code.includes(sibling)));
    return {
      access,
      dir,
      siblings: siblings.filter((sibling) => !others.has(sibling)),
      registry: digest,
    };
  }
  const kept = await keptFolder(files, "berrrywine", name, digest);
  for (const { relPath, bytes: content } of [{ relPath: file, bytes }, ...code]) {
    const path = `${kept}/${relPath}`;
    if (await files.stat(path).catch(() => null)) continue;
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
