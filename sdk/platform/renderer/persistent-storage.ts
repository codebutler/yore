// Renderer-neutral durable key/value capability.
//
// GUI state only needs string reads and writes. The browser (or another
// renderer) installs its own capability during bootstrap; the default keeps
// headless model tests deterministic and storage-optional.

export interface PersistentValueStore {
  read(key: string): string | null;
  write(key: string, value: string): boolean;
}

let valueStore: PersistentValueStore = {
  read: () => null,
  write: () => false,
};

export function setPersistentValueStore(store: PersistentValueStore): void {
  valueStore = store;
}

export function readPersistentValue(key: string): string | null {
  try {
    return valueStore.read(key);
  } catch {
    return null;
  }
}

export function writePersistentValue(key: string, value: string): boolean {
  try {
    return valueStore.write(key, value);
  } catch {
    return false;
  }
}
