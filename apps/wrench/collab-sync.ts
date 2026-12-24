// Wrench collaboration sync — binds one project store to one shared Y.Doc.
// Headless (no DOM, no network): the session (share.ts) supplies the Y.Doc
// that YoreLink carries, and collab-sync.test.ts drives two stores over two
// in-process Y.Docs.
//
// Out: every committed change the store reports is written to the Y.Doc as
// one transaction (collab-model.writeProject). Properties previews are not —
// only their commit is — and neither are documents that came in from the
// Y.Doc in the first place.
//
// In: after any transaction this binding did not write (another peer's
// update, this peer's own undo, a keystroke the code editor wrote straight
// into a Y.Text), the project is read back and handed to the store's
// applySynced, which reconciles it in place. Then the merge repairs this peer
// is in a position to make are written back (collab-model.repairMerge).
//
// Undo: each form gets a Y.UndoManager over its own types, tracking only this
// peer's designer steps (ORIGIN_EDIT), wrapped as a named-step history
// (yorelink/y-history.ts) and handed to the form's store. Undo therefore
// reverts this peer's step — with the handler renames it carried — and never
// another peer's.

import { Y } from "../../vendor/yjs/yjs.mjs";
import { createYHistory, type YHistory } from "../../sdk/net/yorelink/collab.ts";
import {
  ORIGIN_EDIT,
  ORIGIN_REPAIR,
  OWN_ORIGINS,
  codeText,
  formScope,
  formTypes,
  readProject,
  repairMerge,
  writeProject,
} from "./collab-model.ts";
import { shareProject, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import type { ProjectStore } from "./project-store.ts";

export interface ProjectSync {
  readonly ydoc: Y.Doc;
  /** A form's or module's code text, for the code editor to bind to. */
  codeText(unit: string): Y.Text | null;
  /** The form's undo history while the session lives. */
  history(formId: string): YHistory | null;
  /** Detach: the stores go back to their snapshot histories. The Y.Doc is
   *  the session's to destroy. */
  dispose(): void;
}

export interface ProjectSyncOptions {
  readonly ydoc: Y.Doc;
  readonly project: ProjectStore;
  /** The host seeds the Y.Doc from its project and keeps names unique; a
   *  peer takes whatever the Y.Doc holds. */
  readonly role: "host" | "peer";
  /** A document that did not validate arrived (a peer on another version). */
  readonly onError?: (error: unknown) => void;
  readonly trace?: (...values: unknown[]) => void;
}

function changedControlFields(before: ProjectDoc | null, after: ProjectDoc): string[] {
  if (!before) return [];
  const changes: string[] = [];
  for (const form of after.forms) {
    const oldForm = before.forms.find((item) => item.id === form.id);
    for (const control of form.doc.controls) {
      const old = oldForm?.doc.controls.find((item) => item.id === control.id);
      if (!old) {
        changes.push(`${form.id}/${control.name}:added`);
        continue;
      }
      const oldFields = old as unknown as Record<string, unknown>;
      const fields = control as unknown as Record<string, unknown>;
      for (const key of new Set([...Object.keys(oldFields), ...Object.keys(fields)])) {
        if (key === "states") {
          const oldStates = (oldFields.states ?? {}) as Record<string, Record<string, unknown>>;
          const states = (fields.states ?? {}) as Record<string, Record<string, unknown>>;
          for (const state of new Set([...Object.keys(oldStates), ...Object.keys(states)]))
            for (const field of new Set([
              ...Object.keys(oldStates[state] ?? {}),
              ...Object.keys(states[state] ?? {}),
            ]))
              if (
                JSON.stringify(oldStates[state]?.[field]) !== JSON.stringify(states[state]?.[field])
              )
                changes.push(`${form.id}/${control.name}:${state}.${field}`);
        } else if (JSON.stringify(oldFields[key]) !== JSON.stringify(fields[key]))
          changes.push(`${form.id}/${control.name}:${key}`);
      }
    }
  }
  return changes;
}

export function bindProjectSync({
  ydoc,
  project,
  role,
  onError,
  trace,
}: ProjectSyncOptions): ProjectSync {
  const undo = new Map<string, { um: Y.UndoManager; history: YHistory }>();
  /** The project as the Y.Doc holds it, as far as this peer knows. */
  let synced: ProjectDoc | null = null;
  let applying = false;
  let disposed = false;

  function attachHistories(): void {
    const live = new Set(project.forms.get().map((f) => f.id));
    for (const [id, h] of undo)
      if (!live.has(id) || !formTypes(ydoc, id)) {
        h.history.dispose();
        h.um.destroy();
        undo.delete(id);
      }
    for (const { id, store } of project.forms.get()) {
      if (undo.has(id)) continue;
      const t = formTypes(ydoc, id);
      if (!t) continue;
      const um = new Y.UndoManager(formScope(t), {
        trackedOrigins: new Set([ORIGIN_EDIT]),
        // Every designer commit is its own step, as without a session.
        captureTimeout: 0,
      });
      const history = createYHistory(um);
      // The History panel says where the steps start over.
      history.clear(role === "host" ? "Collaboration started" : "Joined collaboration");
      undo.set(id, { um, history });
      store.useSharedHistory(history);
    }
  }

  function apply(next: ProjectDoc, remote: boolean): void {
    applying = true;
    try {
      project.applySynced(next, { remote });
    } finally {
      applying = false;
    }
    // What the Y.Doc holds — not the store's snapshot, which may carry a
    // Properties preview the Y.Doc has not seen — sharing the store's objects
    // where they are equal, so the next write compares by reference.
    synced = shareProject(project.snapshot(), next);
    attachHistories();
  }

  const offEdit = project.onEdit((next, info) => {
    if (applying || info.preview || info.synced || !synced) return;
    trace?.("publish", () => ({ origin: "local", changed: changedControlFields(synced, next) }));
    writeProject(ydoc, synced, next);
    synced = next;
    attachHistories();
  });

  // A keystroke in a bound Code tab is written into its Y.Text from INSIDE
  // CodeMirror's own update, before the editor reports the change. Applying
  // it to the store right then pushes the editor's widget state while that
  // state still holds the previous text, and the renderer "restores" it —
  // the caret jumps to the start and typing comes out backwards (seen in
  // the browser). So a local transaction that is neither ours nor an undo
  // is applied once the editor's update has finished; one apply covers a
  // burst. Remote updates and undo apply at once (undo's caller reads the
  // result straight away).
  let queued = false;
  /** Another person's change is in the Y.Doc and not in the store yet: what is
   *  read next has it, whoever's transaction that follows. */
  let unread = false;
  /** Before any observer: a Code tab bound to its Y.Text shows a change, and
   *  gives it to the store, before the transaction ends. */
  function onChanges(tr: Y.Transaction): void {
    if (tr.local || !tr.changed.size) return;
    unread = true;
    project.remoteComing();
  }
  function onTransaction(tr: Y.Transaction): void {
    if (tr.local && OWN_ORIGINS.has(tr.origin)) return;
    trace?.("transaction", () => ({
      origin: tr.local ? "local" : "remote",
      changed: [...tr.changed.keys()].map((type) => type.constructor.name),
    }));
    if (tr.local && !(tr.origin instanceof Y.UndoManager)) {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!disposed) readAndApply(true);
      });
      return;
    }
    readAndApply(tr.local);
  }

  function readAndApply(local: boolean): void {
    let read: ProjectDoc | null;
    try {
      read = readProject(ydoc);
    } catch (error) {
      onError?.(error);
      return;
    }
    // Nothing to show yet (a peer before the host's copy arrives), or every
    // form was removed at once (two peers each removing one of the last two):
    // keep this copy until the host puts one back.
    if (!read) return;
    const before = synced;
    trace?.("apply", () => ({
      origin: local ? "local" : "remote",
      changed: changedControlFields(before, read),
    }));
    apply(read, !local || unread);
    unread = false;
    if (!local && before) {
      if (!synced) throw new Error("Applied project has no synchronized snapshot");
      const fixed = repairMerge(before, synced, role === "host", ydoc);
      if (fixed !== synced) {
        writeProject(ydoc, synced, fixed, ORIGIN_REPAIR);
        apply(fixed, false);
      }
    }
  }
  ydoc.on("beforeObserverCalls", onChanges);
  ydoc.on("afterTransaction", onTransaction);

  if (role === "host") {
    synced = project.snapshot();
    writeProject(ydoc, null, synced);
    attachHistories();
  } else {
    const read = readProject(ydoc);
    if (read) apply(read, true);
  }

  return {
    ydoc,
    codeText: (unit) => codeText(ydoc, unit),
    history: (formId) => undo.get(formId)?.history ?? null,
    dispose() {
      disposed = true;
      ydoc.off("beforeObserverCalls", onChanges);
      ydoc.off("afterTransaction", onTransaction);
      offEdit();
      for (const { history, um } of undo.values()) {
        history.dispose();
        um.destroy();
      }
      undo.clear();
      for (const { store } of project.forms.get()) store.useSharedHistory(null);
    },
  };
}
