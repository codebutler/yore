// Mac files as they come over the network, brought to the Mac disk. A disk of
// this computer knows no resource forks, so what has them comes packed: in
// MacBinary (.bin), or in an archive. On the disk each is two files, its data
// under its name and the rest in `%Name` beside it (apple-double.ts).
import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { openSandbox } from "../../../../sdk/platform/native/linux/programs/bubblewrap.ts";
import {
  appleDouble,
  doubleName,
  doubleNames,
  type MacFork,
} from "../../../../sdk/system/files/classic-mac.ts";
import { parseMacBinary } from "../../../../sdk/system/files/internal/plugins/classic-mac/macbinary.ts";
import { freshFolder, singleFolder } from "../shelf/folders.ts";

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

const isThere = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** `folder/name`, or with a number where there is something already. */
async function freePath(folder: string, name: string): Promise<string> {
  const end = extname(name);
  for (let n = 1; ; n++) {
    const path = join(folder, n === 1 ? name : `${basename(name, end)} ${String(n)}${end}`);
    if (!(await isThere(path))) return path;
  }
}

/** Writes a Mac file; where it is then. */
export async function writeMacFile(
  folder: string,
  { name, data, fork }: { name: string; data: Uint8Array; fork: MacFork },
): Promise<string> {
  await mkdir(folder, { recursive: true });
  const path = await freePath(folder, name);
  await writeFile(join(folder, doubleName(basename(path))), appleDouble(fork));
  await writeFile(path, data);
  return path;
}

/** Copies a file with what the Mac knows of it, if that is beside it. */
export async function copyMacFile(from: string, folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const to = await freePath(folder, basename(from));
  for (const name of doubleNames(basename(from))) {
    const beside = join(dirname(from), name);
    if (!(await isThere(beside))) continue;
    await copyFile(beside, join(folder, doubleName(basename(to))));
    break;
  }
  await copyFile(from, to);
  return to;
}

/** Unpacks the archive `file` to a folder of its own in `parent`: in a sandbox
 *  that sees nothing but the two. */
export async function unpackMacArchive(file: string, parent: string): Promise<string> {
  const folder = await freshFolder(parent, basename(file).replace(/\.[^.]*$/, ""));
  const sandbox = openSandbox(
    {
      folder: "/out",
      folders: [
        { from: file, to: `/in/${basename(file)}` },
        { from: folder, to: "/out", writable: true },
      ],
      environment: {},
    },
    [
      ...["unar", "-quiet", "-no-directory", "-force-overwrite", "-forks", "hidden"],
      ...["-output-directory", "/out", `/in/${basename(file)}`],
    ],
  );
  let said = "";
  try {
    const [command = "", ...args] = sandbox.command;
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe", ...sandbox.files] });
    for (const stream of [child.stdout, child.stderr])
      stream?.on("data", (bytes: Uint8Array) => {
        said = (said + new TextDecoder().decode(bytes)).slice(-4096);
      });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    if (code !== 0 || !(await readdir(folder)).length) {
      const why = said.trim().split("\n").at(-1);
      throw new Error(`${basename(file)} could not be unpacked${why ? `: ${why}` : "."}`);
    }
  } catch (error) {
    await rm(folder, { recursive: true, force: true });
    throw error;
  } finally {
    sandbox.close();
  }
  await singleFolder(folder);
  return folder;
}

/** Reads a file whole, unless it is far larger than any that is packed. */
export async function readPacked(path: string): Promise<Uint8Array> {
  const MOST = 256 * 1024 * 1024;
  const { size } = await stat(path);
  return size > MOST ? new Uint8Array(0) : new Uint8Array(await readFile(path));
}

/** Puts a disk image where the Browser's Mac finds it. */
export async function copyImage(from: string, folder: string): Promise<string> {
  await mkdir(folder, { recursive: true });
  const to = await freePath(folder, basename(from));
  // Seen there once it is whole.
  await copyFile(from, `${to}.part`);
  await rename(`${to}.part`, to);
  return to;
}
