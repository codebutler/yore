// Wrench — a Visual Basic–style form designer and runtime. One IDE window per
// open `.wrench` project, keyed by VFS inode (survives renames via
// followById). This file is the DOM-free lifecycle (the no-DOM gate), a copy
// of Text's document-editor spine: it constructs the store (store.ts) and
// hands it to the view (view.ts); the pure document model is form-model.ts.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  readBlob as vfsReadBlob,
  isWritablePath,
} from "../../vfs/index.ts";
import { followById } from "../../follow-by-id.ts";
import { YoreError } from "../../errors.ts";
import { showWindowGroup, hideWindowGroup, closeWindow } from "../../window-actions.ts";
import { getAllInstanceWindows } from "../../app-mount.ts";
import { loadAppModule } from "../../app-registry.ts";
import { frontmostAppWindow, mountToolkitInstanceWindow, onAppWindowClose } from "../../gui-app.ts";
import { markDocumentEdited, type DocWin, type DocumentCfg } from "../../document-window.ts";
import { alertDialog } from "../../dialog.ts";
import { onPageHide } from "../../../sdk/platform/lifecycle.ts";
import {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
} from "../../window-manager/window-instance.ts";
import { setWindowHistory, setWindowRevert } from "../../window-manager/window-policy-state.ts";
import { buildWrenchView, type WrenchViewHandle, type WrenchViewOpts } from "./view.ts";
import { createWrenchStore, type WrenchStore } from "./store.ts";
import {
  SAVE_DEBOUNCE_MS,
  blankForm,
  documentFromRead,
  pathLabel,
  type FormDoc,
} from "./form-model.ts";

type WinHandle = DocWin;

interface WrenchEntry {
  win: WinHandle;
  view: WrenchViewHandle;
  store: WrenchStore;
  id: string;
  path: string;
  saveTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  unlistenEdit: (() => void) | null;
}

const wrenchWindowInstanceKey = createWindowInstanceKey<WrenchEntry>("wrench");

const WRENCH_RECORD = { type: "wrench", creator: "wrench" } as const;

// mkdir each segment of the parent chain so a lazy-created file can land in a
// nested folder that doesn't exist yet.
async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === "/Home") continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveWindows(): WinHandle[] {
  return getAllInstanceWindows("wrench");
}
function isWinVisible(win: WinHandle): boolean {
  return !win.isMinimized() && !win.isClosed();
}

// Read the record body off VFS (native docs store `body` inline; a file that
// arrived another way — drag-in, terminal — is a generic record whose bytes
// live in a blob).
async function readFileBody(id: string, path: string): Promise<string> {
  const rec = await readById(id);
  if (rec && typeof rec.body === "string") return rec.body;
  const blob = await vfsReadBlob(path);
  return blob ? await blob.text() : "";
}

/** Read + parse, never collapsing a failed read into a blank Form1. */
async function loadDocument(
  id: string,
  path: string,
): Promise<{ ok: true; doc: FormDoc } | { ok: false; message: string }> {
  let outcome: { ok: true; text: string } | { ok: false; error: unknown };
  try {
    outcome = { ok: true, text: await readFileBody(id, path) };
  } catch (error) {
    console.error("[wrench] load failed:", error);
    outcome = { ok: false, error };
  }
  return documentFromRead(outcome);
}

export function create() {
  const wrenchDocumentCfg: DocumentCfg = {
    type: "wrench",
    appLabel: "Wrench",
    fileIcon: "px-wrench",
    folderIcon: "px-wrench",
    // An empty body parses to a blank Form1 (form-model), so the draft and the
    // desktop New entry both start empty and the manifest stays import-light.
    draftBody: { ...WRENCH_RECORD, body: "" },
    open: (p: string) => show(p),
  };

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function entryOf(win: WinHandle | null | undefined): WrenchEntry | undefined {
    return win ? getWindowInstance(win, wrenchWindowInstanceKey) : undefined;
  }

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("wrench", (win) => {
      const entry = entryOf(win);
      if (!entry || win?.app() !== "wrench") return;
      flushSave(entry);
      entry.unfollow?.();
      entry.unfollow = null;
      entry.unlistenEdit?.();
      entry.unlistenEdit = null;
      // The mounted semantic Window owns the retained view and disposes it
      // when its native frame disconnects (see Text's spine).
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveWindows()) flushSave(entryOf(win));
    });
  }

  // ── Mount / show ───────────────────────────────────────────────────────
  async function show(path?: string): Promise<void> {
    bindLifecycleListeners();
    let target = path;
    if (!target) {
      // Cold launch: restore every persisted draft as its own window.
      const { restoreDrafts, createDraft } = await import("../../document-window.ts");
      if (liveWindows().length === 0) {
        const opened = await restoreDrafts(wrenchDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(wrenchDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[wrench] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { ...WRENCH_RECORD, body: "" });
    }
    const id = entryStat.id!;
    const startPath = entryStat.path!;

    // The model is built BEFORE the window: index.ts constructs it and hands
    // it to the view. A cache hit (window already open) reuses the entry's.
    const cached = liveWindows()
      .map((w) => entryOf(w))
      .find((e) => e?.id === id);
    let doc: FormDoc = blankForm();
    if (!cached) {
      // A failed read must not become a blank Form1. flushSave writes the
      // in-memory model on close, hide, and pagehide, so opening that blank
      // would overwrite the project the read could not load.
      const loaded = await loadDocument(id, startPath);
      if (!loaded.ok) {
        await alertDialog(`Wrench can't open ${pathLabel(startPath)}.\n\n${loaded.message}`, {
          title: "Wrench",
        });
        return;
      }
      doc = loaded.doc;
    }
    const store = cached?.store ?? createWrenchStore(doc);

    // The view callbacks resolve the entry off this holder, set below once the
    // entry exists — avoids referencing the still-initializing `win` in build().
    let entryRef: WrenchEntry | undefined;
    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "wrench",
        instanceKey: id,
        title: "wrench:" + id,
        label: pathLabel(startPath),
        document: wrenchDocumentCfg,
        minimized: true,
        width: 960,
        height: 620,
        minWidth: 640,
        minHeight: 420,
        isolated: true,
      },
      (window) =>
        buildWrenchView(
          window,
          store,
          viewOpts(() => entryRef),
        ),
    );

    // First mount only (cache hits skip straight through — the registry is set).
    if (!getWindowInstance(win, wrenchWindowInstanceKey)) {
      const entry: WrenchEntry = {
        win,
        view,
        store,
        id,
        path: startPath,
        saveTimer: null,
        unfollow: null,
        unlistenEdit: null,
      };
      setWindowInstance(win, wrenchWindowInstanceKey, entry);
      entryRef = entry;
      wireOwnerWindow(entry);
    }
    showWindowGroup(win);
  }

  function viewOpts(getEntry: () => WrenchEntry | undefined): WrenchViewOpts {
    return {
      onNewProject: () => void newProject(),
      onSave: () => void flushSave(getEntry()),
      onClose: () => {
        const e = getEntry();
        if (e) void closeWindow(e.win);
      },
      onHelp: () => void openHelp(),
    };
  }

  async function openHelp(): Promise<void> {
    const help = (await loadAppModule("help")) as {
      show?: (opts: { app: string }) => Promise<void>;
    } | null;
    await help?.show?.({ app: "wrench" });
  }

  function wireOwnerWindow(entry: WrenchEntry): void {
    // The dirty flag drives the close prompt and the draft-promotion rules;
    // markDocumentEdited is idempotent, so every user edit may report.
    entry.unlistenEdit = entry.store.onEdit(() => {
      markDocumentEdited(entry.win);
      scheduleSave(entry);
    });
    // Document menu Undo/Redo → the store's model-level history (one step per
    // designer gesture / property commit).
    setWindowHistory(entry.win, {
      canUndo: () => entry.store.history.canUndo(),
      canRedo: () => entry.store.history.canRedo(),
      undo: () => void entry.store.history.undo(),
      redo: () => void entry.store.history.redo(),
    });
    // Document menu "Revert to ▸" (VFS version history): reload through the
    // same parse path as an open, then re-baseline the history.
    setWindowRevert(entry.win, {
      enabled: () => isWritablePath(entry.path),
      flush: () => flushSave(entry),
      apply: async () => {
        const loaded = await loadDocument(entry.id, entry.path);
        if (loaded.ok) entry.store.load(loaded.doc);
        else
          await alertDialog(`Wrench can't read that version.\n\n${loaded.message}`, {
            title: "Wrench",
          });
      },
    });
    entry.unfollow = followById(entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
        entry.unfollow = null;
      },
    });
  }

  // ── Save ───────────────────────────────────────────────────────────────
  function scheduleSave(entry: WrenchEntry): void {
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry: WrenchEntry | undefined): Promise<void> | void {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    return writeById(entry.id, { ...WRENCH_RECORD, body: entry.store.serialize() }).catch(
      (e: unknown) => {
        console.error("[wrench] save failed:", e);
      },
    ) as Promise<void>;
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────
  function hide(): void {
    for (const win of liveWindows()) {
      if (isWinVisible(win)) {
        flushSave(entryOf(win));
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveWindows().some(isWinVisible);
  }

  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  function onQuit(): void {
    for (const win of liveWindows()) {
      const entry = entryOf(win);
      if (!entry) continue;
      flushSave(entry);
      entry.unfollow?.();
      entry.unlistenEdit?.();
    }
    try {
      beforeCloseUnsub?.();
    } catch {
      /* ignore */
    }
    beforeCloseUnsub = null;
    unbindPageHide?.();
    unbindPageHide = null;
  }

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost window ─────
  function frontEntry(): WrenchEntry {
    const wins = liveWindows().filter((w) => !w.isClosed());
    const front = frontmostAppWindow("wrench");
    const win =
      (front && wins.includes(front) ? front : null) ||
      wins.find((w) => w.isActive()) ||
      wins[wins.length - 1];
    if (!win) throw new YoreError("No Wrench window is open", "APP_NOT_RUNNING");
    const entry = entryOf(win);
    if (!entry) throw new YoreError("Wrench window has no application state", "APP_NOT_RUNNING");
    return entry;
  }

  async function newProject(): Promise<string> {
    bindLifecycleListeners();
    const { createDraft } = await import("../../document-window.ts");
    const target = await createDraft(wrenchDocumentCfg);
    await show(target);
    return target;
  }

  function content(): string {
    return frontEntry().store.serialize();
  }

  async function save(): Promise<void> {
    await flushSave(frontEntry());
  }

  return { show, hide, isVisible, openFile, onQuit, newProject, content, save };
}
