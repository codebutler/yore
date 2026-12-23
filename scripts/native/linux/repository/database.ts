// The database of pacman's repository (`yore.db`, and `yore.files` with the
// files of each package): written here, on the computer that signs it, of
// packages it has read itself and of what it signed the last time.
import { gunzipSync, gzipSync } from "node:zlib";
import { basename } from "node:path";
import type { PackageFile } from "./package-file.ts";
import { readArchive, writeArchive } from "./tar.ts";

export interface Entry {
  readonly name: string;
  readonly version: string;
  readonly filename: string;
  readonly sha256: string;
  /** As they are in the database. */
  readonly desc: string;
  readonly files: string;
}

export interface Database {
  /** Counts up with every one that is signed. pacman does not know of it. */
  readonly release: number;
  readonly entries: readonly Entry[];
}

const FIELDS: readonly (readonly [string, string])[] = [
  ["DESC", "pkgdesc"],
  ["GROUPS", "group"],
  ["CSIZE", ""],
  ["ISIZE", "size"],
  ["SHA256SUM", ""],
  ["URL", "url"],
  ["LICENSE", "license"],
  ["ARCH", "arch"],
  ["BUILDDATE", "builddate"],
  ["PACKAGER", "packager"],
  ["REPLACES", "replaces"],
  ["CONFLICTS", "conflict"],
  ["PROVIDES", "provides"],
  ["DEPENDS", "depend"],
  ["OPTDEPENDS", "optdepend"],
  ["MAKEDEPENDS", "makedepend"],
  ["CHECKDEPENDS", "checkdepend"],
];

/** The entry of a package, in the words and the order of repo-add. */
export function entryOf(made: PackageFile): Entry {
  const filename = basename(made.file);
  const own: Readonly<Record<string, string>> = {
    CSIZE: String(made.size),
    SHA256SUM: made.sha256,
  };
  const desc = [
    ["FILENAME", [filename]] as const,
    ["NAME", [made.name]] as const,
    ["BASE", made.info.get("pkgbase") ?? []] as const,
    ["VERSION", [made.version]] as const,
    ...FIELDS.map(([field, from]) => {
      const value = own[field];
      return [field, value === undefined ? (made.info.get(from) ?? []) : [value]] as const;
    }),
  ]
    .filter(([, values]) => values.some(Boolean))
    // A line that looks like the name of a field would be read as one.
    .map(([field, values]) => {
      if (values.some((value) => /^%.*%$/.test(value))) throw new Error(`${filename}: ${field}`);
      return `%${field}%\n${values.join("\n")}\n\n`;
    })
    .join("");
  return {
    name: made.name,
    version: made.version,
    filename,
    sha256: made.sha256,
    desc,
    files: `%FILES%\n${made.files.map((each) => `${each}\n`).join("")}`,
  };
}

/** The values of each field of a `desc`. */
export function readDesc(text: string): Map<string, readonly string[]> {
  const fields = new Map<string, readonly string[]>();
  for (const part of text.split("\n\n")) {
    if (!part) continue;
    const [head = "", ...values] = part.split("\n");
    const [, field] = /^%([A-Z0-9]+)%$/.exec(head) ?? [];
    if (!field || fields.has(field)) throw new Error(`The database has the field ${head}`);
    fields.set(field, values);
  }
  return fields;
}

const comment = (release: number) => `yore release ${String(release)}`;

async function texts(packed: Uint8Array) {
  const found = new Map<string, string>();
  const said = await readArchive([gunzipSync(packed)], ({ path, type }) => {
    if (type === "folder") return null;
    if (type !== "file" || found.has(path)) throw new Error(`The database has ${path}`);
    found.set(path, "");
    return (content) => found.set(path, content.toString("utf8"));
  });
  const [, release] = /^yore release (\d+)$/.exec(said) ?? [];
  if (!release) throw new Error("The database has no release number");
  return { found, release: Number(release) };
}

/** Reads the two of them, which have to say the same. */
export async function readDatabase(db: Uint8Array, files: Uint8Array): Promise<Database> {
  const short = await texts(db);
  const long = await texts(files);
  if (short.release !== long.release || long.found.size !== 2 * short.found.size)
    throw new Error("yore.db and yore.files are not of one release");
  const entries = [...short.found].map(([path, desc]): Entry => {
    const fields = readDesc(desc);
    const one = (field: string) => {
      const [value, ...more] = fields.get(field) ?? [];
      if (!value || more.length) throw new Error(`${path} has not one ${field}`);
      return value;
    };
    const [name, version] = [one("NAME"), one("VERSION")];
    const listed = long.found.get(`${name}-${version}/files`);
    if (path !== `${name}-${version}/desc` || long.found.get(path) !== desc || !listed)
      throw new Error(`${path} in the database is of ${name} ${version}`);
    return {
      name,
      version,
      filename: one("FILENAME"),
      sha256: one("SHA256SUM"),
      desc,
      files: listed,
    };
  });
  if (new Set(entries.map(({ name }) => name)).size !== entries.length)
    throw new Error("The database has a package twice");
  return { release: short.release, entries };
}

/** The two files of a database. */
export function writeDatabase({ release, entries }: Database): { db: Buffer; files: Buffer } {
  const packed = (withFiles: boolean) =>
    gzipSync(
      writeArchive(
        comment(release),
        entries.flatMap(({ name, version, desc, files }) => {
          const folder = `${name}-${version}/`;
          return [
            [folder, ""] as const,
            [`${folder}desc`, desc] as const,
            ...(withFiles ? [[`${folder}files`, files] as const] : []),
          ];
        }),
      ),
    );
  return { db: packed(false), files: packed(true) };
}

/** Which of two versions is newer, as pacman orders them (`vercmp`): above 0
 *  when it is `a`. */
export function compareVersions(a: string, b: string): number {
  const split = (version: string) => {
    const [, epoch = "0", rest = "", release = ""] =
      /^(?:(\d+):)?(.*?)(?:-([^-]*))?$/.exec(version) ?? [];
    return [epoch, rest, release] as const;
  };
  const one = split(a);
  const other = split(b);
  return (
    compareParts(one[0], other[0]) ||
    compareParts(one[1], other[1]) ||
    (one[2] && other[2] ? compareParts(one[2], other[2]) : 0)
  );
}

function compareParts(a: string, b: string): number {
  if (a === b) return 0;
  const parts = (text: string) => text.match(/\d+|[A-Za-z]+/g) ?? [];
  const one = parts(a);
  const other = parts(b);
  for (let at = 0; at < Math.max(one.length, other.length); at++) {
    const x = one[at];
    const y = other[at];
    // "1.0" is newer than "1.0beta", and older than "1.0.1".
    if (x === undefined) return /^\d/.test(y ?? "") ? -1 : 1;
    if (y === undefined) return /^\d/.test(x) ? 1 : -1;
    const digits = /^\d/.test(x);
    if (digits !== /^\d/.test(y)) return digits ? 1 : -1;
    const order = digits ? Number(BigInt(x) - BigInt(y)) : x < y ? -1 : x > y ? 1 : 0;
    if (order) return order;
  }
  return 0;
}
