// Host-neutral registration. Text owns Yjs/YoreLink lifetime; renderer bindings
// consume these shared objects without making native import a browser editor.
import type { Y, awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import type { CodeEditorCollaborationId } from "./renderer/code-editor-contract.ts";
import { promiseFrom } from "../std/promise.ts";

export interface CodeEditorCollaborationOptions {
  readonly text: Y.Text;
  readonly awareness: awarenessProtocol.Awareness;
  readonly undoManager: Y.UndoManager;
}
export interface CodeEditorCollaboration {
  readonly id: CodeEditorCollaborationId;
  dispose(): void;
}
interface Entry extends CodeEditorCollaborationOptions {
  readonly disposeListeners: Set<() => void>;
}
let sequence = 0;
const entries = new Map<CodeEditorCollaborationId, Entry>();

export function createCodeEditorCollaboration(
  options: CodeEditorCollaborationOptions,
): Promise<CodeEditorCollaboration> {
  return promiseFrom(() => {
    const id = `code-editor-collaboration-${String(++sequence)}` as CodeEditorCollaborationId;
    const entry: Entry = { ...options, disposeListeners: new Set() };
    entries.set(id, entry);
    return {
      id,
      dispose() {
        if (!entries.delete(id)) return;
        const failures: unknown[] = [];
        for (const dispose of entry.disposeListeners) {
          try {
            dispose();
          } catch (error) {
            failures.push(error);
          }
        }
        entry.disposeListeners.clear();
        if (failures.length === 1) throw failures[0];
        if (failures.length)
          throw new AggregateError(failures, "Editor collaboration disposal failed");
      },
    };
  });
}

export function codeEditorCollaborationOptions(
  id: CodeEditorCollaborationId,
): CodeEditorCollaborationOptions {
  const entry = entries.get(id);
  if (!entry) throw new Error(`unknown or disposed code-editor collaboration: ${id}`);
  return entry;
}

export function onCodeEditorCollaborationDispose(
  id: CodeEditorCollaborationId,
  dispose: () => void,
): () => void {
  const entry = entries.get(id);
  if (!entry) throw new Error(`unknown or disposed code-editor collaboration: ${id}`);
  entry.disposeListeners.add(dispose);
  return () => entry.disposeListeners.delete(dispose);
}
