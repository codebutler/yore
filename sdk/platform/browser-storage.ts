import type { KeyValueStorage, StorageChange, StorageHost } from "./storage-host.ts";

const listeners = new Set<(change: StorageChange) => void>();
function changed(key: string | null, origin: StorageChange["origin"]): void {
  const observers = Array.from(listeners);
  for (const listener of observers) if (listeners.has(listener)) listener({ key, origin });
}
function browserMap(
  storage: () => Storage,
  publish: (key: string | null) => void,
): KeyValueStorage {
  return {
    get: (key) => storage().getItem(key),
    set(key, value) {
      const target = storage();
      if (target.getItem(key) === value) return;
      target.setItem(key, value);
      publish(key);
    },
    delete(key) {
      const target = storage();
      if (target.getItem(key) === null) return;
      target.removeItem(key);
      publish(key);
    },
    clear() {
      const target = storage();
      if (!target.length) return;
      target.clear();
      publish(null);
    },
    entries(prefix = "") {
      const target = storage();
      const rows: [string, string][] = [];
      for (let index = 0; index < target.length; index++) {
        const key = target.key(index);
        if (key === null || !key.startsWith(prefix)) continue;
        const value = target.getItem(key);
        if (value !== null) rows.push([key, value]);
      }
      return rows;
    },
  };
}
const externalChange = (event: StorageEvent) => {
  if (event.storageArea === localStorage) changed(event.key, "external");
};
export const browserStorage: StorageHost = {
  local: browserMap(
    () => localStorage,
    (key) => {
      changed(key, "local");
    },
  ),
  session: browserMap(
    () => sessionStorage,
    () => {},
  ),
  onLocalChange(listener) {
    if (!listeners.size) window.addEventListener("storage", externalChange);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) window.removeEventListener("storage", externalChange);
    };
  },
};
