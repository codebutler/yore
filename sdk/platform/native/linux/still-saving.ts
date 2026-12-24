// What Yore's programs are still saving, so that a session does not end under
// it. A program says it in a file of its own while it goes on, with a window or
// without; the desktop reads them when the session is to end.
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { isRecord } from "../../../std/record.ts";
import { writePrivately } from "./folder-sharing.ts";
import { isRunning } from "./scopes.ts";

export interface SavingProgram {
  readonly pid: number;
  /** The program, as the user knows it. */
  readonly label: string;
  /** What it saves, as the user is told it. */
  readonly file: string;
  /** It is an app: told to end, it ends once all is saved. */
  readonly isApp: boolean;
}

/** Runs `work`, which saves the file at `path`. */
export type WhileSaving = <T>(path: string, work: () => Promise<T>) => Promise<T>;

const folderIn = (runtime: string) => join(runtime, "yore/saving");
const LOOK_MS = 250;
/** How often in a row nothing is saved before that is said: a copy is many
 *  short saves. */
const QUIET_LOOKS = 4;

/** When process `pid` began: another may have its number later. */
function startOf(pid: number): string {
  try {
    const line = readFileSync(`/proc/${String(pid)}/stat`, "utf8");
    return line.slice(line.lastIndexOf(")") + 2).split(" ")[19] ?? "";
  } catch {
    return "";
  }
}

/** Says what this process still saves. */
export class StillSaving {
  readonly #file: string;
  readonly #under = new Map<unknown, string>();
  #said: string | null = null;
  #quiet = 0;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    runtime: string,
    readonly program: { readonly label: string; readonly isApp?: boolean },
  ) {
    this.#file = join(folderIn(runtime), String(process.pid));
  }

  /** `what` saves `file` from now on; null once it does not. */
  set(what: unknown, file: string | null): void {
    if (file === null) this.#under.delete(what);
    else this.#under.set(what, file);
    if (!this.#under.size || this.#timer) return;
    this.#look();
    this.#timer = setInterval(() => {
      this.#look();
    }, LOOK_MS);
    this.#timer.unref();
  }

  readonly during: WhileSaving = async (path, work) => {
    const what = {};
    this.set(what, `“${basename(path)}”`);
    try {
      return await work();
    } finally {
      this.set(what, null);
    }
  };

  /** Resolves when nothing is saved any more, or after `ms`. */
  async settled(ms: number): Promise<void> {
    const late = performance.now() + ms;
    do {
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (this.#under.size && performance.now() < late);
  }

  #look(): void {
    const [file = null] = this.#under.values();
    this.#quiet = file === null ? this.#quiet + 1 : 0;
    if (file === null) {
      if (this.#quiet < QUIET_LOOKS) return;
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
    if (file === this.#said) return;
    this.#said = file;
    // (No save fails for it.)
    try {
      const { label, isApp = false } = this.program;
      if (file === null) rmSync(this.#file, { force: true });
      else writePrivately(this.#file, { label, file, isApp, start: startOf(process.pid) });
    } catch (error) {
      console.warn("[still-saving] it could not be said:", String(error));
    }
  }
}

/** The programs that are saving something now. */
export function stillSaving(runtime: string): SavingProgram[] {
  const folder = folderIn(runtime);
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => /^\d+$/.test(name));
  } catch {
    // Nobody has saved anything.
    return [];
  }
  return names.flatMap((name) => {
    try {
      const said: unknown = JSON.parse(readFileSync(join(folder, name), "utf8"));
      const pid = Number(name);
      if (!isRecord(said) || !isRunning(pid) || said["start"] !== startOf(pid)) return [];
      const { label, file, isApp } = said;
      if (typeof label !== "string" || typeof file !== "string") return [];
      return [{ pid, label, file, isApp: isApp === true }];
    } catch {
      // It has just saved it.
      return [];
    }
  });
}
