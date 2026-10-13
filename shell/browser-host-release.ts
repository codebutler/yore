import { releaseBrowserHost } from "./bootstrap-host.ts";
import { releaseBrowserPreferences } from "./bootstrap-preferences.ts";
import { releaseBrowserInput } from "./bootstrap-input.ts";
import { releaseBrowserFiles } from "./bootstrap-files.ts";
import { disposeIdentityPersistence } from "./bootstrap-identity.ts";
import { closeSessionDatabases } from "../sdk/system/database.ts";
import { retireBrowserServiceStorage } from "../sdk/platform/browser-service-storage.ts";
import { closeDiskJournalDatabases } from "../sdk/system/files/internal/disk-journal-store.ts";
import { releaseBrowserStorage, releaseBrowserServiceStorage } from "./bootstrap-storage.ts";
// Importing it binds the browser worker host (workers.md: the worker capability).
import { releaseBrowserWorkers } from "./bootstrap-workers.ts";

/** The browser's storage, identity, file and worker bindings, in release
 * order. Every browser desktop (DOM or canvas renderer) releases them after
 * its own owners. */
export const BROWSER_HOST_RELEASES: ReadonlyArray<() => void | Promise<void>> = [
  releaseBrowserHost,
  releaseBrowserPreferences,
  retireBrowserServiceStorage,
  closeSessionDatabases,
  closeDiskJournalDatabases,
  disposeIdentityPersistence,
  releaseBrowserFiles,
  releaseBrowserServiceStorage,
  releaseBrowserStorage,
  releaseBrowserWorkers,
  releaseBrowserInput,
];

/** Run every step; one failure never skips the rest. */
export async function runReleases(
  steps: ReadonlyArray<() => void | Promise<void>>,
  message: string,
  first: readonly unknown[] = [],
): Promise<void> {
  const failures: unknown[] = [...first];
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, message);
}
