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

import { Y } from "../../../vendor/yjs/yjs.mjs";
import { createYHistory, type YHistory } from "../../yorelink/y-history.ts";
import {
  ORIGIN_EDIT,
  ORIGIN_REPAIR,
  OWN_ORIGINS,
  codeText,
  formTypes,
  readProject,
  repairMerge,
  writeProject,
} from "./collab-model.ts";
import { shareProject, type ProjectDoc } from "./project-model.ts";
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
}

export function bindProjectSync({ ydoc, project, role, onError }: ProjectSyncOptions): ProjectSync {
  const undo = new Map<string, { um: Y.UndoManager; history: YHistory }>();
  /** The project as the Y.Doc holds it, as far as this peer knows. */
  let synced: ProjectDoc | null = null;
  let applying = false;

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
      const um = new Y.UndoManager([t.spec, t.controls, t.order, t.code], {
        trackedOrigins: new Set([ORIGIN_EDIT]),
        // Every designer commit is its own step, as without a session.
        captureTimeout: 0,
      });
      const history = createYHistory(um);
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
    writeProject(ydoc, synced, next);
    synced = next;
    attachHistories();
  });

  function onTransaction(tr: Y.Transaction): void {
    if (tr.local && OWN_ORIGINS.has(tr.origin)) return;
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
    apply(read, !tr.local);
    if (!tr.local && before) {
      const fixed = repairMerge(before, synced!, role === "host");
      if (fixed !== synced) {
        writeProject(ydoc, synced, fixed, ORIGIN_REPAIR);
        apply(fixed, false);
      }
    }
  }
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
