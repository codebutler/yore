// Scribe — write Wren, run it, prod the result in a REPL. Ported to the
// sdk/gui toolkit (issue #420). The editor pane and the REPL pane share ONE
// persistent VM (lazily created on first Run or first prompt submit), so a
// class or var declared in the file is visible from the REPL on the next
// line. Reset VM rebuilds the VM and reseeds the stdlib, dropping all user
// state.
//
// File-backed via the standard document-window flow: drafts under
// /Home/Library/scribe/Drafts/, saved files under /Home/Documents/Scribe/.
// Window cache keyed by inode so a rename in Filer doesn't lose the live VM.
//
// Multi-window + `document:` opt-in isn't something `toolkitApp` (js/gui-
// app.ts) supports, so this app mounts its own windows via gui-app.ts's
// `mountToolkitWindow` seam (the exact seam built for Scribe's per-window
// editor+REPL panes). Per-window close cleanup goes through gui-app.ts's
// `win.onUnload(...)`. DOM-free (#627 Phase 3): the window object (`win`) this
// file holds per entry is the semantic Window returned by the toolkit API.
// `isWinVisible`/close-cleanup use the semantic Window frame state instead
// of reading native classes or attributes directly.

import { documentSaves, type DocumentSaves } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import {
  buildDocumentHistoryPanel,
  setDocumentHistoryHost,
} from "../../sdk/system/documents/history.ts";
import {
  stat as vfsStat,
  readBlob,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
  type FileEntry,
  folder,
} from "../../sdk/system/files.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  markDocumentEdited,
  restoreDrafts,
  createDraft,
  type DocumentCfg,
  type DocWin,
} from "../../sdk/system/documents.ts";
import { createWrenChecker } from "../../sdk/wren/compile-check.ts";
import { loadStdlibSource } from "../../sdk/wren/stdlib.ts";
import { notRespondingSheet } from "../../sdk/wren/not-responding.ts";
import { mountToolkitWindow } from "../../sdk/system/windows/toolkit-app.ts";
import { buildScribeView, type ScribeView } from "./view.ts";
import {
  pathLabel,
  createScribeDiagnostics,
  createWrenErrorPrinter,
  type ScribeRuntimeState,
  runEditor,
  stopVM,
  releaseVM,
  resetVM,
  submitReplLine,
  toggleBreakpoint,
  moveBreakpoints,
  debugResume,
  debugPause,
  debugDataTip,
} from "./store.ts";
import {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
} from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { editorHistory } from "../../sdk/lib/history.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { noteScriptEdited, wasWrittenHere } from "../../sdk/system/scripting.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { signal } from "../../sdk/gui/toolkit.ts";

const SAVE_DEBOUNCE_MS = 400;

// The window handle as Scribe uses it — a DOM-free structural interface
// (never HTMLElement) naming only the members this file actually reads/
// writes off the opaque handle `mountToolkitWindow` hands back.
type ScribeWin = DocWin;

interface ScribeEntry extends ScribeRuntimeState {
  win: ScribeWin;
  view: ScribeView["handle"];
  id: string;
  path: string;
  creator: string | null;
  readonly saves: DocumentSaves;
  /** The text last run. */
  running?: { readonly text: string; readonly own: Promise<boolean>; readonly edited: true };
  /** The text its file holds, as this window last read or wrote it. */
  saved: string;
  /** The user typed since. */
  typed: boolean;
  saveTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  ready: Promise<void> | null;
  loaded: boolean;
  closed: boolean;
  /** The editor's own undo stack, named, for the document menu + History. */
  history?: ReturnType<typeof editorHistory>;
}

const scribeWindowInstanceKey = createWindowInstanceKey<ScribeEntry>("scribe");

function isWinVisible(win: ScribeWin): boolean {
  return !win.isMinimized() && !win.isClosed();
}

async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  const home = folder("home");
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === home) continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

/** Format on Save, for every Scribe window (off until turned on). */
const FORMAT_ON_SAVE_KEY = "yore.scribe.formatOnSave";

function entryId(entry: FileEntry): string {
  const id = entry.id;
  if (typeof id !== "string") throw new Error("Scribe requires a VFS entry id");
  return id;
}
function entryPath(entry: FileEntry): string {
  const path = entry.path;
  if (typeof path !== "string") throw new Error("Scribe requires a VFS entry path");
  return path;
}

export function create() {
  const retirement = new AsyncRetirement();
  let quitting = false;
  let quitCompletion: Promise<void> | null = null;
  const isLive = (): boolean => !quitting;
  const entryIsLive = (entry: ScribeEntry): boolean =>
    isLive() && !entry.closed && entry.win.lifecycle === "mounted";
  function track<T>(completion: Promise<T>): Promise<T> {
    retirement.own(completion);
    return completion;
  }
  const formatOnSave = signal(storage.getBool(FORMAT_ON_SAVE_KEY));
  function liveScribes(): ScribeWin[] {
    return getAllInstanceWindows("scribe");
  }

  const scribeDocumentCfg: DocumentCfg = {
    app: "scribe",
    type: "wren",
    appLabel: "Scribe",
    fileIcon: "px-script",
    folderIcon: "px-script",
    draftBody: { type: "wren", creator: "scribe", body: "" },
    open: (p: string) => show(p),
    save: (win) => flushSave(getWindowInstance(win, scribeWindowInstanceKey)),
  };

  function isVisible(): boolean {
    return liveScribes().some(isWinVisible);
  }

  // Per-window close cleanup, wired once per freshly-mounted window (see
  // `show()`). `win.onUnload(...)` fires at most once, right before that
  // window's teardown — replacing the old shared TOPIC_BEFORE_CLOSE
  // subscription filtered by app id.
  function cleanupEntry(entry: ScribeEntry): void {
    if (entry.closed) return;
    entry.closed = true;
    const failures: unknown[] = [];
    const steps: Array<() => void> = [
      () => {
        void flushSave(entry);
      },
      () => {
        entry.unfollow?.();
      },
      () => {
        if (entry.saveTimer) {
          clearTimeout(entry.saveTimer);
          entry.saveTimer = null;
        }
      },
      () => {
        releaseVM(entry);
      },
      () => {
        entry.diagnostics.dispose();
      },
      () => {
        entry.view.destroyEditor();
      },
    ];
    for (const step of steps)
      try {
        step();
      } catch (error) {
        failures.push(error);
      }
    if (failures.length === 1) {
      // Preserve the original synchronous cleanup failure while retiring the remaining resources.
      throw failures[0];
    }
    if (failures.length) throw new AggregateError(failures, "Scribe window cleanup failed");
  }
  const closeWired = new WeakSet<ScribeWin>();
  function wireCloseCleanup(win: ScribeWin): void {
    if (closeWired.has(win)) return;
    closeWired.add(win);
    win.onUnload(() => {
      const entry = getWindowInstance(win, scribeWindowInstanceKey);
      if (entry) cleanupEntry(entry);
    });
  }

  async function show(path?: string): Promise<void> {
    if (!isLive()) return;
    let target = path;
    if (!target) {
      if (getAllInstanceWindows("scribe").length === 0) {
        const opened = await restoreDrafts(scribeDocumentCfg);
        if (!isLive() || opened > 0) return;
      }
      target = await createDraft(scribeDocumentCfg);
      if (!isLive()) return;
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!isLive()) return;
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[scribe] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => undefined);
      entryStat = await vfsWrite(target, { type: "wren", creator: "scribe", body: "" });
    }
    if (!isLive()) return;
    const id = entryId(entryStat);

    let entry: ScribeEntry | null = null;
    const { win, value: view } = await mountToolkitWindow(
      {
        app: "scribe",
        instanceKey: id,
        title: "scribe:" + id,
        label: pathLabel(entryStat.path),
        document: scribeDocumentCfg,
        minimized: true,
        width: 640,
        height: 520,
      },
      (window) =>
        buildScribeView(window, {
          historyPanel: (window) => buildDocumentHistoryPanel(window),
          onRun: () => {
            if (!entry || !entryIsLive(entry)) return undefined;
            // Whose text runs is settled now: the file moves on while it does.
            void flushSave(entry);
            const text = entry.view.getEditorValue();
            entry.running = { text, own: wasWrittenHere({ text }), edited: true };
            return track(runEditor(entry));
          },
          onStop: () => {
            if (entry && entryIsLive(entry)) stopVM(entry);
          },
          onResetVm: () => (entry && entryIsLive(entry) ? track(resetVM(entry)) : undefined),
          onClearOutput: () => {
            entry?.view.clearOutput();
          },
          onReplSubmit: (line) =>
            entry && entryIsLive(entry) ? track(submitReplLine(entry, line)) : undefined,
          onEditorChange: (source) => {
            if (!entry) return;
            entry.history?.changed();
            scheduleSave(entry);
            entry.diagnostics.edit(source);
          },
          onEditorUserEdit: () => {
            if (!entry) return;
            entry.typed = true;
            markDocumentEdited(entry.win);
          },
          onToggleBreakpoint: (line) => {
            if (entry) toggleBreakpoint(entry, line);
          },
          onBreakpointsMoved: (lines) => {
            if (entry) moveBreakpoints(entry, lines);
          },
          onDebugResume: (action) => {
            if (entry) debugResume(entry, action);
          },
          onDebugPause: () => {
            if (entry) debugPause(entry);
          },
          dataTip: (expression, frame) =>
            entry ? debugDataTip(entry, expression, frame) : Promise.resolve(null),
          inspectGlobals: async () =>
            entry?.vm?.inspectGlobals ? await entry.vm.inspectGlobals() : null,
          onSave: () => {
            if (entry) void flushSave(entry);
          },
          // Move the script into /Home/Library/scripts/Droplets/ and register
          // it as a launchable pseudo-app (issue #60). The move is
          // inode-preserving, so this window follows via followById.
          onSaveAsDroplet: () =>
            entry && entryIsLive(entry) ? track(saveAsDroplet(entry)) : undefined,
          formatOnSave,
          setFormatOnSave(on) {
            formatOnSave.set(on);
            storage.setBool(FORMAT_ON_SAVE_KEY, on);
          },
        }),
    );
    // `mountToolkitWindow` only calls `build()` on a fresh mount. A cache hit
    // (same instanceKey) skips it, so `view` is undefined and the window is
    // already wired — but the open still has to raise that window. Text and
    // Sheet do the same on their instanceKey cache.
    const mountedWin = win;
    if (!isLive()) {
      view?.dispose();
      return;
    }
    if (!view) {
      showWindowGroup(mountedWin);
      scheduleFocus(mountedWin);
      return;
    }
    const created: ScribeEntry = {
      win: mountedWin,
      callerWindow: mountedWin,
      // The script's name and folder follow a rename (entry.path does).
      program: {
        title: () => created.path.slice(created.path.lastIndexOf("/") + 1).replace(/\.wren$/, ""),
        path: () => created.path.slice(0, created.path.lastIndexOf("/")),
        source: () => created.running ?? { text: created.view.getEditorValue(), edited: true },
      },
      view: view.handle,
      id,
      path: entryPath(entryStat),
      creator: entryStat.creator || null,
      saves: documentSaves(
        mountedWin,
        (body, to) =>
          writeById(id, { type: "wren", creator: created.creator || "scribe", body }, to),
        { file: id },
      ),
      vm: null,
      vmBusy: false,
      foregroundBusy: false,
      blockDebugBusy: false,
      vmEpoch: 0,
      replBuffer: "",
      replCounter: 0,
      saved: "",
      typed: false,
      saveTimer: null,
      unfollow: null,
      ready: null,
      loaded: false,
      closed: false,
      runErrors: null,
      breakpoints: [],
      debugState: "idle",
      // A runaway script gets a Not Responding sheet on this window (W3).
      watchdog: notRespondingSheet({
        parent: () => mountedWin,
        title: "Scribe",
        name: () => pathLabel(entry?.path ?? entryStat.path),
      }),
      diagnostics: createScribeDiagnostics({
        checker: createWrenChecker(loadStdlibSource),
        publish: (list) => {
          view.handle.setDiagnostics(list);
        },
        onFailure: (error) => {
          console.warn("[scribe] compile check unavailable:", error);
        },
      }),
      errorPrinter: createWrenErrorPrinter(),
    };
    entry = created;
    setWindowInstance(mountedWin, scribeWindowInstanceKey, created);
    wireCloseCleanup(mountedWin);
    const opened = created;
    const ready = wireScribeWindow(opened);
    opened.ready = ready;
    await ready;
    if (!entryIsLive(opened)) return;
    showWindowGroup(mountedWin);
    scheduleFocus(mountedWin);
  }

  function hide(): void {
    if (!isLive()) return;
    for (const win of liveScribes()) {
      if (isWinVisible(win)) {
        void flushSave(getWindowInstance(win, scribeWindowInstanceKey));
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry: { path?: string } | null | undefined): Promise<void> | undefined {
    if (entry?.path) return track(show(entry.path));
    return undefined;
  }
  function scheduleFocus(win: ScribeWin): void {
    const timer = setTimeout(() => {
      const entry = getWindowInstance(win, scribeWindowInstanceKey);
      if (entry && entryIsLive(entry)) entry.view.focusEditor();
    }, 80);
    win.own(() => {
      clearTimeout(timer);
    });
  }
  async function saveAsDroplet(entry: ScribeEntry): Promise<void> {
    void flushSave(entry);
    try {
      const { saveAsDroplet } = await import("../../sdk/wren/droplets.ts");
      entry.creator = await saveAsDroplet(entry.id);
    } catch (e) {
      console.error("[scribe] save as droplet failed:", e);
    }
  }

  async function wireScribeWindow(entry: ScribeEntry): Promise<void> {
    const { file, body: initial, failure } = await readFileBody(entry);
    if (!entryIsLive(entry)) return;
    entry.view.mountEditor(initial, !isWritablePath(entry.path));
    if (file) entry.saves.loaded(file, entry.view.getEditorValue());
    else entry.saves.unreadable(entry.view.getEditorValue(), failure);
    entry.saved = initial;
    entry.loaded = true;
    // Loading the file is no edit, so check it now: its problems show on open.
    entry.diagnostics.edit(initial);
    // Named undo steps (Typing, Paste…) for the document menu's Undo/Redo
    // and its History panel, from the editor's own history.
    entry.history = editorHistory(entry.view.editor, () => true);
    setWindowHistory(entry.win, entry.history);
    setWindowRevert(entry.win, {
      enabled: () => isWritablePath(entry.path),
      flush: () => flushSave(entry),
      apply: async ({ ifUnedited, replacing } = {}) => {
        const shown = entry.view.getEditorValue();
        const now = await readFileBody(entry);
        if (!entryIsLive(entry)) return;
        if (ifUnedited) {
          if (!now.file) throw new Error("The script can’t be read", { cause: now.failure });
          // (What was typed is saved in a moment, and that asks whose text stays.)
          if (entry.saveTimer || entry.view.getEditorValue() !== shown) return;
        }
        if (now.body !== shown && replacing?.() === false) return;
        if (entry.saveTimer) clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
        entry.view.mountEditor(now.body, !isWritablePath(entry.path));
        if (now.file) entry.saves.loaded(now.file, entry.view.getEditorValue());
        else entry.saves.unreadable(entry.view.getEditorValue(), now.failure);
        entry.saved = now.body;
        entry.typed = false;
        entry.diagnostics.edit(now.body);
        // Setting the text is no change the editor reports.
        entry.history?.changed();
      },
    });
    setDocumentHistoryHost(entry.win, () => void entry.view.dock.show("history"));
    entry.view.appendOutput('Wren stdlib loaded. Try System.print("hi")', "info");

    entry.unfollow = followById(browserVfs, entry.id, {
      onPath: (newPath) => {
        if (!entryIsLive(entry) || newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
        entry.view.setEditorReadOnly(!isWritablePath(newPath));
      },
      onGone: () => {
        if (!entryIsLive(entry)) return;
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    });
  }

  async function readFileBody(
    entry: ScribeEntry,
  ): Promise<{ file: FileBase | null; body: string; failure?: unknown }> {
    try {
      const rec = await readById(entry.id);
      // Remember the record's creator so saves don't clobber it — a script
      // saved as a droplet carries creator "droplet:<stem>" (drives
      // double-click → Run routing) and must keep it.
      if (rec.creator) entry.creator = rec.creator;
      if (typeof rec.body === "string") return { file: rec, body: rec.body };
      // A file on a real disk whose text did not come with its record (long,
      // or not UTF-8): never taken for an empty script and saved over.
      const bytes = await (await readBlob(entry.path)).arrayBuffer();
      return { file: rec, body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch (failure) {
      return { file: null, body: "", failure };
    }
  }

  function scheduleSave(entry: ScribeEntry): void {
    if (!entryIsLive(entry) || !entry.loaded) return;
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      void flushSave(entry);
    }, SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry: ScribeEntry | undefined | null): Promise<void> | undefined {
    if (!entry?.loaded) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const body = entry.view.getEditorValue();
    if (body !== entry.saved) {
      // A script written here runs without a question (Run, a drop). It starts
      // with typing in an empty file; any edit of it here, Format Document
      // included, keeps it so.
      if (entry.typed || entry.saved)
        retirement.own(
          noteScriptEdited(entry.id, entry.saved, body).catch((e: unknown) => {
            console.warn("[scribe] could not note the edit:", e);
          }),
        );
      entry.saved = body;
    }
    entry.typed = false;
    const saving = entry.saves.save(body).catch((e: unknown) => {
      console.error("[scribe] save failed:", e);
    });
    retirement.own(saving);
    return saving;
  }

  function onQuit(): Promise<void> {
    if (quitCompletion) return quitCompletion;
    const completion: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const receipt = new Promise<void>((resolve, reject) => {
      completion.resolve = resolve;
      completion.reject = reject;
    });
    quitCompletion = receipt;
    const resolve = completion.resolve;
    const reject = completion.reject;
    if (!resolve || !reject) throw new Error("Scribe quit completion was not initialized");
    quitting = true;
    const failures: unknown[] = [];
    for (const win of liveScribes()) {
      const entry = getWindowInstance(win, scribeWindowInstanceKey);
      if (entry)
        try {
          cleanupEntry(entry);
        } catch (error) {
          failures.push(error);
        }
    }
    retirement.settled().then(
      () => {
        if (failures.length === 1) reject(failures[0]);
        else if (failures.length) reject(new AggregateError(failures, "Scribe cleanup failed"));
        else resolve();
      },
      (error: unknown) => {
        if (failures.length)
          reject(new AggregateError([...failures, error], "Scribe cleanup and retirement failed"));
        else reject(error);
      },
    );
    return receipt;
  }
  return { show: (path?: string) => track(show(path)), hide, isVisible, openFile, onQuit };
}

import * as browserVfs from "../../sdk/system/files.ts";
