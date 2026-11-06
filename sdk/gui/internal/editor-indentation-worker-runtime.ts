import { indentEditorSelection } from "./editor-indentation.ts";
import type { EditorIndentationInput, EditorIndentationReply } from "./editor-worker-contract.ts";
import type { WorkerScope } from "../../platform/worker-scope.ts";

export function serveEditorIndentation(
  scope: WorkerScope<EditorIndentationInput, EditorIndentationReply>,
): () => void {
  return scope.onMessage(async (data) => {
    try {
      scope.postMessage({
        id: data.id,
        result: await indentEditorSelection(data.document, data.language, data.selections),
      });
    } catch (error) {
      scope.postMessage({ id: data.id, error });
    }
  });
}
