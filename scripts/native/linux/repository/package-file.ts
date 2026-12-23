// A pacman package, read without pacman: on the computer that signs it there is
// none. What does not look as makepkg writes it is an error, not a guess.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { pipeline, Transform, type TransformCallback } from "node:stream";
import { createGunzip, createZstdDecompress } from "node:zlib";
import { readArchive } from "./tar.ts";

/** Where `yore-repository` has the keys a computer is to know. */
export const KEYRING = "usr/share/pacman/keyrings/yore.gpg";
/** What of a package is kept as it is read. */
const KEPT = [".PKGINFO", ".INSTALL", KEYRING];
const MOST_KEPT = 1 << 20;

export interface PackageFile {
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly name: string;
  readonly version: string;
  /** The fields of its `.PKGINFO`, each with every value it has. */
  readonly info: ReadonlyMap<string, readonly string[]>;
  /** Its files as repo-add lists them, sorted. */
  readonly files: readonly string[];
  /** Those that run as somebody else than who starts them. */
  readonly privileged: readonly string[];
  /** The script that pacman runs as root; null for none. */
  readonly install: string | null;
  readonly keyring: Uint8Array | null;
}

/** Fields that a package has any number of. */
const LISTS = new Set([
  "group",
  "license",
  "replaces",
  "depend",
  "conflict",
  "provides",
  "optdepend",
  "makedepend",
  "checkdepend",
  "backup",
  "xdata",
]);

export function readPackageInfo(text: string): Map<string, string[]> {
  const info = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const [, name, value] = /^([a-z]+) = (.*)$/.exec(line) ?? [];
    if (!name || value === undefined) throw new Error(`.PKGINFO has the line ${line}`);
    const before = info.get(name);
    if (before && !LISTS.has(name)) throw new Error(`.PKGINFO has ${name} twice`);
    info.set(name, [...(before ?? []), value.trim().replace(/\s+/g, " ")]);
  }
  return info;
}

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export async function readPackage(file: string): Promise<PackageFile> {
  const hash = createHash("sha256");
  let size = 0;
  const counted = new Transform({
    transform(chunk: Buffer, _encoding, next: TransformCallback) {
      hash.update(chunk);
      size += chunk.length;
      next(null, chunk);
    },
  });
  const unpacked = file.endsWith(".zst") ? createZstdDecompress() : createGunzip();
  // An error of any of them ends the last, which is read below.
  pipeline(createReadStream(file), counted, unpacked, () => {});

  const kept = new Map<string, Buffer>();
  const files = new Set<string>();
  const privileged: string[] = [];
  await readArchive(unpacked, (entry) => {
    const { path } = entry;
    if (files.has(path) || kept.has(path)) throw new Error(`${file} has ${path} twice`);
    if (path.startsWith("/") || path.split("/").includes(".."))
      throw new Error(`${file} has a file called ${path}`);
    if (!path.startsWith(".")) files.add(path);
    if (entry.mode & 0o6000) privileged.push(path);
    if (!KEPT.includes(path)) return null;
    if (entry.type !== "file" || entry.size > MOST_KEPT) throw new Error(`${file}: ${path} is odd`);
    return (content) => kept.set(path, content);
  });

  const info = readPackageInfo(kept.get(".PKGINFO")?.toString("utf8") ?? "");
  const [name = ""] = info.get("pkgname") ?? [];
  const [version = ""] = info.get("pkgver") ?? [];
  const [arch = ""] = info.get("arch") ?? [];
  const called = basename(file).replace(/\.pkg\.tar\.(zst|gz)$/, "");
  if (!name || called !== `${name}-${version}-${arch}`)
    throw new Error(`${file} says that it is ${name}-${version}-${arch}`);
  return {
    file,
    size,
    sha256: hash.digest("hex"),
    name,
    version,
    info,
    files: [...files].sort(byBytes),
    privileged,
    install: kept.get(".INSTALL")?.toString("utf8") ?? null,
    keyring: kept.get(KEYRING) ?? null,
  };
}
