import * as browserFiles from "../sdk/system/files/internal/browser-file-operations.ts";
import { bindFileSystem } from "../sdk/system/files/internal/files-binding.ts";
import { appVolumes } from "../sdk/system/apps/internal/app-volumes.ts";
import {
  bindCallingContext,
  callContextUntilWait,
} from "../sdk/system/program/internal/calling.ts";
import { APP_TABLE } from "./app-table.ts";
import { SHIPPED_WRAP_PROJECTS } from "./bundled-wap-catalog.ts";

for (const volume of appVolumes(
  browserFiles.browserUserFs,
  APP_TABLE,
  undefined,
  SHIPPED_WRAP_PROJECTS,
))
  browserFiles.browserFileSystem.mount(volume.path, volume.fs, {
    removable: false,
    before: "/Neighbors",
  });
// Which program asks for a file: a service's records are closed to a stranger's.
bindCallingContext(callContextUntilWait());
const unbind = bindFileSystem(browserFiles.browserFileSystem);
let disposal: Promise<void> | null = null;
export function releaseBrowserFiles(): Promise<void> {
  return (disposal ??= browserFiles.browserFileSystem.dispose().finally(unbind));
}

export { browserHomeSeedScope } from "../sdk/system/files/internal/browser-file-operations.ts";
