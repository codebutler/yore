// Host binding precedes browser module evaluation that reads saved preferences.
import { browserStorage } from "../sdk/platform/browser-storage.ts";
import { bindStorageHost } from "../sdk/platform/storage-host.ts";

export const releaseBrowserStorage = bindStorageHost(browserStorage);
