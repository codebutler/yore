// Mac files as they come over the network, brought to the Mac disk. A disk of
// this computer knows no resource forks, so what has them comes packed: in
// MacBinary (.bin), or in an archive. On the disk each is two files, its data
// under its name and the rest in `%Name` beside it (apple-double.ts).
import { openSync } from "node:fs";
import { copyFile, mkdir, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { errorText } from "../../../../sdk/std/errors.ts";
import {
  appleDouble,
  doubleName,
  doubleNames,
  type MacFork,
} from "../../../../sdk/system/files/classic-mac.ts";
import { parseMacBinary } from "../../../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { runApart } from "../shelf/apart.ts";
import { onlyFiles, singleFolder } from "../shelf/folders.ts";
import { holdFile, moveInto, readHeld, type Staged } from "../shelf/held.ts";
import { inComing, makeFolder } from "./held-files.ts";

/** What The Unarchiver unpacks, by what the files are called. */
const ARCHIVE = /\.(?:sit|sitx|sea|hqx|cpt|dd|pit|now|bin|zip|7z|lha|lzh)$/i;
const IMAGE = /\.(?:img|image|dsk|hfv|hfs|toast)$/i;
/** The types of Mac files that are archives. */
const PACKED = new Set(["SIT!", "SITD", "SIT5", "SITX", "CPCT", "PACT", "PCT ", "DDAR"]);

export type Coming =
  /** A Mac file in MacBinary. */
  | {
      readonly kind: "file";
      readonly name: string;
      readonly data: Uint8Array;
      readonly fork: MacFork;
    }
  | { readonly kind: "archive" }
  | { readonly kind: "image" }
  /** A file as it is. */
  | { readonly kind: "plain" };

/** A name a file can have here. The Mac's own may hold a slash. */
export const nameHere = (name: string) =>
  name.replaceAll("/", ":").replace(/^\.+/, "") || "Mac File";

/** What a file is, by its name and by what it holds. */
export function macFileIn(name: string, bytes: Uint8Array): Coming {
  const packed = parseMacBinary(bytes.subarray(0, 128), bytes.length);
  if (packed && PACKED.has(packed.type)) return { kind: "archive" };
  if (packed) {
    const { type, creator, finderFlags, dataOffset, dataLength, rsrcOffset, rsrcLength } = packed;
    return {
      kind: "file",
      name: nameHere(packed.name),
      data: bytes.subarray(dataOffset, dataOffset + dataLength),
      fork: {
        macType: type,
        macCreator: creator,
        finderFlags,
        rsrc: bytes.subarray(rsrcOffset, rsrcOffset + rsrcLength),
      },
    };
  }
  if (IMAGE.test(name)) return { kind: "image" };
  return { kind: ARCHIVE.test(name) ? "archive" : "plain" };
}

/** Where files are brought to: a Mac may write in there while they come. */
export interface MacDisk {
  /** The Mac disk. No link leads to it. */
  readonly disk: string;
  /** A folder on the same disk of the computer's that no Mac sees. */
  readonly coming: string;
}

/** The parts a file is made of in `folder`, where they are called `file` and,
 *  if it is there, `double`. */
const parts = (folder: string, hasDouble: boolean): Staged[] => [
  ...(hasDouble ? [{ path: join(folder, "double"), called: doubleName }] : []),
  { path: join(folder, "file"), called: (name: string) => name },
];

/** Writes a Mac file; where it is then. */
export function writeMacFile(
  { disk, coming }: MacDisk,
  { name, data, fork }: { name: string; data: Uint8Array; fork: MacFork },
): Promise<string> {
  return inComing(coming, async (folder) => {
    await writeFile(join(folder, "double"), appleDouble(fork));
    await writeFile(join(folder, "file"), data);
    return join(disk, await moveInto(disk, disk, name, parts(folder, true)));
  });
}

/** Copies what was opened to `to`. */
async function copyFrom(path: string, to: string): Promise<void> {
  const file = await holdFile(path);
  try {
    await copyFile(`/proc/self/fd/${String(file.fd)}`, to);
  } finally {
    await file.close();
  }
}

/** Copies a file with what the Mac knows of it, if that is beside it. */
export function copyMacFile(from: string, { disk, coming }: MacDisk): Promise<string> {
  return inComing(coming, async (folder) => {
    let hasDouble = false;
    for (const name of doubleNames(basename(from))) {
      hasDouble = await copyFrom(join(dirname(from), name), join(folder, "double")).then(
        () => true,
        () => false,
      );
      if (hasDouble) break;
    }
    await copyFrom(from, join(folder, "file"));
    return join(disk, await moveInto(disk, disk, basename(from), parts(folder, hasDouble)));
  });
}

/** Unpacks the archive `file` to a folder of its own on the disk: in a sandbox
 *  that sees nothing but the two. */
export function unpackMacArchive(file: string, { disk, coming }: MacDisk): Promise<string> {
  return inComing(coming, async (folder) => {
    const out = join(folder, "out");
    await mkdir(out);
    const archive = await holdFile(file);
    try {
      await runApart(
        [
          // Closed with the sandbox, and here.
          {
            from: () => openSync(`/proc/self/fd/${String(archive.fd)}`, "r"),
            to: `/in/${basename(file)}`,
          },
          { from: out, to: "/out", writable: true },
        ],
        [
          "unar",
          "-quiet",
          "-no-directory",
          "-force-overwrite",
          "-forks",
          "hidden",
          "-output-directory",
          "/out",
          `/in/${basename(file)}`,
        ],
      );
      if (!(await readdir(out)).length) throw new Error("There is nothing in it.");
    } catch (error) {
      throw new Error(`${basename(file)} could not be unpacked: ${errorText(error)}`, {
        cause: error,
      });
    } finally {
      await archive.close();
    }
    await onlyFiles(out);
    await singleFolder(out);
    const name = nameHere(basename(file).replace(/\.[^.]*$/, ""));
    const all = [{ path: out, called: (it: string) => it }];
    return join(disk, await moveInto(disk, disk, name, all));
  });
}

/** Reads a file whole, unless it is far larger than any that is packed. */
export async function readPacked(path: string): Promise<Uint8Array> {
  const MOST = 256 * 1024 * 1024;
  const { size } = await stat(path);
  return size > MOST ? new Uint8Array(0) : new Uint8Array(await readHeld(path));
}

/** Puts a disk image where the Browser's Mac finds it, once it is whole. */
export async function copyImage(from: string, { disk, coming }: MacDisk): Promise<string> {
  const images = join(disk, "Disks");
  await makeFolder(images);
  return inComing(coming, async (folder) => {
    await copyFrom(from, join(folder, "file"));
    return join(images, await moveInto(disk, images, basename(from), parts(folder, false)));
  });
}
