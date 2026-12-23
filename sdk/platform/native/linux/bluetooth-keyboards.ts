// Which devices of Bluetooth the user has said yes to as something to type or
// point with. Everything else that comes over Bluetooth is not heard
// (yore-native's src/linux/display/strangers.rs), whoever paired it.
//
// The devices are the computer's, and the login screen is nobody's session, so
// each user adds to one folder: a file named by the user's number, an address
// a line. The folder is anybody's to write in, as /var/tmp is (tmpfiles.d
// makes it), so a file counts only when it is its owner's.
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
  /** Everybody's; null as long as nobody has a list. */
  addresses(): readonly string[] | null;
  /** Adds to the user's own, and makes one even of nothing. Throws where it
   *  cannot be kept. */
  add(addresses: readonly string[]): void;
  /** Takes one off the user's own. */
  remove(address: string): void;
  /** Calls when somebody's list changes, until the returned function runs. */
  follow(listener: () => void): () => void;
}

/** One user's, null where there is none that counts. One that cannot be made
 *  out allows nothing. */
function readOwn(folder: string, name: string): readonly string[] | null {
  let file: number;
  try {
    file = openSync(
      join(folder, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  try {
    const { uid, size } = fstatSync(file);
    if (!fstatSync(file).isFile() || uid !== Number(name)) return null;
    if (size > LARGEST) return [];
    return readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.trim().toUpperCase())
      .filter((line) => ADDRESS.test(line));
  } catch {
    return [];
  } finally {
    closeSync(file);
  }
}

export function openKeyboardList(
  options: { readonly folder?: string; readonly uid?: number } = {},
): KeyboardList {
  const { folder = FOLDER, uid = userInfo().uid } = options;
  const own = String(uid);
  const write = (addresses: readonly string[]) => {
    const next = join(folder, `.${own}.${String(process.pid)}`);
    rmSync(next, { force: true });
    writeFileSync(next, addresses.map((each) => `${each}\n`).join(""), {
      mode: 0o644,
      flag: "wx",
    });
    renameSync(next, join(folder, own));
  };
  return {
    addresses() {
      let names: string[];
      try {
        names = readdirSync(folder).filter((name) => /^\d+$/.test(name));
      } catch {
        return null;
      }
      const lists = names.flatMap((name) => {
        const list = readOwn(folder, name);
        return list ? [list] : [];
      });
      return lists.length ? [...new Set(lists.flat())].sort() : null;
    },
    add(addresses) {
      const has = readOwn(folder, own);
      const more = addresses.map((each) => each.toUpperCase()).filter((each) => ADDRESS.test(each));
      const all = new Set([...(has ?? []), ...more]);
      if (!has || all.size > has.length) write([...all]);
    },
    remove(address) {
      const has = readOwn(folder, own);
      const left = has?.filter((each) => each !== address.toUpperCase());
      if (has && left && left.length < has.length) write(left);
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
