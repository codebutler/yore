// A desktop for tests of the sandbox: a recording environment installed as
// the page's desktop, whose host services behave as the real desktop's do
// (a shown window is mounted in it, so its widgets reach these services; a
// float opens a tool window) and log every call. A test run or design
// preview that is properly sandboxed never touches any of them.

import { promiseFrom } from "../../../std/promise.ts";
import { vfsFolder } from "../../../system/files/internal/vfs-folders.ts";
import type { FolderName } from "../../../system/files.ts";
import { recordingEnvironment } from "../../../gui/test-environment.ts";
import { attachHostServices } from "../../../gui/internal/host-services.ts";
import { Window, windowSystem } from "../../../gui/internal/widgets/window.ts";
import { installDesktopEnvironment } from "../../../system/environment/internal/ui-environment.ts";

/** Install a spied desktop; `calls` lists what reached it, `dispose` removes it. */
export function installSpiedDesktop() {
  const calls = {
    windows: [] as string[],
    widgetState: [] as string[],
    files: [] as string[],
    dockFloat: [] as string[],
  };
  const desktop = recordingEnvironment(800, true, { host: null });
  const environment = desktop.environment;
  attachHostServices(environment, {
    windows: {
      present(window, request) {
        calls.windows.push(`present ${request.title}`);
        environment.mount(window);
        windowSystem(window).setVisibility(true);
      },
    },
    widgetState: {
      read: (key) => (calls.widgetState.push(`read ${key}`), null),
      write: (key) => void calls.widgetState.push(`write ${key}`),
    },
    files: {
      fileUrl: (path) => promiseFrom(() => (calls.files.push(`fileUrl ${path}`), "blob:desktop")),
      listFolder: (path) =>
        promiseFrom(() => (calls.files.push(`listFolder ${path}`), [{ name: "real.txt" }])),
      folder: (name) => (calls.files.push(`folder ${name}`), vfsFolder(name as FolderName)),
    },
    dockFloat: {
      available: () => true,
      open: (request) => {
        return promiseFrom(() => {
          calls.dockFloat.push(`open ${request.panel}`);
          const window = new Window();
          environment.mount(window);
          return window;
        });
      },
      close: () => void calls.dockFloat.push("close"),
    },
  });
  const uninstall = installDesktopEnvironment(environment);
  return {
    calls,
    renderer: desktop.renderer,
    scheduler: desktop.scheduler,
    environment,
    /** Everything that reached the desktop, by service, as one list. */
    touched: () => Object.values(calls).flat(),
    dispose() {
      uninstall();
      environment.dispose();
    },
  };
}
