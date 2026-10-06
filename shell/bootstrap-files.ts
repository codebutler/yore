import * as browserFiles from "../sdk/system/files/internal/browser-file-operations.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { openFileChangeChannel } from "../sdk/platform/files.ts";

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
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Browser filesystem cleanup failed");
  })();
  return disposal;
}
