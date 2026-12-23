// Which devices of Bluetooth the user has said yes to as something to type or
// point with. Everything else that comes over Bluetooth is not heard
// (yore-native's src/linux/display/strangers.rs), whoever paired it.
//
// The list is a file in the user's home, an address a line, and a session goes
// by it and by the administrator's (`/etc/yore/bluetooth-keyboards`). The login
// screen can read nobody's home, so each user leaves it a copy in a folder
// anybody may write to, as /var/tmp is (tmpfiles.d makes it). There a file
// counts only when it is its owner's, and only the login screen reads it.
//
// In a session with neither list nobody was ever asked, and everything is heard
// as before. A list that is there and cannot be read is another matter: what was
// last read from it holds, and else nobody is on it and all are asked about. The
// login screen lets in what it can read and never everything: the number on the
// screen is everybody's way in there.
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";

const SHARED = "/var/lib/yore-keyboards";
const ADMINISTRATORS = "/etc/yore/bluetooth-keyboards";
const ADDRESS = /^([\dA-F]{2}:){5}[\dA-F]{2}$/;
/** Of one file, and how many the login screen opens. */
const LARGEST = 16 * 1024;
const MOST_USERS = 64;
const SETTLE_MS = 100;

export interface KeyboardList {
  /** Those that are let in; null, in a session only, when nobody was ever
   *  asked. */
  addresses(): readonly string[] | null;
  /** Adds to the user's own, and makes one even of nothing. Throws where it
   *  cannot be kept. */
  add(addresses: readonly string[]): void;
  /** Takes one off the user's own, and off the login screen's copy whatever
   *  the user's own says. Throws where it is still on either. */
  remove(address: string): void;
  /** Calls when the user's own changes, until the returned function runs. The
   *  login screen's copy is kept the same meanwhile. */
  follow(listener: () => void): () => void;
}

/** Throws for a file that cannot be made out or is not `owner`'s. */
function readFile(path: string, owner: number): readonly string[] {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const about = fstatSync(file);
    if (!about.isFile() || about.uid !== owner) throw new Error("not its owner's");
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

/** Reads files and remembers what each said when it could last be read; null
 *  for one that is not there. */
function createReader() {
  const last = new Map<string, readonly string[]>();
  return (path: string, owner: number): readonly string[] | null => {
    try {
      const list = readFile(path, owner);
      last.set(path, list);
      return list;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        last.delete(path);
        return null;
      }
      console.warn(`[bluetooth] ${path} cannot be read:`, String(error));
      return last.get(path) ?? [];
    }
  };
}

const merged = (lists: readonly (readonly string[])[]) => [...new Set(lists.flat())].sort();

function write(path: string, addresses: readonly string[], mode: number) {
  const next = join(dirname(path), `.${randomUUID()}`);
  try {
    writeFileSync(next, addresses.map((each) => `${each}\n`).join(""), { mode, flag: "wx" });
    renameSync(next, path);
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

const configFolder = () => {
  const config = process.env["XDG_CONFIG_HOME"];
  return config?.startsWith("/") ? config : join(homedir(), ".config");
};

/** The user's own. */
export function openKeyboardList(
  options: {
    readonly home?: string;
    readonly file?: string;
    readonly administrators?: string;
    /** The number of the administrator. */
    readonly root?: number;
    readonly shared?: string;
  } = {},
): KeyboardList {
  const {
    home = homedir(),
    file = join(configFolder(), "yore/bluetooth-keyboards"),
    administrators = ADMINISTRATORS,
    root = 0,
    shared = SHARED,
  } = options;
  const { uid } = userInfo();
  const copy = join(shared, String(uid));
  const read = createReader();
  /** What the user's own said when their home was last there. */
  let before: readonly string[] = [];
  /** There was a list since this started: from then on not everything is
   *  heard, should it go. */
  let wasAsked = false;
  /** Leaves the login screen what the list says now, or nothing: it asks about
   *  each then. Throws where it still finds one there that is on it no more. */
  const share = (addresses: readonly string[]) => {
    try {
      write(copy, addresses, 0o644);
      return;
    } catch (error) {
      console.warn("[bluetooth] the login screen will ask about each keyboard:", String(error));
    }
    let left: readonly string[] = [];
    try {
      rmSync(copy, { force: true });
    } catch {
      try {
        left = readFile(copy, uid);
      } catch {
        // What is there is not this user's list, and the login screen takes it
        // for none either.
      }
    }
    if (left.some((each) => !addresses.includes(each)))
      throw new Error(`${copy} is out of date and cannot be changed`);
  };
  /** As `share`, where nobody waits for it. */
  const shareQuietly = (addresses: readonly string[]) => {
    try {
      share(addresses);
    } catch (error) {
      console.error("[bluetooth]", String(error));
    }
  };
  const keep = (addresses: readonly string[]) => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    write(file, addresses, 0o600);
    // Known from now on, should it be damaged later.
    read(file, uid);
    wasAsked = true;
  };
  return {
    addresses() {
      const isHome = existsSync(home);
      const own = isHome ? read(file, uid) : null;
      const everybodys = read(administrators, root);
      if (own || everybodys) wasAsked = true;
      if (isHome) before = own ?? [];
      // With its disk not there it is no user who was never asked.
      return wasAsked || !isHome ? merged([before, everybodys ?? []]) : null;
    },
    add(addresses) {
      const has = read(file, uid);
      const more = addresses.map((each) => each.toUpperCase()).filter((each) => ADDRESS.test(each));
      const all = merged([has ?? [], more]);
      if (!has || all.length > has.length) keep(all);
      shareQuietly(all);
    },
    remove(address) {
      const has = read(file, uid) ?? [];
      const left = has.filter((each) => each !== address.toUpperCase());
      try {
        if (left.length < has.length) keep(left);
      } finally {
        share(left);
      }
    },
    follow(listener) {
      const copyIt = () => {
        // A home that went away says nothing about its list.
        if (existsSync(home)) shareQuietly(read(file, uid) ?? []);
      };
      // It may have been changed while nobody followed it.
      copyIt();
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const watcher = watch(dirname(file), { persistent: false }, (_event, name) => {
          if (name !== null && name !== basename(file)) return;
          timer ??= setTimeout(() => {
            timer = null;
            copyIt();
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

/** What the users of the computer left the login screen, which keeps nothing
 *  of its own, and the administrator's. It is never null: whatever is missing
 *  or cannot be read, those that are on no list are asked about. Files of other
 *  names are not looked at, however many. */
export function openLoginKeyboardList(options: {
  /** The numbers of those who can log in; null until they are known. */
  readonly users: () => readonly number[] | null;
  readonly administrators?: string;
  /** The number of the administrator. */
  readonly root?: number;
  readonly shared?: string;
}): KeyboardList {
  const { users, administrators = ADMINISTRATORS, root = 0, shared = SHARED } = options;
  const read = createReader();
  return {
    addresses() {
      const lists = (users()?.slice(0, MOST_USERS) ?? []).map((uid) =>
        read(join(shared, String(uid)), uid),
      );
      return merged([read(administrators, root), ...lists].map((each) => each ?? []));
    },
    add() {
      throw new Error("The login screen keeps no list");
    },
    remove() {},
    follow: () => () => {},
  };
}
