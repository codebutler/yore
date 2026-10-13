// User-saved Surf links. One shared signal keeps every Surf window in sync;
// app preferences keep the list across launches.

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

function parseBookmarks(value: unknown): SurfBookmark[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is SurfBookmark =>
      !!entry &&
      typeof entry === "object" &&
      typeof entry.url === "string" &&
      !!entry.url &&
      typeof entry.title === "string" &&
      !!entry.title,
  );
}

export function createSurfBookmarks(
  read: () => unknown,
  write: (entries: readonly SurfBookmark[]) => void,
): SurfBookmarks {
  const entries = signal<readonly SurfBookmark[]>(parseBookmarks(read()));
  const commit = (next: readonly SurfBookmark[]) => {
    entries.set(next);
    write(next);
  };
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
    (entries) =>
      setAppValue(
        "surf",
        "bookmarks",
        entries.map((entry) => ({ ...entry })),
      ),
  ));
}
