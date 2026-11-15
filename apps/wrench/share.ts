// Wrench's YoreLink surface: the session lifecycle is yorelink-doc's (the
// same host/peer spine Slide and Brush use); this file supplies the binding.
// The whole project is one Y.Doc (collab-model.ts), bound to the project
// store by collab-sync.ts; every Code tab binds to its file's Y.Text through
// the platform's y-codemirror registration, so peers see each other's carets.
//
// One session per process, as in every document app: sharing a second
// project leaves the first.

import { createYoreLink } from "../../sdk/net/yorelink/internal/yorelink-doc.ts";
import { createCodeEditorCollaboration } from "../../sdk/platform/code-editor-collaboration.ts";
import { Y, type awarenessProtocol } from "../../vendor/yjs/yjs.mjs";
import { createYHistory } from "../../sdk/net/yorelink/internal/y-history.ts";
import { bindProjectSync, type ProjectSync } from "./collab-sync.ts";
import type { ProjectStore } from "./project-store.ts";
import type { CodeCollaboration } from "./code-view.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";

export interface WrenchShareEntry {
  /** The window whose title names the session (yorelink-doc reads label()). */
  readonly win: Window;
  readonly store: ProjectStore;
  readonly role: "host" | "peer";
  /** The view's Code tabs: bind them (and later ones) to shared texts. */
  setCodeCollaboration(
    provider: ((unit: string) => Promise<CodeCollaboration | null>) | null,
  ): void;
  /** A peer's copy did not validate (a peer on another version). */
  onSyncError?(error: unknown): void;
}

const collab = createYoreLink<WrenchShareEntry>({
  appId: "yore-wrench",
  scheme: "wrench",
  createBinding({ ydoc, awareness, entry, trace }) {
    let sync: ProjectSync | null = null;
    const editors = new Map<
      string,
      Promise<{ release(): void; value: CodeCollaboration } | null>
    >();

    /** One registration per file for the whole session: every Code tab of
     *  that file (a closed and reopened tab, too) shares it. */
    function codeFor(unit: string) {
      let pending = editors.get(unit);
      if (!pending) {
        pending = bindCode(unit, ydoc, awareness);
        editors.set(unit, pending);
      }
      return pending.then((c) => c?.value ?? null);
    }

    function bind(role: "host" | "peer") {
      sync = bindProjectSync({
        ydoc,
        project: entry.store,
        role,
        trace,
        onError: (error) => entry.onSyncError?.(error),
      });
      entry.setCodeCollaboration(codeFor);
    }

    return {
      // The host copies its project in before anyone joins.
      seed: () => {
        bind("host");
      },
      observe() {
        if (!sync) bind("peer");
      },
      // collab-sync publishes every committed change itself.
      push() {},
      unobserve() {
        entry.setCodeCollaboration(null);
        for (const pending of editors.values()) void pending.then((c) => c?.release());
        editors.clear();
        sync?.dispose();
        sync = null;
      },
    };
  },
});

async function bindCode(
  unit: string,
  ydoc: Y.Doc,
  awareness: awarenessProtocol.Awareness,
): Promise<{ release(): void; value: CodeCollaboration } | null> {
  const { codeText } = await import("./collab-model.ts");
  const text = codeText(ydoc, unit);
  if (!text) return null;
  // This peer's typing only (yCollab adds its own origin to the tracked set),
  // so an undo in the Code tab never takes back another peer's lines.
  const undoManager = new Y.UndoManager(text, { trackedOrigins: new Set() });
  const registration = await createCodeEditorCollaboration({ text, awareness, undoManager });
  const history = createYHistory(undoManager, { defaultLabel: "Typing" });
  return {
    value: {
      id: registration.id,
      text: () => text.toString(),
      history: {
        canUndo: () => history.canUndo(),
        canRedo: () => history.canRedo(),
        undo: () => void history.undo(),
        redo: () => void history.redo(),
        timeline: () => history.timeline(),
        jumpTo: (position) => void history.jumpTo(position),
        subscribe: (fn) => history.subscribe(fn),
        record: (label) => {
          history.record(label);
        },
      },
    },
    release() {
      history.dispose();
      registration.dispose();
      undoManager.destroy();
    },
  };
}

export const { isSharing, startHost, startPeer, stopSharing, stopActive } = collab;
