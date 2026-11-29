// Host binding precedes browser module evaluation that reads saved preferences.
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import { bindStorageHost } from "../sdk/platform/storage-host.ts";
import { browserServiceStorage } from "../sdk/platform/browser-service-storage.ts";
import { bindServiceStorageHost } from "../sdk/platform/service-storage-host.ts";
import { bindStoragePersistence } from "../sdk/system/storage.ts";

// These methods can be absent in older browsers or restricted contexts.
// The shared web-worker library also omits the Window-only persist() method.
interface BrowserStorageManager {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
}

function browserStorageManager(): BrowserStorageManager | undefined {
  return (navigator as { storage?: BrowserStorageManager }).storage;
}

export const releaseBrowserStoragePersistence = bindStoragePersistence({
  persisted: () => browserStorageManager()?.persisted?.() ?? Promise.resolve(null),
  persist: () => browserStorageManager()?.persist?.() ?? Promise.resolve(null),
});

export const releaseBrowserStorage = bindStorageHost(browserStorage);
export const releaseBrowserServiceStorage = bindServiceStorageHost(browserServiceStorage);
