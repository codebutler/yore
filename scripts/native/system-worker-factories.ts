// The desktop's service workers that run none of an app's code (the editors',
// file sniffing, speech, zip transfer) as Bun module workers. Literal entries
// stay in closures so a compiled build finds each worker module
// (compiled-resource-paths.mjs).
import { webWorker } from "../../sdk/platform/web-worker.ts";
import type { DesktopWorkerFactories } from "../../shell/desktop-worker-factories.ts";

export const nativeSystemWorkerFactories: Omit<DesktopWorkerFactories, "app" | "wren" | "painter"> =
  {
    editorBidi: () =>
      webWorker(
        new Worker(new URL("../../sdk/gui/internal/editor-bidi-worker.ts", import.meta.url), {
          type: "module",
        }),
      ),
    editorIndentation: () =>
      webWorker(
        new Worker(
          new URL("../../sdk/gui/internal/editor-indentation-worker.ts", import.meta.url),
          {
            type: "module",
          },
        ),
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
        new Worker(
          new URL("../../sdk/system/speech/internal/synthesis-worker.ts", import.meta.url),
          {
            type: "module",
          },
        ),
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
