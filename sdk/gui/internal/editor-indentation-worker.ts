import { indentEditorSelection } from "./editor-indentation.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";
import type { EditingSelection } from "./editing-session-contract.ts";

const scope = self as unknown as {
  onmessage:
    | ((
        event: MessageEvent<{
          id: number;
          document: string;
          language: CodeEditorLanguage;
          selections: readonly EditingSelection[];
        }>,
      ) => void)
    | null;
  postMessage(value: unknown): void;
};
scope.onmessage = async ({ data }) => {
  try {
    scope.postMessage({
      id: data.id,
      result: await indentEditorSelection(data.document, data.language, data.selections),
    });
  } catch (error) {
    scope.postMessage({ id: data.id, error });
  }
};
