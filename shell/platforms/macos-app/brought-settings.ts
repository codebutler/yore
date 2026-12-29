// The settings a profile brought from a browser (profile-import/). There all
// apps' settings are in one place, and nothing says whose each is; here every
// app has its own. So they are kept together as they came, and an app finds
// one of its own there until it has set it itself.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { KeyValueStorage, StorageHost } from "../../../sdk/platform/storage-host.ts";

type Disposable = StorageHost & { dispose(): void };

/** The profile folder they are in, among the apps' own. */
export const broughtSettingsFolder = (appData: string): string =>
  join(appData, "Profiles", "@brought");

/** `own`, with what was brought for what it does not have. */
export function withBroughtSettings(
  own: Disposable,
  folder: string,
  open: (folder: string) => Disposable,
): Disposable {
  if (!existsSync(folder)) return own;
  const stored = open(folder);
  const brought = new Map(stored.local.entries());
  stored.dispose();
  const local: KeyValueStorage = {
    get: (key) => own.local.get(key) ?? brought.get(key) ?? null,
    set: (key, value) => {
      own.local.set(key, value);
    },
    delete(key) {
      own.local.delete(key);
      if (!brought.delete(key)) return;
      const store = open(folder);
      try {
        store.local.delete(key);
      } finally {
        store.dispose();
      }
    },
    clear() {
      own.local.clear();
    },
    entries(prefix = "") {
      const all = new Map([...brought].filter(([key]) => key.startsWith(prefix)));
      for (const [key, value] of own.local.entries(prefix)) all.set(key, value);
      return [...all].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    },
  };
  return {
    local,
    session: own.session,
    onLocalChange: (listener) => own.onLocalChange(listener),
    dispose() {
      own.dispose();
    },
  };
}
