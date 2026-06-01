// pc-os/storage — typed key/value persistence exposed to app compartments via
// the SES module map. A per-app NAMESPACED facade over localStorage: every key
// is prefixed `cb.app:<id>:` so one app can neither read nor clobber another
// app's storage (a capability boundary — the app never sees the raw key or other
// namespaces). Host-instantiated; the compartment has no localStorage of its own
// (gate D), so these run host-side and the values cross the membrane as data.
//
// createStorage(appId) is built PER-APP in module-map (buildModuleMap takes the
// id), so the namespace is bound at load and not forgeable by app code.
//
// Surface (spec §pc-os/storage): get, set, getJson, setJson, remove, clear,
// subscribe(key, handler). `clear` wipes ONLY this app's keys. `subscribe` fires
// on this app's own set/remove (same-tab); cross-tab via the storage event is a
// later addition (noted). The returned facade is Object.frozen so app code can't
// swap its methods (a plain freeze — not ses `harden`, which needs lockdown and
// would break headless tests).

export interface AppStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  getJson<T = unknown>(key: string): T | null;
  setJson(key: string, value: unknown): void;
  remove(key: string): void;
  clear(): void;
  subscribe(key: string, handler: (value: string | null) => void): () => void;
}

export function createStorage(appId: string): AppStorage {
  const prefix = `cb.app:${appId}:`;
  const k = (key: string): string => prefix + key;
  // key → handlers, fired on this app's own set/remove (same-tab).
  const subs = new Map<string, Set<(value: string | null) => void>>();
  const ls = (): Storage | undefined =>
    (globalThis as { localStorage?: Storage }).localStorage;

  function notify(key: string, value: string | null): void {
    const hs = subs.get(key);
    if (!hs) return;
    for (const h of hs) {
      try {
        h(value);
      } catch (err) {
        console.error(`[pc-os/storage] subscribe("${key}") handler threw`, err);
      }
    }
  }

  return Object.freeze({
    get(key: string): string | null {
      return ls()?.getItem(k(key)) ?? null;
    },
    set(key: string, value: string): void {
      ls()?.setItem(k(key), value);
      notify(key, value);
    },
    getJson<T = unknown>(key: string): T | null {
      const raw = ls()?.getItem(k(key));
      if (raw == null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null; // corrupt entry → null (don't throw into app code)
      }
    },
    setJson(key: string, value: unknown): void {
      const s = JSON.stringify(value);
      ls()?.setItem(k(key), s);
      notify(key, s);
    },
    remove(key: string): void {
      ls()?.removeItem(k(key));
      notify(key, null);
    },
    clear(): void {
      const store = ls();
      if (!store) return;
      // Remove ONLY this app's namespaced keys.
      const doomed: string[] = [];
      for (let i = 0; i < store.length; i++) {
        const key = store.key(i);
        if (key && key.startsWith(prefix)) doomed.push(key);
      }
      for (const key of doomed) {
        store.removeItem(key);
        notify(key.slice(prefix.length), null);
      }
    },
    subscribe(key: string, handler: (value: string | null) => void): () => void {
      let hs = subs.get(key);
      if (!hs) {
        hs = new Set();
        subs.set(key, hs);
      }
      hs.add(handler);
      return () => {
        hs.delete(handler);
        if (hs.size === 0) subs.delete(key);
      };
    },
  });
}
