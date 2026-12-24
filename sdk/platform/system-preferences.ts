// The settings of the whole system, as against an app's own. Where each app is
// a program with a storage of its own, these are in one that all share: what
// a Settings panel writes, the desktop and every other app read. A setting is
// one by being declared here, where the module that keeps it names its key.
const keys = new Set<string>();
const prefixes = new Set<string>();

/** Declares the storage key of a system preference, and gives it back. */
export function systemPreference<const Key extends string>(key: Key): Key {
  keys.add(key);
  return key;
}

/** Declares every key that begins with `prefix`: what a system service records
 *  of its own, a key per item. Every app's part of the service writes it, and
 *  reads what the others wrote. */
export function systemPreferencePrefix(prefix: string): string {
  prefixes.add(prefix);
  return prefix;
}

export function isSystemPreference(key: string): boolean {
  return keys.has(key) || [...prefixes].some((prefix) => key.startsWith(prefix));
}
