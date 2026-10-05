import { matchEditorSearch } from "./editor-search-matcher.ts";
import type { EditorSearchQuery } from "./editor-search.ts";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<{ document: string; query: EditorSearchQuery }>) => void) | null;
  postMessage(value: unknown): void;
};
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage({ matches: matchEditorSearch(data.document, data.query), error: null });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    scope.postMessage({ matches: [], error: error.message });
  }
};
