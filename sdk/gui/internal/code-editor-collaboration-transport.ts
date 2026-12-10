// Optional worker-side transport for sdk/gui/code-editor-collaboration.ts (#2703).
// Bridges a worker's Y.Text + Awareness onto a main-side mirrored Y.Doc +
// TextCollaboration binding so TextEditingSession on main stays synchronous.

import type { CodeEditorCollaboration } from "../../platform/code-editor-collaboration.ts";
import type { CodeEditorCollaborationOptions } from "./text-collaboration.ts";

export interface CodeEditorCollaborationWorkerTransport {
  create(options: CodeEditorCollaborationOptions): Promise<CodeEditorCollaboration>;
}

let transport: CodeEditorCollaborationWorkerTransport | null = null;

export function setCodeEditorCollaborationWorkerTransport(
  next: CodeEditorCollaborationWorkerTransport | null,
): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function codeEditorCollaborationWorkerTransport(): CodeEditorCollaborationWorkerTransport | null {
  return transport;
}
