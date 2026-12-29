// What a login keeps for itself beside another one of the same user: whether
// its screen is locked, and whether its programs were started. It is in a
// folder that yore-session makes at each login and names in `YORE_SESSION`; a
// desktop that crashed and is started again finds it there.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  watch,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

/** How yore-session's folders begin. */
const LOGIN = "session-";
const OPEN = "open";
const LOCKED = "locked";

/** Says beyond a crash whether the screen is locked. */
export interface LockMark {
  /** Whether a desktop before this one may have been locked when it ended:
   *  only one that surely was not says no. */
  wasLocked(): boolean;
  set(locked: boolean): void;
}

export interface OwnLogin {
  readonly lock: LockMark;
  /** Whether the login's programs are still to start. From now on they are not. */
  begin(): boolean;
  /** They ended: the next desktop starts them as a login does. */
  programsEnded(): void;
  /** Calls `left` each time another login of the user's has ended. */
  onOtherLeft(left: () => void): () => void;
}

/** `given` is `YORE_SESSION`. Without it nobody said that the screen was open
 *  when the login began (a desktop started by hand, or by the yore-session of
 *  a version before an update): then only a mark says it was locked. */
export function openLogin(runtime: string, given: string | undefined): OwnLogin {
  const all = join(runtime, "yore");
  const folder = given || all;
  const mark = join(folder, "locked");
  const begun = join(folder, "begun");
  const make = () => {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  };
  const others = () => {
    try {
      return readdirSync(all).some((name) => name.startsWith(LOGIN));
    } catch {
      return false;
    }
  };
  const lock: LockMark = {
    wasLocked() {
      if (!given && !existsSync(mark)) return false;
      try {
        return readFileSync(mark, "utf8").trim() !== OPEN;
      } catch (error) {
        console.warn("[lock] nothing says whether the screen was locked, so it is:", String(error));
        return true;
      }
    },
    set(locked) {
      try {
        if (!locked && !given) {
          rmSync(mark, { force: true });
          return;
        }
        make();
        writeFileSync(mark, locked ? LOCKED : OPEN);
      } catch (error) {
        console.warn("[lock] nothing says whether the screen is locked:", String(error));
        if (!locked) return;
        // An old "open" must not stay. With no file it counts as locked.
        try {
          rmSync(mark, { force: true });
        } catch (failure) {
          console.warn("[lock] after a crash it may open:", String(failure));
        }
      }
    },
  };
  return {
    lock,
    begin() {
      // One started by hand beside a login has that one's programs.
      const first = !existsSync(begun) && (!!given || !others());
      make();
      writeFileSync(begun, "");
      return first;
    },
    programsEnded() {
      rmSync(begun, { force: true });
    },
    onOtherLeft(left) {
      try {
        const watcher = watch(all, (_event, name) => {
          if (name?.startsWith(LOGIN) && !existsSync(join(all, name))) left();
        });
        watcher.on("error", (error) => {
          console.warn("[linux-desktop] other logins are not followed:", String(error));
        });
        return () => {
          watcher.close();
        };
      } catch (error) {
        console.warn("[linux-desktop] other logins are not followed:", String(error));
        return () => {};
      }
    },
  };
}
