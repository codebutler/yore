import { matchEditorSearch } from "./editor-search-matcher.ts";
import type { EditorSearchInput, EditorSearchResult } from "./editor-worker-contract.ts";
import type { WorkerScope } from "../../platform/worker-scope.ts";

export function serveEditorSearch(
  scope: WorkerScope<EditorSearchInput, EditorSearchResult>,
): () => void {
  return scope.onMessage((data) => {
    try {
      scope.postMessage({ matches: matchEditorSearch(data.document, data.query), error: null });
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      scope.postMessage({ matches: [], error: error.message });
    }
  });
}
