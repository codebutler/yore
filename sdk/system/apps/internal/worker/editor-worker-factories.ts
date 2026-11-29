import {
  bindEditorWorkerFactories,
  type EditorWorkerFactories,
} from "../../../../gui/internal/editor-worker-factories.ts";
import { webWorker } from "../../../../platform/web-worker.ts";

const factories: EditorWorkerFactories = {
  editorBidi: () =>
    webWorker(
      new Worker(new URL("../../../../gui/internal/editor-bidi-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorIndentation: () =>
    webWorker(
      new Worker(
        new URL("../../../../gui/internal/editor-indentation-worker.ts", import.meta.url),
        { type: "module" },
      ),
    ),
  editorSyntax: () =>
    webWorker(
      new Worker(new URL("../../../../gui/internal/editor-syntax-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  editorSearch: () =>
    webWorker(
      new Worker(new URL("../../../../gui/internal/editor-search-worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
  richEditing: () =>
    webWorker(
      new Worker(new URL("../../../../gui/internal/rich-text/worker.ts", import.meta.url), {
        type: "module",
      }),
    ),
};

export function bindAppEditorWorkers(): () => Promise<void> {
  return bindEditorWorkerFactories(factories);
}
