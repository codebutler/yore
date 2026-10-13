import { storageHost } from "./storage-host.ts";

// local-storage.ts — browser-side localStorage access for headless-incompatible code.
// This module is NOT part of the no-DOM compilation; it lives in sdk/platform
// (a platform seam, like dom.ts) and exports plain functions that apps/
// can import.

/** Every localStorage key, sorted. */
export function readAllKeys(): string[] {
  return storageHost()
    .local.entries()
    .map(([key]) => key)
    .sort();
}

export function getItem(key: string): string | null {
  return storageHost().local.get(key);
}

export function setItem(key: string, value: string): void {
  storageHost().local.set(key, value);
}

export function removeItem(key: string): void {
  storageHost().local.delete(key);
}

/** Fires on any localStorage mutation (including from other tabs/windows). */
export function onStorageChange(fn: () => void): () => void {
  return storageHost().onLocalChange(fn);
}
