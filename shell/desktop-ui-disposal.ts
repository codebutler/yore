export interface DesktopUiOwners {
  readonly disposeShell?: () => void | Promise<void>;
  readonly unbindApplications?: () => void | Promise<void>;
  readonly disposeApplications: () => void | Promise<void>;
  readonly disposeWindowMounts: () => void | Promise<void>;
  readonly disposeWindowSystem: () => void | Promise<void>;
  readonly uninstallEnvironment: () => void | Promise<void>;
  readonly disposeHost: () => void | Promise<void>;
}

/** One-shot shutdown for the concrete browser composition. The promise is
 * published before any owner callback runs so synchronous lifecycle reentry
 * observes the same shutdown rather than starting a second teardown. */
export function createDesktopUiDisposer(owners: DesktopUiOwners): () => Promise<void> {
  let disposal: Promise<void> | null = null;
  return () => {
    if (disposal) return disposal;
    disposal = Promise.resolve().then(async () => {
      const failures: unknown[] = [];
      for (const teardown of [
        owners.disposeShell ?? (() => {}),
        owners.disposeApplications,
        owners.unbindApplications ?? (() => {}),
        owners.disposeWindowMounts,
        owners.disposeWindowSystem,
        owners.uninstallEnvironment,
        owners.disposeHost,
      ]) {
        try {
          await teardown();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "Desktop UI disposal failed");
    });
    return disposal;
  };
}
