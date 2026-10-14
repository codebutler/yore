import type { StorageHost } from "../../../platform/storage-host.ts";
import { themeAccent, themePreferences } from "../../../platform/theme-palette.ts";
import { ACCENT_KEY } from "./accent-prefs.ts";

export interface OsPreferences {
  readonly dark: boolean;
  readonly reducedMotion: boolean;
}

/** Preference reads occur for every painted color. Only actual host/storage
 * notifications perform I/O; painting reads the current immutable snapshot. */
export function createAppearancePreferences(
  storage: Pick<StorageHost, "local" | "onLocalChange">,
  initial: OsPreferences,
) {
  const listeners = new Set<() => void>();
  let disposed = false;
  let dark = initial.dark;
  let reducedMotion = initial.reducedMotion;
  const readAccent = () => themeAccent(storage.local.get(ACCENT_KEY));
  let accent = readAccent();
  const snapshot = () => ({ ...themePreferences(dark, reducedMotion, accent), accent });
  let current = snapshot();
  const publish = () => {
    current = snapshot();
    // New subscriptions created by a callback begin with the next change.
    const callbacks = [...listeners];
    for (const callback of callbacks) {
      if (disposed) break;
      if (listeners.has(callback)) callback();
    }
  };
  const stop = storage.onLocalChange(({ key }) => {
    if (disposed || (key !== null && key !== ACCENT_KEY)) return;
    const next = readAccent();
    if (next === accent) return;
    accent = next;
    publish();
  });
  return {
    read() {
      if (disposed) throw new Error("Appearance preferences disposed");
      return current;
    },
    subscribe(callback: () => void) {
      if (disposed) throw new Error("Appearance preferences disposed");
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
    updateOs(next: OsPreferences) {
      if (disposed) throw new Error("Appearance preferences disposed");
      if (next.dark === dark && next.reducedMotion === reducedMotion) return;
      dark = next.dark;
      reducedMotion = next.reducedMotion;
      publish();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}
