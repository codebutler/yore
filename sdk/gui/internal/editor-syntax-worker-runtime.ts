import { EditorSyntax } from "./editor-syntax.ts";
import type { EditorSyntaxInput, EditorSyntaxReply } from "./editor-worker-contract.ts";
import type { WorkerScope } from "../../platform/worker-scope.ts";

export function serveEditorSyntax(
  scope: WorkerScope<EditorSyntaxInput, EditorSyntaxReply>,
): () => void {
  let syntax = new EditorSyntax();
  return scope.onMessage((data) => {
    try {
      scope.postMessage({ id: data.id, result: syntax.snapshot(data.document, data.language) });
    } catch (error) {
      syntax = new EditorSyntax();
      scope.postMessage({
        id: data.id,
        error: error instanceof Error ? error : new Error(String(error)),
      });
    }
  });
}
