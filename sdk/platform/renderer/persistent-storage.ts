// GUI persistence uses the desktop's currently bound storage host. Resolve it
// for each operation so imports and disposed hosts cannot capture an owner.
import { storageHost } from "../storage-host.ts";

export function readPersistentValue(key: string): string | null {
  try {
    return storageHost().local.getItem(key);
  } catch {
    return null;
  }
}

export function writePersistentValue(key: string, value: string): boolean {
  try {
    storageHost().local.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
