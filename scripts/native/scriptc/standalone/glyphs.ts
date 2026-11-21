import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { create } from "../../../../apps/glyphs/index.ts";
import { bindStorageHost } from "../../../../sdk/platform/storage-host.ts";
import type { Worker } from "node:worker_threads";
import { editorBidiWorkers } from "../../../../sdk/gui/internal/editor-worker-factories.ts";
import { nodeWorker } from "../../node-worker.ts";
import { nativeExternalLinks } from "../../external-links.ts";
import { readEmbeddedAsset } from "../fonts/embedded.ts";
import { createSingleAppWindows } from "../glyphs/windows.ts";
import { createScriptcStorage } from "../preferences.ts";
import { createStaticNativeSkia } from "../skia/bindings.ts";
import { nativeYogaEngine } from "../yoga/engine.ts";
import { runStandaloneWindow } from "./window.ts";

export async function runGlyphs(createBidiWorker: () => Worker): Promise<void> {
  const profile = join(homedir(), "Library", "Application Support", "Yore", "Glyphs");
  mkdirSync(profile, { recursive: true });
  const storage = createScriptcStorage(profile);
  try {
    const unbindStorage = bindStorageHost(storage);
    try {
      const unbindWorkers = editorBidiWorkers.bind(() => nodeWorker(createBidiWorker()));
      try {
        const native = createStaticNativeSkia(undefined, { systemFontFallback: true });
        try {
          const links = nativeExternalLinks((error) => {
            console.error("Glyphs could not open the link", error);
          });
          await runStandaloneWindow(
            native,
            { engine: nativeYogaEngine, threaded: false },
            readEmbeddedAsset,
            {
              width: 640,
              height: 540,
              inset: 0,
              openLink(url) {
                links.open(url);
              },
              async mount(environment) {
                environment.attachHostServices({
                  widgetState: {
                    read: (key) => storage.local.get(key),
                    write(key, value) {
                      if (value === null) storage.local.delete(key);
                      else storage.local.set(key, value);
                    },
                  },
                });
                const windows = createSingleAppWindows("glyphs", environment);
                const app = create(windows.context);
                async function dispose() {
                  try {
                    await app.onQuit();
                  } finally {
                    windows.dispose();
                  }
                }
                try {
                  await app.show();
                  const root = windows.system.frontmost();
                  if (!root) throw new Error("Glyphs did not open a window");
                  return {
                    root,
                    closed: () => !app.isVisible(),
                    requestClose: () => windows.context.windows.close(root),
                    activate(active) {
                      if (active) windows.system.bringToFront(root);
                      else windows.system.deactivateDesktop();
                    },
                    restoreInputLead() {
                      if (app.isVisible()) windows.system.bringToFront(root);
                    },
                    resize(width, height) {
                      windows.resize(width, height);
                    },
                    dispose,
                  };
                } catch (error) {
                  await dispose();
                  throw error;
                }
              },
            },
          );
        } finally {
          native.dispose();
        }
      } finally {
        await unbindWorkers();
      }
    } finally {
      unbindStorage();
    }
  } finally {
    storage.dispose();
  }
}
