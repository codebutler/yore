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
// Native message delivery does not await a callback; handle() completes each
// operation by posting its result or its original failure to the request owner.
const receive: NonNullable<typeof scope.onmessage> = ({ data }) => {
  void handle(data);
};
async function handle(
  data: Parameters<NonNullable<typeof scope.onmessage>>[0]["data"],
): Promise<void> {
  try {
    scope.postMessage({
      id: data.id,
      result: await indentEditorSelection(data.document, data.language, data.selections),
    });
  } catch (error) {
    scope.postMessage({ id: data.id, error });
  }
}
scope.onmessage = receive;
