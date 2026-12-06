// volume-ids.ts — the guest's numbers for Yore's files, kept across sessions.
//
// A Mac names a file by a 32-bit id (FSRefs, aliases, Open Recent, /.vol
// paths) and expects it to survive renames and sessions, and never to name
// another file. YoreFS ids are UUIDs, so this map gives each one a number the
// first time the guest sees it and never gives that number out again.
//
// The map is precious: aliases in the guest's overlay hold its numbers, so a
// map rebuilt from scratch would point them at other files. Only a map that
// does not exist yet starts empty. One that cannot be read or parsed is left
// alone: the session gets numbers from a separate range (SESSION_FIRST up),
// stable for the session only, and nothing is written over the saved map.
//
// Saves are debounced; flush() writes now (the app calls it at quit and when
// the page is hidden). Pure: the storage is injected (volume-ids.test.ts).

/** Ids below are HFS+'s own (the root is 2). */
export const FIRST_ID = 16;
/** Ids from here are for one session (the saved map could not be read). */
export const SESSION_FIRST = 0x8000_0000;
/** The guest's ids end here (the kernel keeps the rest). */
export const LAST_ID = 0xffff_0000;

/** Where the map is kept. */
export interface IdStore {
  /** The saved text, or null when nothing is saved yet; throws when it can't be read. */
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

/** The map, once loaded. */
export interface IdMap {
  /** The number for `key`, made now if it has none. */
  idFor(key: string): number;
  /** The key a number was given to, or null. */
  keyOf(id: number): string | null;
  /** Lets a key's number go (its file is gone); the number is never reused. */
  forget(key: string): void;
  /** Every key with a number. */
  keys(): string[];
  /** Whether numbers are saved (false: the saved map was unreadable). */
  readonly persistent: boolean;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) ? v : null;

/** The map kept in `store`, saved `saveDelayMs` after a change. */
export function createIdMap(store: IdStore, saveDelayMs = 500) {
  let loading: Promise<IdMap> | null = null;
  const byKey = new Map<string, number>();
  const byId = new Map<number, string>();
  let next = FIRST_ID;
  let persistent = true;
  let dirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> = Promise.resolve();

  function parse(text: string): void {
    const value: unknown = JSON.parse(text);
    if (
      !value ||
      typeof value !== "object" ||
      !("ids" in value) ||
      !value.ids ||
      typeof value.ids !== "object"
    )
      throw new Error("not a volume id map");
    for (const [key, raw] of Object.entries(value.ids)) {
      const id = num(raw);
      if (id === null || id < FIRST_ID || id >= SESSION_FIRST) continue;
      byKey.set(key, id);
      byId.set(id, key);
      if (id >= next) next = id + 1;
    }
    const saved = "next" in value ? num(value.next) : null;
    if (saved !== null && saved > next && saved < SESSION_FIRST) next = saved;
  }

  async function load(): Promise<IdMap> {
    try {
      const text = await store.read();
      if (text !== null) parse(text);
    } catch (error) {
      persistent = false;
      byKey.clear();
      byId.clear();
      next = SESSION_FIRST;
      console.warn(
        "[champagne] the volume's file ids can't be read; this session's are its own:",
        error,
      );
    }
    return map;
  }

  function schedule(): void {
    dirty = true;
    if (!persistent || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, saveDelayMs);
  }

  function flush(): Promise<void> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!dirty || !persistent) return saving;
    dirty = false;
    const text = JSON.stringify({ version: 1, next, ids: Object.fromEntries(byKey) });
    saving = saving.then(() =>
      store.write(text).catch((error: unknown) => {
        dirty = true;
        console.warn("[champagne] could not save the volume's file ids:", error);
      }),
    );
    return saving;
  }

  const map: IdMap = {
    idFor(key) {
      let id = byKey.get(key);
      if (id === undefined) {
        const limit = persistent ? SESSION_FIRST : LAST_ID;
        if (next >= limit) throw new Error("out of file ids");
        id = next++;
        byKey.set(key, id);
        byId.set(id, key);
        schedule();
      }
      return id;
    },
    keyOf: (id) => byId.get(id) ?? null,
    forget(key) {
      const id = byKey.get(key);
      if (id === undefined) return;
      byKey.delete(key);
      byId.delete(id);
      schedule();
    },
    keys: () => [...byKey.keys()],
    get persistent() {
      return persistent;
    },
  };

  return {
    /** The map, loaded on first use. */
    ready: (): Promise<IdMap> => (loading ??= load()),
    /** Writes pending changes now. */
    flush,
  };
}
