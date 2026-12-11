import {
  bindEditorWorkerFactories,
  type EditorWorkerFactories,
} from "../../../../gui/internal/editor-worker-factories.ts";
import { webWorker } from "../../../../platform/web-worker.ts";

function createEditorFactories(createWorker: (url: URL) => Worker): EditorWorkerFactories {
  return {
    editorBidi: () =>
      webWorker(
        createWorker(new URL("../../../../gui/internal/editor-bidi-worker.ts", import.meta.url)),
      ),
    editorIndentation: () =>
      webWorker(
        createWorker(
          new URL("../../../../gui/internal/editor-indentation-worker.ts", import.meta.url),
        ),
      ),
    editorSyntax: () =>
      webWorker(
        createWorker(new URL("../../../../gui/internal/editor-syntax-worker.ts", import.meta.url)),
      ),
    editorSearch: () =>
      webWorker(
        createWorker(new URL("../../../../gui/internal/editor-search-worker.ts", import.meta.url)),
      ),
    richEditing: () =>
      webWorker(
        createWorker(new URL("../../../../gui/internal/rich-text/worker.ts", import.meta.url)),
      ),
  };
}

export function bindAppEditorWorkers(
  createWorker: (url: URL) => Worker = (url) => new Worker(url, { type: "module" }),
): () => Promise<void> {
  return bindEditorWorkerFactories(createEditorFactories(createWorker));
}
