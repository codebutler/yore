import { Y } from "../../../vendor/yjs/yjs.mjs";
import {
  codeEditorCollaborationOptions,
  onCodeEditorCollaborationDispose,
} from "../../platform/code-editor-collaboration.ts";
import type { CodeEditorCollaborationId } from "../../platform/renderer/code-editor-contract.ts";
import type { EditingSelection } from "./editing-session-contract.ts";
import type { ThemeColor } from "../../platform/renderer/types.ts";

export interface RemoteEditingSelection extends EditingSelection {
  readonly client: number;
  readonly name: string;
  readonly color: ThemeColor;
}
export type CollaborationEdits = readonly { from: number; to: number; text: string }[];

/** One binding to the application's existing Y.Text and per-user undo manager.
 * Uses the same cursor awareness shape as y-codemirror.next for mixed peers. */
export class TextCollaboration {
  readonly #options;
  readonly #origin = {};
  readonly #receive: (edits: CollaborationEdits) => void;
  readonly #changed: () => void;
  #disposed = false;
  #unregister: (() => void) | null = null;
  #cursorKey = "";

  constructor(
    readonly id: CodeEditorCollaborationId,
    receive: (edits: CollaborationEdits) => void,
    changed: () => void,
  ) {
    this.#options = codeEditorCollaborationOptions(id);
    this.#receive = receive;
    this.#changed = changed;
    this.#options.undoManager.trackedOrigins.add(this.#origin);
    this.#options.text.observe(this.#observe);
    this.#options.awareness.on("change", this.#awareness);
    this.#unregister = onCodeEditorCollaborationDispose(id, () => this.dispose());
  }

  get document(): string {
    return this.#options.text.toString();
  }
  get canUndo(): boolean {
    return this.#options.undoManager.undoStack.length > 0;
  }
  get canRedo(): boolean {
    return this.#options.undoManager.redoStack.length > 0;
  }
  get active(): boolean {
    return !this.#disposed;
  }

  readonly #observe = (event: Y.YTextEvent) => {
    if (this.#disposed || event.transaction.origin === this.#origin) return;
    const edits: { from: number; to: number; text: string }[] = [];
    let offset = 0;
    for (const delta of event.delta) {
      if (delta.retain) offset += delta.retain;
      if (delta.delete) {
        edits.push({ from: offset, to: offset + delta.delete, text: "" });
        offset += delta.delete;
      }
      if (delta.insert !== undefined) {
        if (typeof delta.insert !== "string")
          throw new Error("Text collaboration cannot insert an embedded object");
        edits.push({ from: offset, to: offset, text: delta.insert });
      }
    }
    this.#receive(edits);
  };
  readonly #awareness = () => {
    if (!this.#disposed) this.#changed();
  };

  edit(edits: CollaborationEdits): void {
    if (this.#disposed) throw new Error("Text collaboration is disposed");
    const text = this.#options.text;
    if (!text.doc) throw new Error("Collaborative text has no document");
    text.doc.transact(() => {
      for (const edit of [...edits].reverse()) {
        if (edit.to > edit.from) text.delete(edit.from, edit.to - edit.from);
        if (edit.text) text.insert(edit.from, edit.text);
      }
    }, this.#origin);
  }

  undo(direction: "undo" | "redo"): void {
    if (this.#disposed) throw new Error("Text collaboration is disposed");
    this.#options.undoManager[direction]();
  }

  clearHistory(): void {
    if (this.#disposed) throw new Error("Text collaboration is disposed");
    this.#options.undoManager.clear();
  }

  publish(selections: readonly EditingSelection[] | null, primary = 0): void {
    if (this.#disposed) return;
    const cursors =
      selections?.map((selection) => ({
        anchor: Y.relativePositionToJSON(
          Y.createRelativePositionFromTypeIndex(this.#options.text, selection.anchor),
        ),
        head: Y.relativePositionToJSON(
          Y.createRelativePositionFromTypeIndex(this.#options.text, selection.focus),
        ),
      })) ?? null;
    const cursor = cursors?.[primary] ?? null;
    const yoreSelections = cursors ? { version: 1, ranges: cursors, primary } : null;
    const key = JSON.stringify({ cursor, yoreSelections });
    if (key === this.#cursorKey) return;
    this.#cursorKey = key;
    // Keep the y-codemirror primary cursor for older peers. Publish the full
    // selection set atomically, so observers never see two different revisions.
    const awareness = this.#options.awareness;
    const state = awareness.getLocalState();
    if (state) awareness.setLocalState({ ...state, cursor, yoreSelections });
  }

  selections(): readonly RemoteEditingSelection[] {
    const { text, awareness } = this.#options;
    if (this.#disposed || !text.doc) return [];
    const result: RemoteEditingSelection[] = [];
    for (const [client, state] of awareness.getStates()) {
      if (client === awareness.clientID || !state.cursor?.anchor || !state.cursor?.head) continue;
      const extension = state.yoreSelections;
      const cursors =
        extension?.version === 1 && Array.isArray(extension.ranges)
          ? extension.ranges
          : [state.cursor];
      for (const cursor of cursors) {
        // Remote awareness is untrusted. Malformed cursor data must not stop
        // editing or turn into an invalid native geometry request.
        try {
          const anchor = Y.createAbsolutePositionFromRelativePosition(
            Y.createRelativePositionFromJSON(cursor.anchor),
            text.doc,
          );
          const focus = Y.createAbsolutePositionFromRelativePosition(
            Y.createRelativePositionFromJSON(cursor.head),
            text.doc,
          );
          if (!anchor || !focus || anchor.type !== text || focus.type !== text) continue;
          const hex =
            typeof state.user?.color === "string"
              ? /^#([\da-f]{6})$/i.exec(state.user.color)?.[1]
              : null;
          const color: ThemeColor = hex
            ? {
                rgb: [
                  parseInt(hex.slice(0, 2), 16),
                  parseInt(hex.slice(2, 4), 16),
                  parseInt(hex.slice(4, 6), 16),
                ],
                opacity: 1,
              }
            : { token: "share", opacity: 1 };
          result.push({
            client,
            anchor: anchor.index,
            focus: focus.index,
            name:
              typeof state.user?.name === "string" ? state.user.name.slice(0, 80) : "Collaborator",
            color,
          });
        } catch {
          /* Invalid ephemeral presence is ignored; document updates are not. */
        }
      }
    }
    return result;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.publish(null);
    this.#disposed = true;
    this.#options.text.unobserve(this.#observe);
    this.#options.awareness.off("change", this.#awareness);
    this.#options.undoManager.trackedOrigins.delete(this.#origin);
    this.#unregister?.();
    this.#unregister = null;
  }
}
