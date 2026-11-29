import * as browserFiles from "../sdk/system/files/internal/browser-file-operations.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { openFileChangeChannel } from "../sdk/platform/files.ts";
import { appVolumes } from "../sdk/system/apps/internal/app-volumes.ts";
import { userFS } from "../sdk/system/files/internal/user-fs.ts";
import { APP_TABLE } from "./app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

for (const volume of appVolumes(userFS, APP_TABLE, undefined, SHIPPED_WRAP_PROJECTS))
  browserFiles.browserFileSystem.mount(volume.path, volume.fs, {
    removable: false,
    before: "/Neighbors",
  });
const unbind = bindFileSystem(browserFiles.browserFileSystem);
let stopBroadcast: () => void;
try {
  stopBroadcast = browserFiles.installBrowserFileBroadcast(openFileChangeChannel());
} catch (error) {
  unbind();
  throw error;
}
let disposal: Promise<void> | null = null;
export function releaseBrowserFiles(): Promise<void> {
  if (disposal) return disposal;
  disposal = (async () => {
    const failures: unknown[] = [];
    for (const stop of [() => browserFiles.browserFileSystem.dispose(), stopBroadcast, unbind]) {
      try {
        // Keep the cleanup turn boundary even for synchronous disposers.
        stop();
        await Promise.resolve();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Browser filesystem cleanup failed");
  })();
  return disposal;
}
