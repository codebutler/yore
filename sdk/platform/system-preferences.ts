// The settings of the whole system, as against an app's own. Where each app is
// a program with a storage of its own, these are in one that all share: what
// a Settings panel writes, the desktop and every other app read. A setting is
// one by being declared here, where the module that keeps it names its key.
const keys = new Set<string>();

/** Declares the storage key of a system preference, and gives it back. */
export function systemPreference<const Key extends string>(key: Key): Key {
  keys.add(key);
  return key;
}

export function isSystemPreference(key: string): boolean {
  return keys.has(key);
}
