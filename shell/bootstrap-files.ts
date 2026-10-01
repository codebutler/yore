import * as browserFiles from "../sdk/system/files/internal/browser-file-operations.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { installChangeBroadcast } from "../sdk/system/files/internal/changes.ts";
import { openFileChangeChannel } from "../sdk/platform/files.ts";

const unbind = bindFileSystem(browserFiles);
let stopBroadcast: () => void;
try {
  stopBroadcast = installChangeBroadcast(openFileChangeChannel());
} catch (error) {
  unbind();
  throw error;
}
let active = true;
export function releaseBrowserFiles(): void {
  if (!active) return;
  active = false;
  try {
    stopBroadcast();
  } finally {
    unbind();
  }
}
