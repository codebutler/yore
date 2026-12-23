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
// A user who has no list was never asked, and everything is heard as before.
// A list that is there and cannot be read is another matter: what was last read
// from it holds, and else nobody is on it and all are asked about.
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
  /** Those that are let in; null when nobody was ever asked. */
  addresses(): readonly string[] | null;
  /** Adds to the user's own, and makes one even of nothing. Throws where it
   *  cannot be kept. */
  add(addresses: readonly string[]): void;
  /** Takes one off the user's own. */
  remove(address: string): void;
  /** Calls when the user's own changes, until the returned function runs. */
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
    readonly shared?: string;
  } = {},
): KeyboardList {
  const {
    home = homedir(),
    file = join(configFolder(), "yore/bluetooth-keyboards"),
    administrators = ADMINISTRATORS,
    shared = SHARED,
  } = options;
  const { uid } = userInfo();
  const read = createReader();
  let before: readonly string[] = [];
  /** There was a list since this started: without it nothing is heard. */
  let wasAsked = false;
  /** Leaves the login screen what the list says now. */
  const share = (addresses: readonly string[]) => {
    try {
      write(join(shared, String(uid)), addresses, 0o644);
    } catch (error) {
      console.warn("[bluetooth] the login screen will ask about each keyboard:", String(error));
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
      // Its disk is not there: that is no user who was never asked.
      if (!existsSync(home)) return before;
      const own = read(file, uid);
      if (own) wasAsked = true;
      if (!wasAsked) return null;
      return (before = merged([own ?? [], read(administrators, 0) ?? []]));
    },
    add(addresses) {
      const has = read(file, uid);
      const more = addresses.map((each) => each.toUpperCase()).filter((each) => ADDRESS.test(each));
      const all = merged([has ?? [], more]);
      if (!has || all.length > has.length) keep(all);
      share(all);
    },
    remove(address) {
      const has = read(file, uid) ?? [];
      const left = has.filter((each) => each !== address.toUpperCase());
      if (left.length === has.length) return;
      keep(left);
      share(left);
    },
    follow(listener) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const watcher = watch(dirname(file), { persistent: false }, (_event, name) => {
          if (name !== null && name !== basename(file)) return;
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

/** What the users of the computer left the login screen, which keeps nothing
 *  of its own. Files of other names are not looked at, however many. */
export function openLoginKeyboardList(options: {
  /** The numbers of those who can log in; null until they are known. */
  readonly users: () => readonly number[] | null;
  readonly shared?: string;
}): KeyboardList {
  const { users, shared = SHARED } = options;
  const read = createReader();
  return {
    addresses() {
      const asked = users()?.slice(0, MOST_USERS) ?? [];
      if (!asked.length || !existsSync(shared)) return [];
      const lists = asked.map((uid) => read(join(shared, String(uid)), uid));
      return lists.every((each) => each === null) ? null : merged(lists.map((each) => each ?? []));
    },
    add() {
      throw new Error("The login screen keeps no list");
    },
    remove() {},
    follow: () => () => {},
  };
}
