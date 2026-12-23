// Which devices of Bluetooth the user has said yes to as something to type or
// point with. Everything else that comes over Bluetooth is not heard
// (yore-native's src/linux/display/strangers.rs), whoever paired it.
//
// Each user has a file in one folder, named by the user's number, an address a
// line. A session goes by its user's own and the administrator's (0), the login
// screen, which is nobody's session, by everybody's. The folder is anybody's to
// write in, as /var/tmp is (tmpfiles.d makes it), so a file counts only when it
// is its owner's.
//
// An empty folder is a computer where nobody was ever asked, and everything is
// heard as before. One that is gone or cannot be read is not: what was last
// read from it holds, and else nobody is on the list and all are asked about.
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

const FOLDER = "/var/lib/yore-keyboards";
const ADDRESS = /^([\dA-F]{2}:){5}[\dA-F]{2}$/;
const LARGEST = 64 * 1024;
const SETTLE_MS = 100;

export interface KeyboardList {
  /** Those that are let in; null as long as nobody has ever had a list. */
  addresses(): readonly string[] | null;
  /** Adds to the user's own, and makes one even of nothing. Throws where it
   *  cannot be kept. */
  add(addresses: readonly string[]): void;
  /** Takes one off the user's own. */
  remove(address: string): void;
  /** Calls when somebody's list changes, until the returned function runs. */
  follow(listener: () => void): () => void;
}

/** One user's; null for a file that is not the user's own. Throws for one that
 *  cannot be made out. */
function readFile(path: string, owner: number): readonly string[] | null {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const about = fstatSync(file);
    if (!about.isFile() || about.uid !== owner) return null;
    if (about.size > LARGEST) throw new Error("too long");
    const lines = readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.trim().toUpperCase())
      .filter(Boolean);
    if (!lines.every((line) => ADDRESS.test(line))) throw new Error("not a list of addresses");
    return lines;
  } finally {
    closeSync(file);
  }
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error ? error.code : undefined;

export function openKeyboardList(
  options: {
    readonly folder?: string;
    readonly uid?: number;
    /** For the login screen: whoever logs in may type on theirs. */
    readonly everybodys?: boolean;
  } = {},
): KeyboardList {
  const { folder = FOLDER, uid = userInfo().uid, everybodys = false } = options;
  const own = String(uid);
  /** What each file said when it could last be read. */
  const last = new Map<string, readonly string[]>();
  /** Somebody had a list since this started: without it nothing is heard. */
  let wasAsked = false;
  const readOne = (name: string): readonly string[] => {
    try {
      const list = readFile(join(folder, name), Number(name));
      if (list) last.set(name, list);
      else last.delete(name);
    } catch (error) {
      // ELOOP: a link in its place.
      if (["ENOENT", "ELOOP"].includes(String(codeOf(error)))) last.delete(name);
      else console.warn(`[bluetooth] ${folder}/${name} cannot be read:`, String(error));
    }
    return last.get(name) ?? [];
  };
  const write = (addresses: readonly string[]) => {
    const next = join(folder, `.${own}.${String(process.pid)}`);
    rmSync(next, { force: true });
    writeFileSync(next, addresses.map((each) => `${each}\n`).join(""), {
      mode: 0o644,
      flag: "wx",
    });
    renameSync(next, join(folder, own));
    last.set(own, addresses);
    wasAsked = true;
  };
  return {
    addresses() {
      let names: string[];
      try {
        names = readdirSync(folder).filter((name) => /^\d+$/.test(name));
        if (names.length) wasAsked = true;
        if (!wasAsked) return null;
        for (const name of last.keys()) if (!names.includes(name)) last.delete(name);
      } catch (error) {
        console.warn("[bluetooth] the lists of keyboards cannot be read:", String(error));
        return [...new Set([...last.values()].flat())].sort();
      }
      const mine = everybodys ? names : names.filter((name) => name === own || name === "0");
      return [...new Set(mine.flatMap(readOne))].sort();
    },
    add(addresses) {
      const more = addresses.map((each) => each.toUpperCase()).filter((each) => ADDRESS.test(each));
      // Written even when it has them all: a list of nothing is one too, and
      // one that could not be read is whole again.
      write([...new Set([...readOne(own), ...more])]);
    },
    remove(address) {
      const has = readOne(own);
      const left = has.filter((each) => each !== address.toUpperCase());
      if (left.length < has.length) write(left);
    },
    follow(listener) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const watcher = watch(folder, { persistent: false }, () => {
          timer ??= setTimeout(() => {
            timer = null;
            listener();
          }, SETTLE_MS);
        });
        watcher.on("error", (error) => {
          console.warn("[bluetooth] the list of keyboards is not followed:", String(error));
        });
        return () => {
          watcher.close();
          if (timer) clearTimeout(timer);
        };
      } catch (error) {
        console.warn("[bluetooth] the list of keyboards is not followed:", String(error));
        return () => {};
      }
    },
  };
}
