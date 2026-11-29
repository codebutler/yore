import { workerService, type WorkerFactory } from "../../platform/host-worker.ts";
import type { EditorBidiReply } from "./editor-bidi-contract.ts";
import type {
  EditorBidiInput,
  EditorIndentationInput,
  EditorIndentationReply,
  EditorSyntaxInput,
  EditorSyntaxReply,
  EditorSearchInput,
  EditorSearchResult,
} from "./editor-worker-contract.ts";
import type { RichWorkerRequest, RichWorkerReply } from "./rich-text/worker-contract.ts";

export const editorBidiWorkers = workerService<EditorBidiInput, EditorBidiReply>("editor bidi");
export const editorIndentationWorkers = workerService<
  EditorIndentationInput,
  EditorIndentationReply
>("editor indentation");
export const editorSyntaxWorkers = workerService<EditorSyntaxInput, EditorSyntaxReply>(
  "editor syntax",
);
export const editorSearchWorkers = workerService<EditorSearchInput, EditorSearchResult>(
  "editor search",
);
export const richEditingWorkers = workerService<RichWorkerRequest, RichWorkerReply>("rich editing");

export interface EditorWorkerProtocols {
  readonly editorBidi: { readonly input: EditorBidiInput; readonly output: EditorBidiReply };
  readonly editorIndentation: {
    readonly input: EditorIndentationInput;
    readonly output: EditorIndentationReply;
  };
  readonly editorSyntax: { readonly input: EditorSyntaxInput; readonly output: EditorSyntaxReply };
  readonly editorSearch: { readonly input: EditorSearchInput; readonly output: EditorSearchResult };
  readonly richEditing: { readonly input: RichWorkerRequest; readonly output: RichWorkerReply };
}
export type EditorWorkerFactories = {
  readonly [Id in keyof EditorWorkerProtocols]: WorkerFactory<
    EditorWorkerProtocols[Id]["input"],
    EditorWorkerProtocols[Id]["output"]
  >;
};

export function bindEditorWorkerFactories(factories: EditorWorkerFactories): () => Promise<void> {
  const releases: (() => Promise<void>)[] = [];
  try {
    releases.push(editorBidiWorkers.bind(factories.editorBidi));
    releases.push(editorIndentationWorkers.bind(factories.editorIndentation));
    releases.push(editorSyntaxWorkers.bind(factories.editorSyntax));
    releases.push(editorSearchWorkers.bind(factories.editorSearch));
    releases.push(richEditingWorkers.bind(factories.richEditing));
  } catch (error) {
    void Promise.allSettled(releases.map((release) => release()));
    throw error;
  }
  return async () => {
    const results = await Promise.allSettled(releases.map((release) => release()));
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length)
      throw new AggregateError(
        // oxlint-disable-next-line typescript/no-unsafe-return -- PromiseSettledResult.reason is any in the platform lib; retain each original failure unchanged.
        failures.map((result) => result.reason),
        "Editor worker teardown failed",
      );
  };
}

export function hasEditorWorkerFactories(): boolean {
  return (
    editorBidiWorkers.bound() &&
    editorIndentationWorkers.bound() &&
    editorSyntaxWorkers.bound() &&
    editorSearchWorkers.bound() &&
    richEditingWorkers.bound()
  );
}
