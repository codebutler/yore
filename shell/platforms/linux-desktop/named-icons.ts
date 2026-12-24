// The pictures of the icons that programs name. One on a file system that may
// never answer (an AppImage's own, a server's) is read aside, within a time;
// what did not answer is not asked again until its program starts anew.
import { FAR, type IconTheme } from "../../../sdk/platform/native/linux/icon-theme.ts";
import { readPictureFile } from "../../../sdk/platform/native/linux/pictures-apart.ts";

/** How long a picture that is far may take. */
const LIMIT_MS = 2000;
/** How many one program may have asked for at once: each that never answers
 *  keeps a thread. */
const AT_ONCE = 2;

export interface NamedIcon {
  readonly file: string;
  readonly bytes: Uint8Array;
}

export interface NamedIcons {
  /** The picture of icon `name`, as `program` names it; null: there is none,
   *  or it did not come in time. */
  read(program: string, name: string, size: number, folder?: string): Promise<NamedIcon | null>;
  /** `program` starts anew, or is gone: its pictures may be asked for again. */
  forget(program: string): void;
}

interface Asker {
  /** Those that wait for an answer, or for their turn. */
  readonly waiting: Map<string, Promise<NamedIcon | null>>;
  readonly silent: Set<string>;
  /** How many of its two places are taken. */
  busy: number;
  /** Each gives the place that became free to the next. */
  readonly turns: (() => void)[];
}

export function createNamedIcons(
  icons: Pick<IconTheme, "find" | "findAside">,
  options: {
    readonly read?: (path: string) => Promise<Uint8Array>;
    readonly limitMs?: number;
  } = {},
): NamedIcons {
  const { read = readPictureFile, limitMs = LIMIT_MS } = options;
  const askers = new Map<string, Asker>();

  const aside = async (
    asker: Asker,
    key: string,
    search: (ended: AbortSignal) => Promise<NamedIcon | null>,
  ): Promise<NamedIcon | null> => {
    const ended = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<"late">((resolve) => {
      timer = setTimeout(() => {
        ended.abort();
        resolve("late");
      }, limitMs);
    });
    const work = async () => {
      if (asker.busy < AT_ONCE) asker.busy++;
      else await new Promise<void>((turn) => asker.turns.push(turn));
      try {
        return ended.signal.aborted ? null : await search(ended.signal);
      } finally {
        // (One that never answers keeps its place.)
        const next = asker.turns.shift();
        if (next) next();
        else asker.busy--;
      }
    };
    try {
      const found = await Promise.race([work().catch(() => null), limit]);
      if (found !== "late") return found;
      asker.silent.add(key);
      console.warn(`[linux-desktop] the icon ${key} does not answer`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    async read(program, name, size, folder = "") {
      const near = icons.find(name, size, folder);
      if (near === null) return null;
      if (near !== FAR) return { file: near, bytes: await read(near) };
      let asker = askers.get(program);
      if (!asker)
        askers.set(
          program,
          (asker = { waiting: new Map(), silent: new Set(), busy: 0, turns: [] }),
        );
      const { waiting, silent } = asker;
      const key = name.startsWith("/") ? name : `${folder}/${name}`;
      if (silent.has(key)) return null;
      let picture = waiting.get(key);
      if (!picture) {
        picture = aside(asker, key, async (ended) => {
          const file = await icons.findAside(name, size, folder, ended);
          return file === null || ended.aborted ? null : { file, bytes: await read(file) };
        }).finally(() => waiting.delete(key));
        waiting.set(key, picture);
      }
      return picture;
    },
    forget(program) {
      const asker = askers.get(program);
      if (!asker) return;
      // What still waits for an answer keeps its place in the new start, too.
      if (asker.busy || asker.waiting.size) asker.silent.clear();
      else askers.delete(program);
    },
  };
}
