// Host binding precedes browser module evaluation that reads saved preferences.
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import { bindStorageHost } from "../sdk/platform/storage-host.ts";
import { browserServiceStorage } from "../sdk/platform/browser-service-storage.ts";
import { bindServiceStorageHost } from "../sdk/platform/service-storage-host.ts";

export const releaseBrowserStorage = bindStorageHost(browserStorage);
export const releaseBrowserServiceStorage = bindServiceStorageHost(browserServiceStorage);
