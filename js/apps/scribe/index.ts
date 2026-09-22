// Scribe — write Wren, run it, prod the result in a REPL. Ported to the
// sdk/gui toolkit (issue #420). The editor pane and the REPL pane share ONE
// persistent VM (lazily created on first Run or first prompt submit), so a
// class or var declared in the file is visible from the REPL on the next
// line. Reset VM rebuilds the VM and reseeds the stdlib, dropping all user
// state.
//
// File-backed via the standard document-window flow: drafts under
// /Home/Library/Scribe/Drafts/, saved files under /Home/Documents/Scribe/.
// Window cache keyed by inode so a rename in Filer doesn't lose the live VM.
//
// Multi-window + `document:` opt-in isn't something `toolkitApp` (js/gui-
// app.ts) supports, so this app mounts its own windows via gui-app.ts's
// `mountToolkitWindow` seam (the exact seam built for Scribe's per-window
// editor+REPL panes). Per-window close cleanup goes through gui-app.ts's
// `onWindowClose`. DOM-free (#627 Phase 3): the window object (`win`) this
// file holds per entry is the semantic Window returned by the toolkit API.
// `isWinVisible`/close-cleanup use the semantic Window frame state instead
// of reading native classes or attributes directly.

import {
  stat as vfsStat,
  readById,
  writeById,
  write as vfsWrite,
  mkdir as vfsMkdir,
  isWritablePath,
} from "../../vfs/index.ts";
import { followById } from "../../follow-by-id.ts";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.ts";
import { getAllInstanceWindows } from "../../app-mount.ts";
import {
  markDocumentEdited,
  restoreDrafts,
  createDraft,
  type DocumentCfg,
  type DocWin,
} from "../../document-window.ts";
import { createWrenChecker } from "../../wren/compile-check.ts";
import { loadStdlibSource } from "../../wren/stdlib.ts";
import { buildCompletionScope, parseWrenSymbols } from "../../scripting/dictionary-model.ts";
import { APPS } from "../../app-registry.ts";
import { mountToolkitWindow, onWindowClose } from "../../gui-app.ts";
import { buildScribeView, type ScribeView } from "./view.ts";
import {
  pathLabel,
  libraryFrameNames,
  createScribeDiagnostics,
  createWrenErrorPrinter,
  type ScribeRuntimeState,
  runEditor,
  resetVM,
  submitReplLine,
} from "./store.ts";
import {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
} from "../../window-manager/window-instance.ts";

const SAVE_DEBOUNCE_MS = 400;

// The window handle as Scribe uses it — a DOM-free structural interface
// (never HTMLElement) naming only the members this file actually reads/
// writes off the opaque handle `mountToolkitWindow` hands back.
interface ScribeWin extends DocWin {}

interface ScribeEntry extends ScribeRuntimeState {
  win: ScribeWin;
  view: ScribeView;
  id: string;
  path: string;
  creator: string | null;
  saveTimer: ReturnType<typeof setTimeout> | null;
  unfollow: (() => void) | null;
  ready: Promise<void> | null;
}

const scribeWindowInstanceKey = createWindowInstanceKey<ScribeEntry>("scribe");

function isWinVisible(win: ScribeWin): boolean {
  const state = win.frameState();
  return !state.minimized && !state.closed;
}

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

export function create() {
  function liveScribes(): ScribeWin[] {
    return getAllInstanceWindows("scribe");
  }

  const scribeDocumentCfg: DocumentCfg = {
    type: "wren",
    appLabel: "Scribe",
    fileIcon: "px-script",
    folderIcon: "px-script",
    draftBody: { type: "wren", creator: "scribe", body: "" },
    open: (p: string) => show(p),
    // "Save as Droplet" — move the script into /Home/Library/Scripts/
    // Droplets/ and register it as a launchable pseudo-app (issue #60). The
    // move is inode-preserving, so this window follows via followById.
    extraMenuItems: (win: DocWin) => [
      { separator: true },
      {
        label: "Save as Droplet",
        action: async () => {
          const entry = getWindowInstance(win, scribeWindowInstanceKey);
          if (!entry) return;
          flushSave(entry);
          try {
            const { saveAsDroplet } = await import("../../scripting/droplets.ts");
            entry.creator = await saveAsDroplet(entry.id);
          } catch (e) {
            console.error("[scribe] save as droplet failed:", e);
          }
        },
      },
    ],
  };

  function isVisible(): boolean {
    return liveScribes().some(isWinVisible);
  }

  // Per-window close cleanup, wired once per freshly-mounted window (see
  // `show()`). `onWindowClose` is self-idempotent per `win` and fires at
  // most once, right before that window's teardown — the replacement for
  // the old shared TOPIC_BEFORE_CLOSE subscription filtered by app id.
  function wireCloseCleanup(win: ScribeWin): void {
    onWindowClose(win, (closingWin) => {
      const entry = getWindowInstance(closingWin, scribeWindowInstanceKey);
      if (!entry) return;
      flushSave(entry);
      entry.unfollow?.();
      if (entry.saveTimer) {
        clearTimeout(entry.saveTimer);
        entry.saveTimer = null;
      }
      try {
        entry.vm?.dispose();
      } catch {
        /* already gone */
      }
      entry.vm = null;
      entry.diagnostics.dispose();
      entry.view.destroyEditor();
    });
  }

  async function show(path?: string): Promise<void> {
    let target = path;
    if (!target) {
      if (getAllInstanceWindows("scribe").length === 0) {
        const opened = await restoreDrafts(scribeDocumentCfg);
        if (opened > 0) return;
      }
      target = await createDraft(scribeDocumentCfg);
    }
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[scribe] cannot open missing read-only file:", target);
        return;
      }
      await ensureParentFolders(target).catch(() => undefined);
      entryStat = await vfsWrite(target, { type: "wren", creator: "scribe", body: "" });
    }
    const id = entryStat.id!;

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
          onRun: () => entry && runEditor(entry),
          onResetVm: () => entry && resetVM(entry),
          onClearOutput: () => entry?.view.clearOutput(),
          onReplSubmit: (line) => entry && submitReplLine(entry, line),
          onEditorChange: (source) => {
            if (!entry) return;
            scheduleSave(entry);
            entry.diagnostics.edit(source);
          },
          onEditorUserEdit: () => {
            if (!entry) return;
            markDocumentEdited(entry.win);
          },
        }),
    );
    // `mountToolkitWindow` only calls `build()` (above) on a fresh mount —
    // a cache hit (same instanceKey already mounted) skips it, so `view` is
    // `undefined` and there's nothing new to wire (matches the pre-toolkit
    // behavior of the raw `mountWindow` instanceKey cache this seam wraps).
    const mountedWin = win;
    if (!view) return;
    const created: ScribeEntry = {
      win: mountedWin,
      view,
      id,
      path: entryStat.path!,
      creator: (entryStat.creator as string | undefined) || null,
      vm: null,
      vmBusy: false,
      replBuffer: "",
      replCounter: 0,
      saveTimer: null,
      unfollow: null,
      ready: null,
      runErrors: null,
      libraryClasses: new Set<string>(),
      loadLibraryNames: async () => (await loadCompletionScope()).libraryNames,
      diagnostics: createScribeDiagnostics({
        checker: createWrenChecker(loadStdlibSource),
        publish: (list) => view.setDiagnostics(list),
        onFailure: (error) => console.warn("[scribe] compile check unavailable:", error),
      }),
      errorPrinter: createWrenErrorPrinter(),
    };
    created.errorPrinter = createWrenErrorPrinter((lines) => {
      for (const text of lines) created.view.appendOutput(text, "error");
    });
    entry = created;
    setWindowInstance(mountedWin, scribeWindowInstanceKey, created);
    wireCloseCleanup(mountedWin);
    const opened = created;
    const ready = wireScribeWindow(opened);
    opened.ready = ready;
    await ready;
    showWindowGroup(mountedWin);
    setTimeout(() => opened.view.focusEditor(), 80);
  }

  function hide(): void {
    for (const win of liveScribes()) {
      if (isWinVisible(win)) {
        flushSave(getWindowInstance(win, scribeWindowInstanceKey));
        hideWindowGroup(win);
      }
    }
  }

  function openFile(entry: { path?: string } | null | undefined): void {
    if (entry?.path) void show(entry.path);
  }

  // The completion vocabulary is the same for every window, and building it
  // means fetching the stdlib sources once — so it's a module-level promise,
  // not per-entry work.
  let completionScopePromise: Promise<{
    scope: ReturnType<typeof buildCompletionScope>;
    libraryNames: ReadonlySet<string>;
  }> | null = null;
  function loadCompletionScope(): Promise<{
    scope: ReturnType<typeof buildCompletionScope>;
    libraryNames: ReadonlySet<string>;
  }> {
    return (completionScopePromise ||= loadStdlibSource()
      .then((source) => {
        const scope = buildCompletionScope(APPS, source);
        // Completion drops private classes. Their methods still show up in
        // stack traces (`fire()`, `register(_)`, `FolderActionHandle_.stop()`).
        return {
          scope,
          libraryNames: libraryFrameNames([
            ...scope.symbols,
            ...parseWrenSymbols(source, { includePrivate: true }),
          ]),
        };
      })
      .catch((e: unknown) => {
        // Completion is a convenience; a failed stdlib fetch must not stop
        // the editor from opening. Retry on the next window.
        console.error("[scribe] completion scope unavailable:", e);
        completionScopePromise = null;
        return { scope: { symbols: [] }, libraryNames: new Set<string>() };
      }));
  }

  async function wireScribeWindow(entry: ScribeEntry): Promise<void> {
    const initial = await readFileBody(entry);
    entry.view.mountEditor(initial, !isWritablePath(entry.path));
    entry.view.appendOutput('Wren stdlib loaded. Try System.print("hi")', "info");
    void loadCompletionScope().then((loaded) => {
      entry.libraryClasses = loaded.libraryNames;
      entry.view.setCompletions(loaded.scope);
    });

    entry.unfollow = followById(entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.win.title(pathLabel(newPath));
        entry.view.setEditorReadOnly(!isWritablePath(newPath));
      },
      onGone: () => {
        hideWindowGroup(entry.win);
        entry.unfollow?.();
      },
    });
  }

  async function readFileBody(entry: ScribeEntry): Promise<string> {
    try {
      const rec = (await readById(entry.id)) as { creator?: string; body?: string } | null;
      // Remember the record's creator so saves don't clobber it — a script
      // saved as a droplet carries creator "droplet:<stem>" (drives
      // double-click → Run routing) and must keep it.
      if (rec?.creator) entry.creator = rec.creator;
      return rec?.body || "";
    } catch (e) {
      console.error("[scribe] load failed:", e);
      return "";
    }
  }

  function scheduleSave(entry: ScribeEntry): void {
    if (!isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => flushSave(entry), SAVE_DEBOUNCE_MS);
  }

  function flushSave(entry: ScribeEntry | undefined | null): void {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    if (!isWritablePath(entry.path)) return;
    const body = entry.view.getEditorValue();
    writeById(entry.id, { type: "wren", creator: entry.creator || "scribe", body }).catch(
      (e: unknown) => {
        console.error("[scribe] save failed:", e);
      },
    );
  }

  return { show, hide, isVisible, openFile };
}
