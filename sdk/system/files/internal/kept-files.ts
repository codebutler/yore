// Yore's own settings, key and records, closed to the file system.
//
// A standalone app and its programs reach the computer's real files through
// one file system (real-file-system.ts). Yore's own databases lie beside the
// apps' data folders there: the system preferences with every switch that lets
// somebody in, the identity's private key, the answers the user gave to
// permission questions, and the settings of each app. A program that could
// write or read them would need none of the questions the services ask. So no
// one reads or changes them as files, whoever asks; Yore opens them itself,
// and not through here.
//
// A path is judged by the real place it leads to, not by how it is spelled. A
// listing may still show that the files are there.
import { YoreError } from "../../../std/errors.ts";
import type { RealFileOperations } from "../../../platform/real-files.ts";

/** Two spellings of one name (a volume may not tell case, nor how an accent
 *  is written) as one text. */
const folded = (path: string): string => path.normalize("NFC").toLowerCase();

/** What of `place` Yore keeps for itself: `kept` is one of its own files or
 *  folders (or in one), `holds` a folder they are in, and null neither.
 *  `appDataRoot` is the folder of the apps' data folders; in it, everything
 *  but those is Yore's: the databases and what SQLite writes beside them, and
 *  the settings of each app. Both are real places. */
export function keptPlace(appDataRoot: string, place: string): "kept" | "holds" | null {
  const root = folded(appDataRoot);
  const at = folded(place);
  if (at === root || root.startsWith(at.endsWith("/") ? at : `${at}/`)) return "holds";
  if (!at.startsWith(`${root}/`)) return null;
  const first = at.slice(root.length + 1).split("/", 1)[0] ?? "";
  return first === "profiles" || first.includes(".sqlite3") ? "kept" : null;
}

export interface KeptFiles {
  /** The operations, refusing what would read or change what Yore keeps. */
  readonly ops: RealFileOperations;
  /** Refuses `path` when it is one of the kept files, or a folder with them
   *  in it: before a whole folder is moved, copied or removed. */
  whole(path: string): Promise<void>;
}

/** What of the operations is passed on as it is: it says that an item is there
 *  and where it is, and nothing of what is in it. */
type Untouched =
  | "stat"
  | "realPath"
  | "placeOf"
  | "pathOfInode"
  | "pathNeedsHold"
  | "homeDirectory"
  | "watch";
/** Every other one, optional ones too: a new operation does not compile until
 *  it is judged below, or named above. */
type Judged = {
  [Name in Exclude<keyof RealFileOperations, Untouched>]: RealFileOperations[Name];
};

export function keepYoreFiles(ops: RealFileOperations, appDataRoot: string): KeptFiles {
  const judge = async (path: string, itself?: boolean) =>
    keptPlace(await ops.placeOf(appDataRoot), await ops.placeOf(path, itself));
  const refused = (path: string) =>
    new YoreError(`EACCES: ${path} is Yore's own, and not open to programs`, "EACCES");
  /** `path` is read, written or made. */
  const open = async (path: string) => {
    if ((await judge(path)) === "kept") throw refused(path);
  };
  const whole = async (path: string) => {
    if ((await judge(path, true)) !== null) throw refused(path);
  };
  const { attributes } = ops;
  const judged: Judged = {
    attributes: attributes && {
      ...attributes,
      async set(path, name, value) {
        await open(path);
        await attributes.set(path, name, value);
      },
      async remove(path, name) {
        await open(path);
        await attributes.remove(path, name);
      },
    },
    async list(path) {
      await open(path);
      return ops.list(path);
    },
    async read(path) {
      await open(path);
      return ops.read(path);
    },
    async readAt(path, offset, length) {
      await open(path);
      return ops.readAt(path, offset, length);
    },
    async write(path, bytes) {
      await open(path);
      await ops.write(path, bytes);
    },
    async append(path, bytes) {
      await open(path);
      await ops.append(path, bytes);
    },
    async mkdir(path, recursive) {
      await open(path);
      await ops.mkdir(path, recursive);
    },
    async move(from, to, options) {
      await whole(from);
      await open(to);
      // What has the new name is taken away.
      if (options?.overwrite) await whole(to);
      await ops.move(from, to, options);
    },
    async copy(from, to) {
      await open(from);
      await whole(from);
      await open(to);
      await ops.copy(from, to);
    },
    async remove(path) {
      await whole(path);
      await ops.remove(path);
    },
    link: ops.link
      ? async (path, target) => {
          await open(path);
          await ops.link?.(path, target);
        }
      : undefined,
    hold: ops.hold
      ? async (path) => ((await judge(path)) === "kept" ? null : ((await ops.hold?.(path)) ?? null))
      : undefined,
    isWritable: async (path) => (await judge(path)) !== "kept" && ops.isWritable(path),
  };
  return { whole, ops: { ...ops, ...judged } };
}
