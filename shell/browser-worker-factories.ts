import { wrenDrawingWorker } from "../sdk/wren/drawing-worker-adapter.ts";
import { painterDrawingWorker } from "../sdk/platform/drawing/painter-worker-adapter.ts";
import { createBrowserModuleWorker } from "../sdk/platform/browser-module-worker.ts";
import { postCanvasToWorker } from "../sdk/platform/canvas-worker-bridge.ts";
import { webWorker } from "../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "./desktop-worker-factories.ts";

export const browserWorkerFactories: DesktopWorkerFactories = {
  app: () => {
    const raw = createBrowserModuleWorker(
      new URL("../sdk/system/apps/internal/worker/app-worker.ts", import.meta.url),
    );
    return webWorker(raw, (message, transfer) => {
      if (
        message.kind === "drawing-target-claimed" &&
        message.ok &&
        message.target.type === "canvas-worker-transfer"
      ) {
        postCanvasToWorker(raw, message.target, message, [...transfer]);
      } else {
        raw.postMessage(message, [...transfer]);
      }
    });
  },

  wren: () =>
    wrenDrawingWorker(
      createBrowserModuleWorker(new URL("../sdk/wren/vm-worker.ts", import.meta.url)),
    ),
  painter: () =>
    painterDrawingWorker(
      createBrowserModuleWorker(
        new URL("../sdk/platform/drawing/painter-worker-entry.ts", import.meta.url),
      ),
    ),
  editorBidi: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/gui/internal/editor-bidi-worker.ts", import.meta.url),
      ),
    ),
  editorIndentation: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/gui/internal/editor-indentation-worker.ts", import.meta.url),
      ),
    ),
  editorSyntax: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/gui/internal/editor-syntax-worker.ts", import.meta.url),
      ),
    ),
  editorSearch: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/gui/internal/editor-search-worker.ts", import.meta.url),
      ),
    ),
  richEditing: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/gui/internal/rich-text/worker.ts", import.meta.url),
      ),
    ),
  magic: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/system/files/internal/magic-worker.ts", import.meta.url),
      ),
    ),
  synthesis: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/system/speech/internal/synthesis-worker.ts", import.meta.url),
      ),
    ),
  transferZip: () =>
    webWorker(
      createBrowserModuleWorker(
        new URL("../sdk/system/files/internal/transfer-zip-worker.ts", import.meta.url),
      ),
    ),
};
