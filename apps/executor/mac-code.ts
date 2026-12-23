// What Executor runs, and in which forms a Mac file reaches it. The list is
// the engine's own (its src/file/localvolume): a file is one of
//
//   Name                 AppleSingle: both forks and the type in one file
//   %Name or ._Name      AppleDouble, beside the data in Name
//   a record's own fork  shown to the engine as .rsrc/Name and .finf/Name
//
// tried in this order. MacBinary and BinHex the engine does not read; Yore
// folds a MacBinary file into a record before it gets there.

import type { ContentPart, DriveFiles } from "../../sdk/system/emulated.ts";

/** The types with code: applications, MPW tools, extensions, control panels,
 *  desk accessories, shared libraries and the like. */
const CODE_TYPES = new Set([
  "APPL",
  "MPST",
  "appe",
  "APPC",
  "INIT",
  "cdev",
  "dfil",
  "DFIL",
  "RDEV",
  "shlb",
]);

export const isMacCode = (macType: string | null): boolean =>
  macType !== null && CODE_TYPES.has(macType);
/** Code that a program uses, and not a program itself. */
export const isMacLibrary = (macType: string | null): boolean =>
  isMacCode(macType) && macType !== "APPL" && macType !== "MPST";

/** What an AppleDouble file is called, before the name of its data. */
const DOUBLE_PREFIXES = ["%", "._"] as const;

/** The first eight bytes the engine knows AppleSingle by. */
const APPLE_SINGLE = [0x00, 0x05, 0x16, 0x00, 0x00, 0x02, 0x00, 0x00];
const FINDER_INFO = 9;

/** The Finder type in an AppleSingle or AppleDouble file, null without one. */
async function typeIn(file: Blob): Promise<string | null> {
  const count = new DataView(await file.slice(0, 26).arrayBuffer());
  if (count.byteLength < 26) return null;
  const table = new DataView(await file.slice(26, 26 + 12 * count.getUint16(24)).arrayBuffer());
  for (let at = 0; at + 12 <= table.byteLength; at += 12) {
    if (table.getUint32(at) !== FINDER_INFO) continue;
    const from = table.getUint32(at + 4);
    const type = new Uint8Array(await file.slice(from, from + 4).arrayBuffer());
    return type.length === 4 ? String.fromCharCode(...type) : null;
  }
  return null;
}

/** A Mac file as the engine would load it. */
export interface MacFile {
  readonly macType: string | null;
  /** All of it, for its digest: its forks, and their form unless it is a record. */
  readonly parts: readonly ContentPart[];
  /** The files it is made of. */
  readonly paths: readonly string[];
}

export async function readMacFile(
  files: Pick<DriveFiles, "stat" | "readBlob" | "readFork">,
  path: string,
): Promise<MacFile> {
  const data = await files.readBlob(path);
  const head = new Uint8Array(await data.slice(0, APPLE_SINGLE.length).arrayBuffer());
  if (APPLE_SINGLE.every((byte, index) => head[index] === byte))
    return { macType: await typeIn(data), parts: [data, "AppleSingle"], paths: [path] };
  const cut = path.lastIndexOf("/") + 1;
  for (const prefix of DOUBLE_PREFIXES) {
    const double = path.slice(0, cut) + prefix + path.slice(cut);
    const entry = await files.stat(double).catch(() => null);
    if (!entry || entry.type === "folder") continue;
    const bytes = await files.readBlob(double);
    return {
      macType: await typeIn(bytes),
      parts: [data, bytes, "AppleDouble"],
      paths: [path, double],
    };
  }
  const { macType } = ((await files.stat(path)) ?? {}) as { macType?: unknown };
  const fork = (await files.readFork?.(path, "rsrc").catch(() => null)) ?? "";
  return {
    macType: typeof macType === "string" ? macType : null,
    parts: [data, fork],
    paths: [path],
  };
}
