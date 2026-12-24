// documents.ts — a program's documents (G7, R8): one window per file, with the
// desktop's document chrome (sdk/system/documents.ts) doing drafts, Save…,
// rename, recents, the close prompt, Undo and History, Revert to ▸, Export ▸
// and YoreLink…. The kind (documents/internal/kind.ts) holds each file's
// content as one value (documents/internal/value-document.ts), so the chrome's
// synchronous hooks never wait on the program; the program only makes the
// window `onOpen` asks for.

/**
 * A program's documents: files of one type, each shown in a window of the
 * program's own, with the desktop's document chrome.
 *
 * `Documents.kind(spec)` declares the kind. Its `onOpen` handler makes a
 * window with the document in its options and shows it; `start()` opens
 * what the program was launched with, else its drafts, else a new draft.
 * Each window's document is `window.document` (a form's `this.document`):
 * its content as one value — `value` to read it, `set(value, label)` to
 * replace it as one Undo step, saved as editing pauses. Drafts, Save…,
 * rename, recents, the close prompt, History, Revert to ▸, Export ▸ and
 * YoreLink… are the desktop's own.
 *
 * A Wrench app with a document form (Project Properties ▸ App ▸ Document)
 * is a document kind already: its form's copies are the windows.
 *
 * @example
 * ```wren
 * import "lib/documents" for Documents, DocumentOpen
 * import "gui/toolkit" for Window, TextArea
 * var jots = Documents.kind({"type": "jot", "label": "Jots", "icon": "note"})
 * jots.onOpen {|e|
 *   var editor = TextArea.new()
 *   editor.value = e.document.value
 *   editor.onInput {|i| e.document.set(editor.value, "Typing") }
 *   Window.new({"frame": {"name": "jot"}, "document": e.document}).child(editor).show()
 * }
 * System.print(jots.label) //> Jots
 * ```
 *
 * @wren-service
 */

import { documentSaved, documentSaveFailed } from "../system/documents.ts";
import { changedFile } from "../system/documents/internal/changed-file.ts";
import { busyIn } from "../system/documents/internal/busy-window.ts";
import { watchFile } from "../system/documents/internal/file-watch.ts";
import { noteChange } from "../system/documents/internal/unsaved-changes.ts";
import { pdfFromText } from "../platform/pdf-export.ts";
import type { JsonValue } from "../std/json-value.ts";
import { after, type Timer } from "../std/timers.ts";
import { windowSystem, type Window } from "../gui/internal/widgets/window.ts";
import * as files from "../system/files.ts";
import { followById } from "../system/files/follow.ts";
import { checkMayOpen } from "../system/files/internal/files-binding.ts";
import { forProgram } from "../system/program/internal/calling.ts";
import {
  chooseDocument,
  createDraft,
  isDocumentEdited,
  isDraftPath,
  markDocumentEdited,
  noteDocumentParticipants,
  restoreDrafts,
} from "../system/documents.ts";
import { installKindWindow } from "./documents/internal/install.ts";
import { alertDialog } from "../system/dialog.ts";
import { answersAsk, askProgram, type Program } from "../system/program/internal/program.ts";
import { host as hostSession, join as joinSession } from "../net/yorelink.ts";
import { confirmJoin } from "../net/yorelink/accept.ts";
import {
  makeDocumentKind,
  type DocumentKind,
  type DocumentKindSpec,
  type KindDeps,
} from "./documents/internal/kind.ts";

export {
  DocumentKind,
  type DocumentKindContent,
  type DocumentKindSpec,
  type DocumentOpen,
  type DocumentStartOptions,
} from "./documents/internal/kind.ts";

/**
 * Declares the program's kind of document: its files' type, its folders, its icon, how a file holds its value.
 *
 * `spec` is `{"type": "jot", "label": "Jots"}`, plus any of `icon` (a glyph
 * name), `content` (`"text"`, the default, or `"json"` for a Map or List),
 * `exports` (Export ▸ formats, answered by `Program.onExport`), `share`
 * (YoreLink…) and `scheme` (the URL scheme its invites open with; needed to
 * share). A program that only shows files of other programs gives
 * `"content": "view"` and their extensions, `"exts": ["zip", "tar"]`, and no
 * `type`: each window's document has a `path` for the program to read and no
 * `value`, there are no drafts, Save…, Undo or Revert to ▸, and a launch with
 * no file shows the Open dialog. The kind lasts as long as the program. Once it has started
 * (`start()`), it opens the files of its type the desktop asks the program
 * to open (and, when it shares, its invites), so those no longer reach
 * `Program.onOpen`; files of other types still do.
 *
 * @example
 * ```wren
 * import "lib/documents" for Documents
 * var notes = Documents.kind({"type": "note", "label": "Notes", "content": "json"})
 * System.print(notes.type) //> note
 * ```
 */
export function kind(program: Program, spec: DocumentKindSpec, signal: AbortSignal): DocumentKind {
  return makeDocumentKind(program, spec, signal, desktopDeps(program, spec, signal));
}

/** The desktop a kind runs on. */
function desktopDeps(program: Program, spec: DocumentKindSpec, signal: AbortSignal): KindDeps {
  // A kind works on long after the call that made it: its files are the
  // program's all the same.
  const asked = <T>(call: () => T): T => forProgram(program, call);
  /** Whether the user is composing a word in a window that shows a file. */
  const busy = new WeakMap<Window, () => boolean>();
  return {
    readById: (id) => asked(() => files.readById(id)),
    writeById: (id, record, opts) =>
      asked(() => files.writeById(id, record as Parameters<typeof files.writeById>[1], opts)),
    saving: noteChange,
    saved: (win, changes) => {
      documentSaved(win, changes);
    },
    saveFailed: (win, error) => {
      documentSaveFailed(win, error);
    },
    changedFile: (win) => changedFile(win, () => busy.get(win)?.() ?? false),
    watch: (win, id, changed) => {
      const isBusy = busyIn(win);
      busy.set(win, isBusy);
      const statById = (file: string) => asked(() => files.statById(file));
      watchFile(win, id, changed, { statById, watch: files.watch }, isBusy);
    },
    pathFor: (id) => files.pathFor(id),
    follow: (id, on) =>
      followById(files, id, {
        onPath: (path) => {
          if (path) on.onPath(path);
        },
        onGone: on.onGone,
      }),
    isWritable: (path) => files.isWritablePath(path),
    markEdited: (win) => {
      markDocumentEdited(win);
    },
    isEdited: (win) => isDocumentEdited(win),
    setTimeout: (fn, ms) => after(ms, fn, { signal }),
    clearTimeout: (handle) => {
      (handle as Timer).cancel();
    },
    inodeOf: async (path) => {
      await asked(() => checkMayOpen(path));
      const entry = await asked(() => files.stat(path));
      return entry?.id ? entry.id : null;
    },
    createDraft: (cfg) => createDraft(cfg),
    chooseDocument: (cfg) => chooseDocument(cfg, { signal }),
    restoreDrafts: (cfg) => restoreDrafts(cfg),
    isDraftPath: (cfg, path) => isDraftPath(cfg, path),
    documentsFolder: () => files.folder("documents"),
    removeDraft: async (path, id, edited) => {
      await asked(() => (edited ? files.moveToTrash(path, { id }) : files.remove(path, { id })));
    },
    install: installKindWindow,
    instanceKey: (win) => {
      const key = windowSystem(win).instanceKey();
      return key === null ? null : String(key);
    },
    onDesktop: (win) => windowSystem(win).onDesktop(),
    onLeave: (win, fn) => {
      windowSystem(win).onLeave(fn);
    },
    pressCloseBox: (win) => {
      windowSystem(win).pressCloseBox();
    },
    reshow: (win: Window) => {
      if (win.lifecycle !== "mounted") return;
      // A show that fails (the window was closed meanwhile) is nobody's error.
      win.show().catch(() => {});
    },
    host: (options) => hostSession(options),
    join: (invite, options) => joinSession(invite, options),
    confirmJoin: () => confirmJoin(spec.label),
    noteParticipants: (win, people) => {
      noteDocumentParticipants(win, people);
    },
    showInvite: (session, win) => session.showInvite(win),
    toggleInvite: (session, win) => {
      if (session.inviteShowing) void session.hideInvite();
      else void session.showInvite(win);
    },
    answersExport: (format) => answersAsk(program, "export", format),
    askExport: (format, value: JsonValue) => askProgram(program, "export", format, value),
    pdf: (text) => pdfFromText(text),
    // Told to the user while the program runs: the alert goes with it.
    report: (message, win, title) =>
      void alertDialog(message, {
        title: title ?? spec.label,
        signal,
        ...(win ? { parent: win } : {}),
      }).catch(() => {}),
  };
}
