// Browser-owned realization. Application and window policy live in the common owner.
import { bootstrapDomUi } from "../sdk/platform/renderer/dom-bootstrap.ts";
import { installDomStyles } from "../sdk/platform/renderer/dom/dom-styles.ts";
import { desktopRoot } from "../sdk/platform/renderer/dom/window.ts";
import { browserWindowRoot } from "../sdk/system/windows/internal/browser-window-mounts.ts";
import { vfs } from "../sdk/system/files/internal/browser-files.ts";
import { onPageHide } from "../sdk/platform/lifecycle.ts";
import { createDesktopRuntime } from "./desktop-runtime.ts";
import { releaseBrowserFiles } from "./bootstrap-files.ts";
import { disposeIdentityPersistence } from "./bootstrap-identity.ts";
import { closeSessionDatabases } from "../sdk/system/database.ts";
import { retireBrowserServiceStorage } from "../sdk/platform/browser-service-storage.ts";
import { closeDiskJournalDatabases } from "../sdk/system/files/internal/disk-journal-store.ts";
import { releaseBrowserStorage, releaseBrowserServiceStorage } from "./bootstrap-storage.ts";
import { releaseBrowserWorkers } from "./bootstrap-workers.ts";

async function bootstrapBrowserUi() {
  let host: ReturnType<typeof bootstrapDomUi> | null = null;
  try {
    host = bootstrapDomUi();
    installDomStyles();
    const presentation = { desktopRoot, loadCanvasKit: host.loadCanvasKit };
    const owner = await createDesktopRuntime({
      environment: host.environment,
      vfs,
      onSuspend: onPageHide,
      scrollY: host.scrollY,
      root: browserWindowRoot(host.environment, presentation),
    });
    const ownedHost = host;
    let disposal: Promise<void> | null = null;
    return {
      ...owner,
      apps: owner.runtime,
      dispose(): Promise<void> {
        if (disposal) return disposal;
        disposal = Promise.resolve().then(async () => {
          const failures: unknown[] = [];
          for (const stop of [
            owner.dispose,
            retireBrowserServiceStorage,
            closeSessionDatabases,
            closeDiskJournalDatabases,
            disposeIdentityPersistence,
            releaseBrowserFiles,
            releaseBrowserServiceStorage,
            releaseBrowserStorage,
            releaseBrowserWorkers,
            () => ownedHost.dispose(),
          ]) {
            try {
              await stop();
            } catch (error) {
              failures.push(error);
            }
          }
          if (failures.length === 1) throw failures[0];
          if (failures.length) throw new AggregateError(failures, "Browser desktop cleanup failed");
        });
        return disposal;
      },
    };
  } catch (error) {
    const failures: unknown[] = [error];
    for (const stop of [
      retireBrowserServiceStorage,
      closeSessionDatabases,
      closeDiskJournalDatabases,
      disposeIdentityPersistence,
      releaseBrowserFiles,
      releaseBrowserServiceStorage,
      releaseBrowserStorage,
      releaseBrowserWorkers,
      () => host?.dispose(),
    ]) {
      try {
        await stop();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    }
    if (failures.length === 1) throw error;
    throw new AggregateError(failures, "Browser desktop acquisition and rollback failed");
  }
}

export const desktopUi = await bootstrapBrowserUi();
