import { wrenDrawingWorker } from "../../sdk/wren/drawing-worker-adapter.ts";
import { painterDrawingWorker } from "../../sdk/platform/drawing/painter-worker-adapter.ts";
/** Bun desktop/test host. Literal entries stay in closures so a future
 * scriptc worker_threads implementation can use the same factory catalog. */
import { webWorker } from "../../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "../../shell/desktop-worker-factories.ts";

export const nativeWorkerFactories: DesktopWorkerFactories = {
  app: () =>
    webWorker(
      new Worker(new URL("../../sdk/system/apps/internal/worker/app-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),

  wren: () =>
    wrenDrawingWorker(
      new Worker(new URL("../../sdk/wren/vm-worker.ts", import.meta.url), { type: "module" }),
    ),
  painter: () =>
    painterDrawingWorker(
      new Worker(new URL("../../sdk/platform/drawing/painter-worker-entry.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorBidi: () =>
    webWorker(
      new Worker(new URL("../../sdk/gui/internal/editor-bidi-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorIndentation: () =>
    webWorker(
      new Worker(new URL("../../sdk/gui/internal/editor-indentation-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorSyntax: () =>
    webWorker(
      new Worker(new URL("../../sdk/gui/internal/editor-syntax-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorSearch: () =>
    webWorker(
      new Worker(new URL("../../sdk/gui/internal/editor-search-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  richEditing: () =>
    webWorker(
      new Worker(new URL("../../sdk/gui/internal/rich-text/worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  magic: () =>
    webWorker(
      new Worker(new URL("../../sdk/system/files/internal/magic-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  synthesis: () =>
    webWorker(
      new Worker(new URL("../../sdk/system/speech/internal/synthesis-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  transferZip: () =>
    webWorker(
      new Worker(
        new URL("../../sdk/system/files/internal/transfer-zip-worker.ts", import.meta.url),
        {
          type: "module",
        },
      ),
    ),
};
