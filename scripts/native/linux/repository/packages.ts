// pacman's packages and the database that names them, read and written with
// bsdtar: that is libarchive, which pacman reads them with. (It is part of macOS;
// on Arch it comes with pacman.)
import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  createReadStream,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createZstdDecompress, gzipSync } from "node:zlib";

export function run(
  command: string,
  args: readonly string[],
  options: SpawnSyncOptions = {},
): Buffer {
  // What goes to the terminal is not here.
  const ran: {
    readonly status: number | null;
    readonly stdout: string | Buffer | null;
    readonly stderr: string | Buffer | null;
    readonly error?: Error;
  } = spawnSync(command, args, { maxBuffer: 1 << 28, ...options });
  if (ran.error) throw new Error(`${command} could not be run: ${ran.error.message}`);
  if (ran.status !== 0)
    throw new Error(`${command}: ${String(ran.stderr ?? "").trim() || String(ran.status)}`);
  return Buffer.from(ran.stdout ?? "");
}

/** In the C locale it writes a byte that is no ASCII character as `\ooo`. */
const bsdtar = (args: readonly string[], options: SpawnSyncOptions = {}) =>
  run("/usr/bin/bsdtar", args, { ...options, env: { PATH: process.env["PATH"], LC_ALL: "C" } });

export const sha256 = (content: Uint8Array) => createHash("sha256").update(content).digest("hex");

export interface PackageFile {
  readonly file: string;
  readonly size: number;
  readonly sha256: string;
  readonly name: string;
  readonly version: string;
  /** The fields of its `.PKGINFO`, each with every value it has. */
  readonly info: ReadonlyMap<string, readonly string[]>;
  readonly files: readonly string[];
  /** Files with more rights than others have, or another owner than root. */
  readonly privileged: readonly string[];
  /** What pacman runs as root: its `.INSTALL`, and hooks. */
  readonly scripts: ReadonlyMap<string, string>;
  readonly read: (path: string) => Buffer;
}

export function readPackageInfo(text: string): Map<string, string[]> {
  const info = new Map<string, string[]>();
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    // A value like the name of a field would be read as one in the database.
    const [, name, value] = /^([a-z]+) = (?!%[A-Z0-9]+%$)([ -~]*)$/.exec(line) ?? [];
    if (!name || value === undefined)
      throw new Error(`.PKGINFO has the line ${JSON.stringify(line)}`);
    info.set(name, [...(info.get(name) ?? []), value.trim().replace(/\s+/g, " ")]);
  }
  return info;
}

/** Reads a package, in the folder `work`. */
export async function readPackage(file: string, work: string): Promise<PackageFile> {
  const refuse = (why: string): never => {
    throw new Error(`${basename(file)}: ${why}`);
  };
  const folder = mkdtempSync(join(work, "package-"));
  const tar = join(folder, "as-it-is");
  const again = join(folder, "again");
  await pipeline(
    createReadStream(file),
    file.endsWith(".zst") ? createZstdDecompress() : createGunzip(),
    createWriteStream(tar),
  );
  // Written again it is the same, byte for byte, when there is nothing in it that
  // makepkg does not write (with bsdtar, too): no field that a reader passes over,
  // nothing behind the end.
  // (To its output, as makepkg: into a file it leaves out the padding.)
  const output = openSync(again, "w");
  bsdtar(["-cf", "-", `@${tar}`], { stdio: ["ignore", output, "pipe"] });
  closeSync(output);
  const attribute = spawnSync("grep", ["-aoE", "[0-9]+ [A-Z]+\\.xattr\\.[^=]+=", tar]).stdout;
  if (attribute.length) refuse(`a file has an attribute: ${attribute.toString().trim()}`);
  if (spawnSync("cmp", ["-s", tar, again]).status !== 0) refuse("it is not as makepkg writes it");

  const paths = bsdtar(["-tf", tar]).toString().trimEnd().split("\n");
  const odd = paths.find(
    (path) =>
      !/^(\.(PKGINFO|MTREE|BUILDINFO|INSTALL)|[a-z][ -[\]-~]*)$/.test(path) ||
      /\/(\.{0,2}\/|\.{1,2}$)/.test(path),
  );
  if (odd !== undefined) refuse(`it has a file called ${odd}`);
  if (new Set(paths).size !== paths.length) refuse("it has a file twice");
  const privileged = bsdtar([
    "-cf",
    "-",
    "--format=mtree",
    "--options=!all,type,mode,uid,gid",
    `@${tar}`,
  ])
    .toString()
    .trimEnd()
    .split("\n")
    .slice(1)
    .filter((line) => !/^\S+ mode=[0-7]{1,3} gid=0 uid=0 type=(file|dir|link)$/.test(line));

  const read = (path: string) => bsdtar(["-xOf", tar, path]);
  const info = readPackageInfo(read(".PKGINFO").toString());
  const one = (field: string) => {
    const [value, ...more] = info.get(field) ?? [];
    return value && !more.length ? value : refuse(`it has not one ${field}`);
  };
  const [name, version] = [one("pkgname"), one("pkgver")];
  if (!basename(file).startsWith(`${name}-${version}-aarch64.pkg.tar.`))
    refuse(`it says that it is ${name} ${version}`);
  const content = readFileSync(file);
  return {
    file,
    size: content.length,
    sha256: sha256(content),
    name,
    version,
    info,
    files: paths.filter((path) => !path.startsWith(".")).sort(),
    privileged,
    scripts: new Map(
      paths
        .filter((path) => path === ".INSTALL" || path.endsWith(".hook"))
        .map((path) => [path, read(path).toString()]),
    ),
    read,
  };
}

// ---- The database ----

export interface Entry {
  readonly name: string;
  readonly version: string;
  /** Its two files in the database. */
  readonly desc: string;
  readonly files: string;
}

export interface Database {
  /** Counts up with every one that is signed. pacman does not know of it. */
  readonly release: number;
  readonly entries: readonly Entry[];
}

/** The fields of an entry, in the order of repo-add, and where each comes from. */
const FIELDS = {
  FILENAME: "",
  NAME: "pkgname",
  BASE: "pkgbase",
  VERSION: "pkgver",
  DESC: "pkgdesc",
  GROUPS: "group",
  CSIZE: "",
  ISIZE: "size",
  SHA256SUM: "",
  URL: "url",
  LICENSE: "license",
  ARCH: "arch",
  BUILDDATE: "builddate",
  PACKAGER: "packager",
  REPLACES: "replaces",
  CONFLICTS: "conflict",
  PROVIDES: "provides",
  DEPENDS: "depend",
  OPTDEPENDS: "optdepend",
  MAKEDEPENDS: "makedepend",
  CHECKDEPENDS: "checkdepend",
};

/** The entry of a package, as repo-add writes it. */
export function entryOf(made: PackageFile): Entry {
  const own = new Map([
    ["FILENAME", basename(made.file)],
    ["CSIZE", String(made.size)],
    ["SHA256SUM", made.sha256],
  ]);
  const desc = Object.entries(FIELDS).flatMap(([field, from]) => {
    const value = own.get(field);
    const values = (value === undefined ? made.info.get(from) : [value])?.filter(Boolean) ?? [];
    return values.length ? [`%${field}%\n${values.join("\n")}\n\n`] : [];
  });
  return {
    name: made.name,
    version: made.version,
    desc: desc.join(""),
    files: `%FILES%\n${made.files.map((each) => `${each}\n`).join("")}`,
  };
}

/** The values of a field of an entry. */
export function valuesOf(entry: Entry | null, field: string): readonly string[] {
  const text = `\n\n${entry?.desc ?? ""}`;
  const [, values = ""] = text.split(`\n\n%${field}%\n`);
  return values ? (values.split("\n\n")[0] ?? "").split("\n") : [];
}

/** The number of a release is a comment on its gzip file, which readers pass
 *  over. */
function numbered(packed: Buffer, release: number): Buffer {
  const head = Buffer.from(packed.subarray(0, 10));
  head[3] = 16;
  return Buffer.concat([head, Buffer.from(`release ${String(release)}\0`), packed.subarray(10)]);
}
function numberOf(packed: Buffer): number {
  const said = packed.toString("latin1", 10, packed.indexOf(0, 10));
  const [, release] = /^release (\d+)$/.exec(said) ?? [];
  if (packed[3] !== 16 || !release) throw new Error("The database has no release number");
  return Number(release);
}

/** Reads a database that we have signed. */
export function readDatabase(db: Buffer, files: Buffer, work: string): Database {
  const release = numberOf(db);
  if (numberOf(files) !== release) throw new Error("yore.db and yore.files are not of one release");
  const [short, long] = [db, files].map((packed) => {
    const folder = mkdtempSync(join(work, "served-"));
    bsdtar(["-xf", "-", "-C", folder], { input: packed });
    return folder;
  }) as [string, string];
  const entries = readdirSync(short).map((folder): Entry => {
    const desc = readFileSync(join(short, folder, "desc"), "utf8");
    const entry = { desc, files: readFileSync(join(long, folder, "files"), "utf8") };
    const [name = ""] = valuesOf({ ...entry, name: "", version: "" }, "NAME");
    return { ...entry, name, version: folder.slice(name.length + 1) };
  });
  return { release, entries };
}

/** The two files of a database. */
export function writeDatabase(
  { release, entries }: Database,
  work: string,
): { db: Buffer; files: Buffer } {
  const packed = (withFiles: boolean) => {
    const folder = mkdtempSync(join(work, "database-"));
    const names = entries.map(({ name, version, desc, files }) => {
      const own = join(folder, `${name}-${version}`);
      mkdirSync(own);
      writeFileSync(join(own, "desc"), desc);
      if (withFiles) writeFileSync(join(own, "files"), files);
      return `${name}-${version}`;
    });
    // Nothing of this computer goes with them.
    const owner = ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"];
    const bare = ["--no-xattrs", "--no-acls", "--no-fflags", "--no-mac-metadata"];
    return numbered(
      gzipSync(bsdtar(["-cf", "-", ...owner, ...bare, "-C", folder, ...names])),
      release,
    );
  };
  return { db: packed(false), files: packed(true) };
}

/** Which of two versions is newer, as pacman orders them (`vercmp`): above 0
 *  when it is `a`. */
export function compareVersions(a: string, b: string): number {
  const parts = (version: string) => version.match(/\d+|[a-z]+/gi) ?? [];
  const [one, other] = [parts(a), parts(b)];
  for (const [at, x] of one.entries()) {
    const y = other[at];
    if (x === y) continue;
    if (y === undefined) return 1;
    return Number(x) - Number(y) || (x < y ? -1 : 1);
  }
  return one.length - other.length;
}
