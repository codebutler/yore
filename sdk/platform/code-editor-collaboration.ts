// Specialized CodeEditor↔Yjs registration. App collaboration code retains
// ownership of its Y.Doc/session, while the y-codemirror adapter and extension
// objects stay on the platform side. The retained protocol carries only the
// branded registration id.

import type { Y, awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import type { CodeEditorCollaborationId } from "./renderer/code-editor-contract.ts";

interface CodeEditorCollaborationEntry {
  readonly extensions: readonly unknown[];
}

export interface CodeEditorCollaboration {
  readonly id: CodeEditorCollaborationId;
  dispose(): void;
}

let sequence = 0;
const entries = new Map<CodeEditorCollaborationId, CodeEditorCollaborationEntry>();

export async function createCodeEditorCollaboration(options: {
  readonly text: Y.Text;
  readonly awareness: awarenessProtocol.Awareness;
  readonly undoManager: Y.UndoManager;
}): Promise<CodeEditorCollaboration> {
  const [{ keymap, Prec }, { yCollab, yUndoManagerKeymap }] = await Promise.all([
    import("../../vendor/codemirror/codemirror.mjs"),
    import("../../vendor/y-codemirror/y-codemirror.mjs"),
  ]);
  const id = `code-editor-collaboration-${++sequence}` as CodeEditorCollaborationId;
  entries.set(id, {
    extensions: [
      yCollab(options.text, options.awareness, { undoManager: options.undoManager }),
      Prec.high(keymap.of(yUndoManagerKeymap)),
    ],
  });
  let disposed = false;
  return {
    id,
    dispose() {
      if (disposed) return;
      disposed = true;
      entries.delete(id);
    },
  };
}

export function codeEditorCollaborationExtensions(
  id: CodeEditorCollaborationId,
): readonly unknown[] {
  const entry = entries.get(id);
  if (!entry) throw new Error(`unknown or disposed code-editor collaboration: ${id}`);
  return entry.extensions;
}
