// User-saved Surf links. One shared signal keeps every Surf window in sync;
// app preferences keep the list across launches.
//
// DEFAULT_BOOKMARKS are the links Surf ships with. Each names the version
// that introduced it: a profile gains only the defaults newer than the last
// version it saw (the `bookmarkDefaults` pref), so a default the user
// removed stays removed and a later default still reaches old profiles.

import { isUnknownArray } from "../../sdk/std/array.ts";
import { signal, type ReadSignal } from "../../sdk/std/signal.ts";
import { getAppValue, setAppValue } from "../../sdk/system/prefs.ts";

export interface SurfBookmark {
  readonly url: string;
  readonly title: string;
}

export interface SurfBookmarks {
  readonly entries: ReadSignal<readonly SurfBookmark[]>;
  save(url: string, title: string): void;
  remove(url: string): void;
}

export interface DefaultBookmark extends SurfBookmark {
  /** The defaults version that introduced it; raise it for each new default. */
  readonly version: number;
}

export const DEFAULT_BOOKMARKS: readonly DefaultBookmark[] = [
  {
    // The system's own page (sdk/system/web/internal/system-pages.ts).
    url: "file:///System/Web/Welcome%20to%20YoreNet.html",
    title: "Welcome to YoreNet",
    version: 1,
  },
];

/** Where a store remembers which defaults it has already offered. */
export interface BookmarkDefaults {
  readonly list: readonly DefaultBookmark[];
  readonly seen: () => unknown;
  readonly markSeen: (version: number) => void;
}

function parseBookmarks(value: unknown): SurfBookmark[] {
  if (!isUnknownArray(value)) return [];
  return value.filter(
    (entry): entry is SurfBookmark =>
      !!entry &&
      typeof entry === "object" &&
      "url" in entry &&
      typeof entry.url === "string" &&
      !!entry.url &&
      "title" in entry &&
      typeof entry.title === "string" &&
      !!entry.title,
  );
}

export function createSurfBookmarks(
  read: () => unknown,
  write: (entries: readonly SurfBookmark[]) => void,
  defaults?: BookmarkDefaults,
): SurfBookmarks {
  const entries = signal<readonly SurfBookmark[]>(parseBookmarks(read()));
  const commit = (next: readonly SurfBookmark[]) => {
    entries.set(next);
    write(next);
  };
  if (defaults) {
    const seen = Number(defaults.seen()) || 0;
    const fresh = defaults.list.filter((entry) => entry.version > seen);
    if (fresh.length > 0) {
      const old = entries.get();
      const added = fresh
        .filter((entry) => !old.some((saved) => saved.url === entry.url))
        .map(({ url, title }) => ({ url, title }));
      if (added.length > 0) commit([...old, ...added]);
      defaults.markSeen(Math.max(...fresh.map((entry) => entry.version)));
    }
  }
  return {
    entries,
    save(url, title) {
      const next = { url: url.trim(), title: title.trim() };
      if (!next.url || !next.title) return;
      const old = entries.get();
      const at = old.findIndex((entry) => entry.url === next.url);
      if (at < 0) commit([...old, next]);
      else commit(old.map((entry, index) => (index === at ? next : entry)));
    },
    remove(url) {
      const old = entries.get();
      const next = old.filter((entry) => entry.url !== url);
      if (next.length !== old.length) commit(next);
    },
  };
}

let shared: SurfBookmarks | null = null;

export function surfBookmarks(): SurfBookmarks {
  return (shared ??= createSurfBookmarks(
    () => getAppValue("surf", "bookmarks"),
    (entries) => {
      setAppValue(
        "surf",
        "bookmarks",
        entries.map((entry) => ({ ...entry })),
      );
    },
    {
      list: DEFAULT_BOOKMARKS,
      seen: () => getAppValue("surf", "bookmarkDefaults"),
      markSeen: (version) => {
        setAppValue("surf", "bookmarkDefaults", version);
      },
    },
  ));
}
