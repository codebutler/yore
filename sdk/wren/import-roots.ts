// The desktop's Wren import roots (module-names.ts): `@libraries/` is the
// user's Wrench library folder, `<appDataFolder("wrench")>/Libraries`, where
// Wrench seeds its sample libraries. Asked of the bound filesystem each time
// an import is resolved, so a standalone host answers with its own folder.
// Loaded by sdk/wren/index.ts, so every realm that makes a VM has it; a Wren
// worker has no filesystem and gets the answer in its init message instead.
import { appDataFolder } from "../system/files.ts";
import { setImportRoots } from "./module-names.ts";

/** The folder `@libraries/` imports name. */
export function librariesFolder(): string {
  return `${appDataFolder("wrench")}/Libraries`;
}

/** (Re)register the desktop's roots in this realm; done once on load. */
export function registerDesktopImportRoots(): void {
  setImportRoots(() => ({ libraries: librariesFolder() }));
}

registerDesktopImportRoots();
