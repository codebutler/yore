// Host-neutral registration. The application supplies a synchronous binding;
// ordinary editing sessions do not import its collaboration implementation.
import type { EditingSelection } from "../gui/internal/editing-session-contract.ts";
import type {
  CollaborationEdits,
  RemoteEditingSelection,
} from "../gui/internal/text-collaboration-contract.ts";
import type { CodeEditorCollaborationId } from "./renderer/code-editor-contract.ts";
import { promiseFrom } from "../std/promise.ts";

export interface CodeEditorCollaborationBinding {
  readonly id: CodeEditorCollaborationId;
  readonly document: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly active: boolean;
  edit(edits: CollaborationEdits): void;
  undo(direction: "undo" | "redo"): void;
  clearHistory(): void;
  publish(selections: readonly EditingSelection[] | null, primary?: number): void;
  selections(): readonly RemoteEditingSelection[];
  dispose(): void;
}
export type CodeEditorCollaborationFactory = (
  id: CodeEditorCollaborationId,
  receive: (edits: CollaborationEdits) => void,
  changed: () => void,
) => CodeEditorCollaborationBinding;
export interface CodeEditorCollaboration {
  readonly id: CodeEditorCollaborationId;
  dispose(): void;
}
interface Entry {
  readonly createBinding: CodeEditorCollaborationFactory;
  readonly disposeListeners: Set<() => void>;
}
let sequence = 0;
const entries = new Map<CodeEditorCollaborationId, Entry>();

export function registerCodeEditorCollaboration(
  createBinding: CodeEditorCollaborationFactory,
): Promise<CodeEditorCollaboration> {
  return promiseFrom(() => {
    const id = `code-editor-collaboration-${String(++sequence)}` as CodeEditorCollaborationId;
    const entry: Entry = { createBinding, disposeListeners: new Set() };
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

export function createCodeEditorCollaborationBinding(
  id: CodeEditorCollaborationId,
  receive: (edits: CollaborationEdits) => void,
  changed: () => void,
): CodeEditorCollaborationBinding {
  const entry = entries.get(id);
  if (!entry) throw new Error(`unknown or disposed code-editor collaboration: ${id}`);
  return entry.createBinding(id, receive, changed);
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
