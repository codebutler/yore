// How a file opened with a droplet reaches its script: as data. The runner
// calls `Main.onOpen` in source that never changes with the file; the path is
// the answer to a host call that source makes. A file's name is whatever the
// person who made the file chose, so it is never written into source.

const OPENED = "droplet.opened";

/** What a droplet's console calls the call. */
export const ON_OPEN = "Main.onOpen(path)";

export interface OpenedFiles {
  /** The host method the call asks (createVM's `methods`). */
  readonly methods: Readonly<Record<string, (arg: string) => string>>;
  /** Source that calls the script's `Main.onOpen` with `path`, once. */
  call(path: string): string;
}

export function openedFiles(): OpenedFiles {
  const waiting = new Map<number, string>();
  let last = 0;
  return {
    methods: {
      [OPENED](arg) {
        const ticket: unknown = JSON.parse(arg);
        const path = typeof ticket === "number" ? waiting.get(ticket) : undefined;
        if (path === undefined) throw new Error("No file is being opened.");
        waiting.delete(ticket as number);
        return JSON.stringify(path);
      },
    },
    call(path) {
      waiting.set(++last, path);
      return `Main.onOpen(Host.callJSON("${OPENED}", ${String(last)}))`;
    },
  };
}
