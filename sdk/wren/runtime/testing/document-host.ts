import { defined } from "../../invariants.ts";
import { promiseFrom } from "../../../std/promise.ts";
// Documents uses the shipped kind/value-document implementations. Only its
// file system, clock, dialogs, session transport and presentation are private
// to a fake set. No desktop service or ambient UI environment is installed.

import { stub } from "../../bindings/define.ts";
import { Documents } from "../../generated/lib/documents/Documents.ts";
import { wrapDocumentKind } from "../../generated/lib/documents/host.ts";
import { makeDocumentKind, type KindDeps } from "../../../lib/documents/internal/kind.ts";
import type { FakeDialogs, FakeFilesApi, FakeTimerTable } from "./fakes.ts";
import type { TestSessionHub, TestSessionUser } from "../test-session.ts";
import { windowSystem, type Window } from "../../../gui/internal/widgets/window.ts";
import { markDocumentEdited, draftsDir } from "../../../system/documents/model.ts";
import { vfsAppDataFolder, vfsFolder } from "../../../system/files/internal/vfs-folders.ts";
import { authorizeDocumentClose } from "../../../system/documents/internal/document-close-lifecycle.ts";
import {
  isWindowDocumentEdited,
  setWindowHistory,
  setWindowRevert,
  setWindowDocumentEdited,
} from "../../../system/windows/internal/window-policy-state.ts";
import { answersAsk, askProgram } from "../../../system/program/internal/program.ts";
import type { DocumentCfg } from "../../../system/documents/model.ts";
import { lastSave } from "../../../system/documents/internal/last-save.ts";
import type { Session } from "../../../net/yorelink.ts";
import { YoreError } from "../../../std/errors.ts";

// The fake files are laid out as the Yore VFS is: its folder table answers
// where the Trash, the Documents folder and an app's drafts are.
const FOLDERS = { appDataFolder: vfsAppDataFolder };

/** Whether `path` is one of `cfg`'s app's drafts, in the fake files. */
function isDraftPath(cfg: Pick<DocumentCfg, "app" | "draftsFolder">, path: string | null): boolean {
  return !!path && !!cfg.app && path.startsWith(`${draftsDir(cfg, FOLDERS)}/`);
}

interface Entry {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly type: string;
  readonly body: string;
  readonly originalPath?: string;
}

export function createDocumentHost(options: {
  files: FakeFilesApi;
  dialogs: FakeDialogs;
  timers: FakeTimerTable;
  sessions: TestSessionHub;
  user: TestSessionUser;
}) {
  const { files, dialogs, timers } = options;
  let serial = 0;
  const tasks = new Set<Promise<void>>();
  const taskStarted = (work: Promise<unknown>) => {
    // The kind reports failures. Handle both outcomes here so removing a
    // finished observation cannot introduce an unhandled rejection.
    const done = work.then(
      () => {},
      () => {},
    );
    tasks.add(done);
    void done.then(() => tasks.delete(done));
  };
  let lifetime = new AbortController();
  const ids = new Map<string, string>();
  const originalPaths = new Map<string, string>();
  const restoredEdited = new Set<string>();
  const follows = new Map<string, Set<{ onPath(path: string): void; onGone(): void }>>();
  const installed = new WeakMap<Window, { cfg: DocumentCfg; inode: string }>();
  const invites = new Set<Session>();
  const sessions = options.sessions.sessions(options.user);
  const pathFor = (id: string) =>
    [...ids].find(([path, key]) => key === id && files.map.has(path))?.[0] ?? null;
  const stat = (path: string): Entry | null => {
    const body = files.read(path);
    if (body === null) return null;
    let id = ids.get(path);
    if (!id) ids.set(path, (id = `document:${String(++serial)}`));
    return {
      id,
      path,
      name: path.slice(path.lastIndexOf("/") + 1),
      type: files.type(path) ?? "file",
      body,
      ...(originalPaths.has(id)
        ? { originalPath: defined(originalPaths.get(id), "document entry") }
        : {}),
    };
  };
  const readById = (id: string) => {
    const path = pathFor(id);
    return path === null ? null : stat(path);
  };
  const remove = (path: string) => {
    const entry = stat(path);
    files.remove(path);
    ids.delete(path);
    if (entry) {
      originalPaths.delete(entry.id);
      for (const on of follows.get(entry.id) ?? []) on.onGone();
    }
  };
  const move = (path: string, destination: string, overwrite = false): Entry => {
    const entry = stat(path);
    if (!entry) throw new YoreError(`There is no ${path}.`, "ENOENT");
    if (files.exists(destination) && destination !== path) {
      if (!overwrite) throw new YoreError(`${destination} already exists.`, "EEXIST");
      remove(destination);
    }
    if (destination === path) return entry;
    files.write(destination, entry.body, entry.type);
    files.remove(path);
    ids.delete(path);
    ids.set(destination, entry.id);
    for (const on of follows.get(entry.id) ?? []) on.onPath(destination);
    return defined(stat(destination), "document entry");
  };
  const trash = (path: string): string => {
    const entry = stat(path);
    if (!entry) throw new YoreError(`There is no ${path}.`, "ENOENT");
    const trashFolder = vfsFolder("trash");
    let destination = `${trashFolder}/${entry.name}`;
    for (let n = 2; files.exists(destination); n++)
      destination = `${trashFolder}/${entry.name} ${String(n)}`;
    originalPaths.set(entry.id, path);
    return move(path, destination).path;
  };
  const writeById = (id: string, record: { body?: unknown; type?: unknown }) => {
    const path = pathFor(id);
    if (path === null) throw new YoreError("The file is gone.", "ENOENT");
    files.write(
      path,
      typeof record.body === "string" ? record.body : "",
      typeof record.type === "string" ? record.type : (files.type(path) ?? undefined),
    );
    return defined(stat(path), "document entry");
  };
  /** The sandbox's close box uses the same authorization step as desktop
   * chrome. A programmatic close does not mark this as a user close. */
  const close = async (win: Window): Promise<void> => {
    const doc = installed.get(win);
    const path = doc ? pathFor(doc.inode) : null;
    if (
      doc &&
      !(await authorizeDocumentClose({
        draft: isDraftPath(doc.cfg, path),
        edited: isWindowDocumentEdited(win),
        confirmDelete: () =>
          promiseFrom(() => dialogs.take<string>("Save this draft?", "Cancel") === "Delete"),
        save: () => lastSave(win, doc.cfg),
        beforeClose: (closing) => doc.cfg.beforeClose?.(win, closing),
        current: () => !win.isClosed(),
      }))
    )
      return;
    windowSystem(win).pressCloseBox();
  };
  const binding = stub(Documents, {
    kind: ({ spec }, caller) => {
      const scope = lifetime.signal;
      const signal = AbortSignal.any([caller.signal, scope]);
      const deps: KindDeps = {
        taskStarted,
        readById: (id) => promiseFrom(() => (scope.aborted ? null : readById(id))),
        writeById: (id, record) => promiseFrom(() => (scope.aborted ? {} : writeById(id, record))),
        pathFor: (id) => promiseFrom(() => pathFor(id)),
        follow: (id, on) => {
          const listeners = follows.get(id) ?? new Set();
          follows.set(id, listeners);
          listeners.add(on);
          return () => {
            listeners.delete(on);
            if (!listeners.size) follows.delete(id);
          };
        },
        isWritable: () => true,
        markEdited: markDocumentEdited,
        isEdited: isWindowDocumentEdited,
        setTimeout: (fn, ms) => timers.make("after", ms, fn),
        clearTimeout: (handle) => {
          for (const timer of timers.list()) if (timer.instance === handle) timer.live = false;
        },
        inodeOf: (path) => promiseFrom(() => stat(path)?.id ?? null),
        createDraft: (cfg) => {
          return promiseFrom(() => {
            const folder = draftsDir(cfg, FOLDERS);
            let path = `${folder}/Draft`;
            for (let n = 2; files.exists(path); n++) path = `${folder}/Draft ${String(n)}`;
            files.write(path, "", cfg.type);
            stat(path);
            return path;
          });
        },
        restoreDrafts: async (cfg) => {
          let opened = 0;
          // Opening a draft can run user code that creates another file.
          const paths = [...files.map.keys()];
          for (const path of paths) {
            if (!isDraftPath(cfg, path)) continue;
            const entry = defined(stat(path), "document entry");
            if (entry.body !== "") restoredEdited.add(entry.id);
            if ((await cfg.open(path)) !== false) opened++;
            else restoredEdited.delete(entry.id);
          }
          return opened;
        },
        // The Open dialog, answered as a program's own is (Fake.dialogs):
        // the path picked, or null.
        chooseDocument: async (cfg) => {
          const path = await promiseFrom(() =>
            dialogs.take<string | null>("the open-file dialog", null),
          );
          if (!path) return false;
          await cfg.open(path);
          return true;
        },
        isDraftPath,
        documentsFolder: () => vfsFolder("documents"),
        removeDraft: (path, _id, edited) => {
          return promiseFrom(() => {
            if (edited) trash(path);
            else remove(path);
          });
        },
        install: (win, doc) => {
          installed.set(win, doc);
          if (restoredEdited.delete(doc.inode)) setWindowDocumentEdited(win, true);
          if (doc.history) setWindowHistory(win, doc.history);
          if (doc.revert) setWindowRevert(win, doc.revert);
        },
        instanceKey: (win) => installed.get(win)?.inode ?? null,
        onDesktop: (win) => windowSystem(win).onDesktop(),
        onLeave: (win, fn) => {
          windowSystem(win).onLeave(fn);
        },
        pressCloseBox: (win) =>
          void close(win).catch((error: unknown) => {
            dialogs.record(String(error));
          }),
        reshow: (win) => {
          void win.show(null, undefined, undefined, undefined, caller.environment);
        },
        host: (opts) => {
          return promiseFrom(() => {
            const session = sessions.host(opts);
            signal.addEventListener("abort", () => void session.leave(), { once: true });
            return session;
          });
        },
        join: (invite) => {
          return promiseFrom(() => {
            const session = sessions.join(invite);
            signal.addEventListener("abort", () => void session.leave(), { once: true });
            return session;
          });
        },
        // A link's invite is asked about, answered as any dialog (Fake.dialogs).
        confirmJoin: () => promiseFrom(() => dialogs.take<boolean>("Join This Document?", false)),
        noteParticipants: () => {},
        showInvite: (session) => {
          return promiseFrom(() => {
            invites.add(session);
          });
        },
        toggleInvite: (session) => {
          if (!invites.delete(session)) invites.add(session);
        },
        answersExport: (format) => answersAsk(caller.program, "export", format),
        askExport: (format, value) => askProgram(caller.program, "export", format, value),
        pdf: async (text) =>
          (await import("../../../platform/vendors/pdf-export.ts")).pdfFromText(text),
        report: (message) => {
          dialogs.record(message);
        },
      };
      return wrapDocumentKind.wrap(makeDocumentKind(caller.program, spec, signal, deps));
    },
  });
  return {
    binding,
    close,
    pending: () => [...tasks],
    owns: (win: Window) => installed.has(win),
    files: { stat, pathFor, readById, writeById, move, remove, trash },
    reset() {
      lifetime.abort();
      lifetime = new AbortController();
      tasks.clear();
      ids.clear();
      originalPaths.clear();
      restoredEdited.clear();
      follows.clear();
      invites.clear();
    },
  };
}
