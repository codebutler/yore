// The package chooses the initial app. Discovery, process ownership and window
// registration all belong to the same runtime used by the desktop.
import { createDesktopRuntime, type DesktopRuntimeOptions } from "../yoreos.ts";
import { bindSeam } from "../seams.ts";
import { startAppProviders } from "../../../sdk/system/apps.ts";
import { bindFileSystem } from "../../../sdk/system/files/internal/files-binding.ts";
import {
  applicationVfs,
  type VfsInstance,
} from "../../../sdk/system/files/internal/vfs-instance.ts";

export async function startPackagedSession(
  initialApp: string,
  files: VfsInstance,
  options: Omit<DesktopRuntimeOptions, "vfs" | "backgroundServices" | "bootServices">,
) {
  const cleanup: Array<() => Promise<void> | void> = [() => files.dispose()];
  let stopping: Promise<void> | undefined;
  function dispose() {
    return (stopping ??= (async () => {
      const errors: unknown[] = [];
      for (const release of cleanup.splice(0).reverse()) {
        try {
          await release();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Packaged session cleanup failed");
    })());
  }
  try {
    await files.init();
    const vfs = applicationVfs(files);
    cleanup.push(
      bindSeam("bindFileSystem", () =>
        bindFileSystem({ ...vfs, invalidate: files.invalidate, mount: files.mount }),
      ),
    );
    const desktop = await createDesktopRuntime({
      ...options,
      vfs,
      backgroundServices: [],
      bootServices: [],
    });
    cleanup.push(desktop.dispose);
    cleanup.push(await startAppProviders());
    const signal = desktop.runtime.getProc(initialApp).signal;
    await desktop.runtime.openApp(initialApp);
    return {
      windows: desktop.windows,
      signal,
      async requestQuit() {
        await desktop.runtime.quitApp(initialApp);
        return signal.aborted;
      },
      dispose,
    };
  } catch (error) {
    try {
      await dispose();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Packaged session startup failed");
    }
    throw error;
  }
}
