import { EditorSyntax } from "./editor-syntax.ts";
import type { CodeEditorLanguage } from "../../platform/renderer/code-editor-contract.ts";

const scope = self as unknown as {
  onmessage:
    | ((
        event: MessageEvent<{ id: number; document: string; language: CodeEditorLanguage }>,
      ) => void)
    | null;
  postMessage(value: unknown): void;
};
let syntax = new EditorSyntax();
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage({ id: data.id, result: syntax.snapshot(data.document, data.language) });
  } catch (error) {
    syntax = new EditorSyntax();
    scope.postMessage({
      id: data.id,
      error: error instanceof Error ? error : new Error(String(error)),
    });
  }
};
