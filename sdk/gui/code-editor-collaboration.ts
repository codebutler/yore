// Yjs composition belongs to applications that register a collaboration.
// Plain toolkit editing depends only on the registered binding capability.
import { registerCodeEditorCollaboration } from "../platform/code-editor-collaboration.ts";
import { codeEditorCollaborationWorkerTransport } from "./internal/code-editor-collaboration-transport.ts";
import {
  TextCollaboration,
  type CodeEditorCollaborationOptions,
} from "./internal/text-collaboration.ts";
export type { CodeEditorCollaboration } from "../platform/code-editor-collaboration.ts";
export type { CodeEditorCollaborationOptions } from "./internal/text-collaboration.ts";

export function createCodeEditorCollaboration(options: CodeEditorCollaborationOptions) {
  const remote = codeEditorCollaborationWorkerTransport();
  if (remote) return remote.create(options);
  const saved = { ...options };
  return registerCodeEditorCollaboration(
    (id, receive, changed) => new TextCollaboration(id, saved, receive, changed),
  );
}
